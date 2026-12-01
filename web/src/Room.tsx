import { useEffect, useRef, useState } from 'preact/hooks';
import { apply, decide, legalCommands, viewState, type Command, type GameState } from '../../engine/index.ts';
import { api, clearToken, getToken, hooks, setToken, type ChatMsg, type RoomView } from './api.ts';
import { alertMe, isMuted, setMuted } from './alerts.ts';
import { BoardPreview } from './BoardPreview.tsx';
import { useFamily, WhoAmI } from './family.tsx';
import { Game } from './Game.tsx';
import { Icon } from './icons.tsx';
import { Toasts, toastsFor, type Toast } from './Toasts.tsx';
import { Err, prettyLog, tileName, useRun } from './util.tsx';
import { RoomSettings } from './RoomSettings.tsx';

/** Pause between computer moves, so each placement, roll and turn can be seen (0.3 s to 2.5 s; Instant has none). */
export type Speed = 'slowest' | 'slow' | 'normal' | 'fast' | 'instant';
const SPEED_LABEL: Record<Speed, string> = { slowest: 'Slowest', slow: 'Slow', normal: 'Normal', fast: 'Fast', instant: 'Instant' };
const NEXT_SPEED: Record<Speed, Speed> = { slowest: 'slow', slow: 'normal', normal: 'fast', fast: 'instant', instant: 'slowest' };
/** Pause between computer moves in ms (a roll waits twice as long so the dice and total can be read). */
const STEP_MS: Record<Speed, number> = { slowest: 2500, slow: 1500, normal: 750, fast: 300, instant: 0 };
const readSpeed = (): Speed | null => {
  const v = localStorage.getItem('hh:botSpeed');
  return v === 'slowest' || v === 'slow' || v === 'normal' || v === 'fast' || v === 'instant' ? v : null;
};

/** What a player is about to do, shown before their move appears ("is rolling…"). */
const DOING: Record<string, string> = {
  rolled: 'is rolling', orderRolled: 'is rolling for turn order',
  settlementBuilt: 'is building a settlement', roadBuilt: 'is building a road', cityBuilt: 'is building a city',
  tradeOffered: 'is making a trade offer', tradeResponded: 'is answering a trade offer', tradeCompleted: 'is trading',
  tradeCancelled: 'is withdrawing a trade offer', bankTraded: 'is trading with the bank',
  devBought: 'is buying a development card', devPlayed: 'is playing a development card',
  robberMoved: 'is moving the robber', stolen: 'is choosing who to rob', discarded: 'is choosing cards to give up',
  turnEnded: 'is ending their turn',
};

/**
 * The server plays computer moves in one go, so a room update can carry many moves at once. Replay them one
 * at a time in two beats each: "Computer 2 is rolling…", then the move lands with "Computer 2 rolled 5", each
 * beat held for the chosen speed. Another person's move is narrated for a few seconds without any pause.
 * Anything it cannot replay safely (an undo, an old log without events) just jumps to the new state.
 */
function useReplay(room: RoomView | null, speed: Speed): { view: RoomView | null; thinking: string | null; narration: string | null } {
  const [view, setView] = useState<RoomView | null>(null);
  const viewRef = useRef<RoomView | null>(null);
  const handled = useRef(-1);
  const handledFor = useRef<number | null | undefined>(undefined);
  const timer = useRef<number>(0);
  const fade = useRef<number>(0);
  const [thinking, setThinking] = useState<string | null>(null);
  const [narration, setNarration] = useState<string | null>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const show = (v: RoomView) => {
    viewRef.current = v;
    setView(v);
  };
  const say = (text: string | null, holdMs = 0) => {
    clearTimeout(fade.current);
    setNarration(text);
    if (text && holdMs) fade.current = window.setTimeout(() => setNarration(null), holdMs);
  };
  useEffect(() => {
    // Older or repeated updates (a slow fetch landing after the stream) must not replay or roll the board back.
    // (The same version seen through different eyes, e.g. spectator then seated, still counts as new.)
    if (!room || room.version < handled.current || (room.version === handled.current && room.viewer === handledFor.current)) return;
    handled.current = room.version;
    handledFor.current = room.viewer;
    clearTimeout(timer.current);
    const cur = viewRef.current;
    const seen = cur?.log.at(-1)?.seq ?? 0;
    const fresh = room.log.filter((l) => l.seq > seen);
    const who = (seat: number | null) => room.seats.find((x) => x.seat === seat)?.name ?? 'The computer';
    const robberAt = (st: GameState) => tileName(st.board.hexes.find((h) => h.id === st.board.robber));
    const jump = () => {
      setThinking(null);
      show(room);
      // Someone else's move: say what they did for a few seconds (my own moves need no telling).
      const last = [...fresh].reverse().find((l) => !l.reverted && l.seat !== room.viewer);
      if (last && cur?.state && room.state) say(prettyLog(last.text, last.ev?.type === 'robberMoved' ? robberAt(room.state) : ''), 5000);
      else if (fresh.length) say(null); // an update with nothing new keeps the line being shown
    };
    if (!cur?.state || !room.state || speedRef.current === 'instant') return jump();
    const undoneNow = (r: RoomView) => r.log.filter((l) => l.reverted).length;
    if (!fresh.some((l) => l.bot) || room.log.length < cur.log.length || fresh.some((l) => !l.ev || l.reverted) || undoneNow(room) !== undoneNow(cur)) return jump();
    const steps: { state: GameState; seq: number; bot: boolean; seat: number | null; type: string; text: string }[] = [];
    let st = cur.state;
    try {
      for (const l of fresh) {
        st = viewState(apply(st, l.ev!), room.viewer ?? null); // events arrive already hidden for me; this keeps other hands to a plain count
        steps.push({ state: st, seq: l.seq, bot: l.bot, seat: l.seat, type: l.ev!.type, text: l.text });
      }
    } catch {
      return jump();
    }
    if (st.seq !== room.state.seq) return jump();
    const botCount = steps.filter((x) => x.bot).length;
    const base = STEP_MS[speedRef.current];
    const delay = base >= 1500 ? base : Math.max(Math.min(base, 250), Math.min(base, (base * 21) / botCount)); // a very long computer turn speeds up (the slow settings keep their pace)
    const part = (i: number): RoomView => ({ ...room, state: steps[i].state, log: room.log.filter((l) => l.seq <= steps[i].seq) });
    // My own move (and anything before the first computer move) shows at once.
    let i = 0;
    while (i < steps.length && !steps[i].bot) i++;
    if (i > 0) show(part(i - 1));
    let before = true; // first beat of a step: "is rolling…"
    const tick = () => {
      if (i >= steps.length) return jump();
      const s = steps[i];
      if (before && s.bot) {
        before = false;
        setThinking(who(s.seat));
        say(`${who(s.seat)} ${DOING[s.type] ?? 'is thinking'}…`);
        timer.current = window.setTimeout(tick, Math.round(delay * 0.6));
        return;
      }
      show(part(i));
      say(prettyLog(s.text, s.type === 'robberMoved' ? robberAt(s.state) : ''));
      i++;
      before = true;
      if (!s.bot) setThinking(null); // another person's move inside the batch: no computer hourglass, and only a short beat
      timer.current = window.setTimeout(tick, !s.bot ? Math.min(delay, 250) : s.type === 'rolled' ? delay * 2 : delay); // the last line is held too, then the live room takes over
    };
    tick();
  }, [room]);
  useEffect(() => () => (clearTimeout(timer.current), clearTimeout(fade.current)), []);
  return { view, thinking, narration };
}

/** Moves the board can show before the server answers (no dice, cards or other chance in them). */
const OPTIMISTIC = new Set(['placeSettlement', 'placeRoad', 'placeCity', 'moveRobber', 'endTurn']);

/** Sound and buzz when something happens that is about me. Compares the screen before and after each update. */
function useAlerts(view: RoomView | null, me: number | null, toast: (text: string, tone: Toast['tone']) => void) {
  const prev = useRef<RoomView | null>(null);
  useEffect(() => {
    const p = prev.current;
    prev.current = view;
    const s0 = p?.state;
    const s1 = view?.state;
    if (!p || !view || !s0 || !s1 || s1.phase === 'over') return;
    const seen = p.log.at(-1)?.seq ?? 0;
    const evs = view.log.filter((l) => l.seq > seen && !l.reverted).map((l) => l.ev);
    for (const t of toastsFor(evs, view, me)) toast(t.text, t.tone);
    if (s1.offers.some((o) => o.from !== me && me !== null && o.to.includes(me) && !s0.offers.some((x) => x.id === o.id))) {
      const o = s1.offers.find((x) => x.to.includes(me!) && !s0.offers.some((y) => y.id === x.id))!;
      toast(`${s1.players[o.from]?.name ?? 'Someone'} ${o.counterOf !== undefined ? 'sent you a counter offer' : 'offered you a trade'}`, 'good');
    }
    if (me === null) return;
    if (evs.some((e) => e?.type === 'stolen' && e.victim === me)) return alertMe('stolen');
    if (evs.some((e) => e?.type === 'robberMoved' && e.seat !== me && e.victims.includes(me))) return alertMe('robber');
    const mine = s1.offers.find((o) => o.from === me);
    const before = s0.offers.find((o) => o.id === mine?.id);
    if (mine && Object.entries(mine.responses).some(([seat, r]) => r === 'accept' && before?.responses[+seat] !== 'accept')) return alertMe('accepted');
    if (s1.offers.some((o) => o.from !== me && o.to.includes(me) && !s0.offers.some((x) => x.id === o.id))) return alertMe('offer');
    if (s1.current === me && (s0.current !== me || s0.turn !== s1.turn)) alertMe('turn');
  }, [view]);
}

export function Room({ code, onLeave }: { code: string; onLeave: () => void }) {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [mySeat, setMySeat] = useState<number | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [connected, setConnected] = useState(false);
  const [muted, setMutedState] = useState(isMuted());
  const [localSpeed, setLocalSpeed] = useState<Speed | null>(readSpeed());
  const speed: Speed = localSpeed ?? room?.rules.botSpeed ?? 'normal';
  const { view: replayed, thinking, narration } = useReplay(room, speed);
  const [optim, setOptim] = useState<{ state: GameState; base: number } | null>(null);
  const mySeatRef = useRef<number | null>(null);
  mySeatRef.current = mySeat;
  // What is on screen: the replayed room, with my own just-sent move already drawn on it until the server's answer lands.
  const view = replayed && optim && replayed.version === optim.base ? { ...replayed, state: optim.state } : replayed;
  const viewRef = useRef(view);
  viewRef.current = view;
  const thinkingRef = useRef(thinking);
  thinkingRef.current = thinking;
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const toast = (text: string, tone: Toast['tone']) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  };
  useAlerts(replayed, mySeat, toast);

  // Who am I in this room? Also fetches the freshest room, so my own moves show without waiting for the stream.
  let tries = 0;
  const refreshMe = async () => {
    if (!getToken(code)) return;
    try {
      const r = await api.me(code);
      setMySeat(r.me?.seat ?? null);
      setIsAdmin(!!r.me?.admin);
      setRoom(r.room);
    } catch (e) {
      // Only a real "you are not seated here" answer forgets the seat. A network or server hiccup must not
      // turn a player into a spectator (no Roll button, "Brandon's turn" instead of "Your turn") for good.
      if ((e as { status?: number }).status !== 401) {
        if (tries++ < 5) setTimeout(refreshMe, 2000); // blip: try again
        return;
      }
      clearToken(code);
      setMySeat(null);
    }
  };

  /** Wake the computers (they play inside this request); their moves come back as one batch the page then replays. */
  const wake = async () => {
    try {
      setRoom((await api.nudge(code)).room);
    } catch {}
  };

  // Every command (mine, trades, admin) answers with the fresh room; the computers are woken right after.
  useEffect(() => {
    hooks.afterCommand = (r) => {
      setRoom(r);
      if (r.seats.some((s) => s.bot)) void wake();
    };
    return () => {
      hooks.afterCommand = undefined;
    };
  }, [code]);

  /** Send my move. Placements show on the board at once and are taken back if the server refuses. */
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const send = (cmd: Command): Promise<void> => {
    const run = async () => {
      const base = viewRef.current;
      if (mySeat !== null && base?.state && !thinkingRef.current && OPTIMISTIC.has(cmd.type)) {
        const res = decide(base.state, { kind: 'seat', seat: mySeat }, cmd);
        if (res.ok) setOptim({ state: viewState(res.events.reduce<GameState>((s, e) => apply(s, e), base.state), mySeat), base: base.version });
      }
      try {
        await api.command(code, cmd);
      } catch (e) {
        setOptim(null);
        throw e;
      }
    };
    const p = chain.current.then(run, run);
    chain.current = p.catch(() => {});
    return p;
  };

  useEffect(() => {
    refreshMe();
    // With a seat token the server shows my own cards; without one it is the spectator view.
    const tok = getToken(code);
    const es = new EventSource(`/api/rooms/${code}/stream${tok ? `?token=${encodeURIComponent(tok)}` : ''}`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.kind === 'hello') {
        setRoom(m.room);
        setChat(m.chat);
      } else if (m.kind === 'room') {
        if (mySeatRef.current === null && getToken(code)) refreshMe();
        setRoom(m.room);
        const me = m.room.seats.find((s: { seat: number }) => s.seat === mySeatRef.current);
        if (me) setIsAdmin(me.admin);
      } else if (m.kind === 'chat') {
        setChat((c) => (c.some((x) => x.id === m.chat.id) ? c : [...c, m.chat]));
      }
    };
    return () => es.close();
  }, [code, mySeat]); // reconnect once my seat is known, so the stream shows my cards

  // Safety net: if a computer has something to do but nobody woke it (a closed tab, a failed wake-up), do it.
  useEffect(() => {
    const st = room?.state;
    if (!room || !st || st.phase === 'over' || mySeat === null || thinking) return;
    if (!room.seats.some((s) => s.bot && legalCommands(st, s.seat).length > 0)) return;
    const t = window.setTimeout(wake, 1500);
    return () => clearTimeout(t);
  }, [room, thinking, mySeat]);
  // Number discs under the dice numbers: each viewer's own choice, remembered on this device.
  const [discs, setDiscs] = useState(() => { try { return localStorage.getItem('hh:discs') !== 'off'; } catch { return true; } });
  const toggleDiscs = () => {
    setDiscs(!discs);
    try { localStorage.setItem('hh:discs', discs ? 'off' : 'on'); } catch { /* private window: fine for this visit */ }
  };

  if (!view) return <main class="home"><p>Loading room {code}…</p></main>;

  return (
    <div class="room">
      <Toasts toasts={toasts} onDismiss={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />
      <header class="bar">
        <button class="link" onClick={onLeave} aria-label="Leave this game" data-testid="leave"><Icon name="arrow-left" /></button>
        <strong>{view.name}</strong>
        <button
          class="link"
          data-testid="mute"
          aria-label={muted ? 'Turn sounds and buzzing on' : 'Mute sounds and buzzing'}
          aria-pressed={muted}
          onClick={() => {
            setMuted(!muted);
            setMutedState(!muted);
          }}
        >
          {muted ? '🔕' : '🔔'}
        </button>
        <button
          class="link speed"
          data-testid="speed"
          aria-label={`Computer speed: ${SPEED_LABEL[speed]}. Tap to change.`}
          onClick={() => {
            const next = NEXT_SPEED[speed];
            localStorage.setItem('hh:botSpeed', next);
            setLocalSpeed(next);
          }}
        >
          ⏱ {SPEED_LABEL[speed]}
        </button>
        {view.state && (
          // in the top bar so it never covers the board or squeezes the panel on phones
          <button class="disc-toggle" aria-pressed={discs} data-testid="toggle-discs" onClick={toggleDiscs}>
            <Icon name={discs ? 'check-circle' : 'prohibit'} size={16} /> Number discs
          </button>
        )}
        <span class="code" title="Room code" data-testid="room-code">{code}</span>
        <span class={connected ? 'dot on' : 'dot'} title={connected ? 'Live' : 'Reconnecting…'} />
      </header>
      {!view.state ? (
        <Lobby room={view} code={code} mySeat={mySeat} isAdmin={isAdmin} onJoined={refreshMe} />
      ) : (
        <Game room={view} code={code} mySeat={mySeat} isAdmin={isAdmin} chat={chat} thinking={thinking} narration={narration} send={send} discs={discs} onChanged={refreshMe} />
      )}
    </div>
  );
}

function Lobby(props: { room: RoomView; code: string; mySeat: number | null; isAdmin: boolean; onJoined: () => void }) {
  const { room, code, mySeat, isAdmin } = props;
  const [name, setName] = useState(localStorage.getItem('hh:name') ?? '');
  const [runJoin, joinErr] = useRun();
  const [runBot, botErr] = useRun();
  const [runRemove, removeErr] = useRun();
  const [runStart, startErr] = useRun();
  const [copied, setCopied] = useState('');
  const family = useFamily();
  const signedIn = !!family?.person;
  const link = `${location.origin}/r/${code}`;
  const open = room.seats.filter((s) => !s.claimed);
  const last = room.seats.at(-1);
  const full = room.seats.length >= 6;
  const refresh = async () => {
    await props.onJoined();
  };
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied('Copied');
    } catch {
      setCopied('Could not copy. Select the link below and copy it by hand.');
    }
  };
  const join = (seat?: number) =>
    runJoin(async () => {
      const r = await api.join(code, name, seat);
      setToken(code, r.token);
      if (!signedIn) localStorage.setItem('hh:name', name.trim());
      await refresh();
    });
  // Lobby changes come through the stream; refetch right away so the host sees them at once.
  const change = (run: typeof runBot, fn: () => Promise<unknown>) =>
    run(async () => {
      await fn();
      await refresh();
    });

  return (
    <main class="home lobby">
      <h2>Waiting for players</h2>
      <ul class="seats" data-testid="seats">
        {room.seats.map((s) => (
          <li key={s.seat} data-testid={`seat-${s.seat}`}>
            <span class="swatch" style={{ background: s.color }} />
            {s.bot && <Icon name="robot" size={16} />}
            <span class="grow">
              {s.name}
              {s.admin && ' (host)'}
              {!s.claimed && <span class="muted"> (open seat)</span>}
              {s.seat === mySeat && <span class="muted"> (you)</span>}
            </span>
            {isAdmin && last && s.seat === last.seat && s.bot && (
              <button data-testid={`remove-bot-${s.seat}`} onClick={() => change(runRemove, () => api.removeBot(code, s.seat))}><Icon name="trash" /> Remove</button>
            )}
            {isAdmin && last && s.seat === last.seat && s.bot && <Err text={removeErr} />}
          </li>
        ))}
      </ul>
      {isAdmin && !full && (
        <div class="add-bot row" data-testid="add-bot">
          <span class="small" aria-hidden="true"><Icon name="robot" size={16} /> Add</span>
          {(['easy', 'medium', 'hard'] as const).map((l) => (
            <button key={l} class="chip" aria-label={`Add ${l} computer player`} data-testid={`add-bot-${l}`} onClick={() => change(runBot, () => api.addBot(code, l))}><Icon name="plus" size={14} /> {l[0].toUpperCase() + l.slice(1)}</button>
          ))}
          <Err text={botErr} />
        </div>
      )}
      {mySeat === null && (
        <>
          <WhoAmI family={family} name={name} setName={setName} />
          {open.length ? (
            open.map((s) => <button key={s.seat} onClick={() => join(s.seat)}><Icon name="sign-in" /> Take {s.name}&apos;s seat</button>)
          ) : (
            <button class="primary" data-testid="join-game" disabled={full || (!signedIn && !name.trim())} onClick={() => join()}><Icon name="sign-in" /> Join game</button>
          )}
          <Err text={joinErr} />
        </>
      )}
      <BoardPreview room={room} code={code} isAdmin={isAdmin} onChanged={refresh} />
      <RoomSettings room={room} code={code} isAdmin={isAdmin} onChanged={refresh} />
      <button data-testid="copy-link" onClick={copyLink}><Icon name="copy" /> Copy invite link</button>
      {copied && <p class={copied === 'Copied' ? 'ok small' : 'err'} role="status" data-testid="copy-result"><Icon name={copied === 'Copied' ? 'check-circle' : 'prohibit'} size={16} /> {copied}</p>}
      <p class="muted small">{link}</p>
      {isAdmin && (
        <button class="primary" data-testid="start-game" disabled={room.seats.length < 3} onClick={() => change(runStart, () => api.start(code))}>
          <Icon name="play" /> Start game ({room.seats.length} players)
        </button>
      )}
      {isAdmin && <Err text={startErr} />}
      {isAdmin && room.seats.length < 3 && <p class="muted small">You need 3 to 6 players. Add a computer player or share the invite link.</p>}
      {!isAdmin && <p class="muted small">The host will start the game.</p>}
    </main>
  );
}
