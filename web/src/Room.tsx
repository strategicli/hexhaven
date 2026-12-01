import { useEffect, useRef, useState } from 'preact/hooks';
import { api, clearToken, getToken, setToken, type ChatMsg, type RoomView } from './api.ts';
import { useFamily, WhoAmI } from './family.tsx';
import { Game } from './Game.tsx';
import { Icon } from './icons.tsx';
import { Err, useRun } from './util.tsx';

const STEP_MS = 400;

/**
 * The server plays all computer moves inside one request, so a room update can
 * carry many moves at once. Show the new log lines one at a time (about 400 ms
 * apart) and hold the board back until they are all shown.
 */
function useReplay(room: RoomView | null): { view: RoomView | null; thinking: string | null } {
  const [view, setView] = useState<RoomView | null>(null);
  const viewRef = useRef<RoomView | null>(null);
  const handled = useRef(-1);
  const timer = useRef<number>(0);
  const [thinking, setThinking] = useState<string | null>(null);
  const show = (v: RoomView) => {
    viewRef.current = v;
    setView(v);
  };
  useEffect(() => {
    // Older or repeated updates (a slow fetch landing after the stream) must not replay or roll the board back.
    if (!room || room.version <= handled.current) return;
    handled.current = room.version;
    clearTimeout(timer.current);
    const cur = viewRef.current;
    const seen = cur?.log.at(-1)?.seq ?? 0;
    const fresh = room.log.filter((l) => l.seq > seen);
    const botLines = fresh.filter((l) => l.bot);
    if (!cur || !cur.state || !room.state || !botLines.length || room.log.length < cur.log.length) {
      setThinking(null);
      show(room);
      return;
    }
    const delay = Math.min(STEP_MS, 4000 / botLines.length);
    const who = (seat: number | null) => room.seats.find((s) => s.seat === seat)?.name ?? 'The computer';
    const base = cur;
    let i = 0;
    const step = () => {
      i++;
      if (i > botLines.length) {
        setThinking(null);
        show(room);
        return;
      }
      show({ ...room, state: base.state, log: room.log.filter((l) => l.seq <= botLines[i - 1].seq) });
      setThinking(botLines[i] ? who(botLines[i].seat) : null);
      timer.current = window.setTimeout(step, delay);
    };
    setThinking(who(botLines[0].seat));
    timer.current = window.setTimeout(step, delay);
  }, [room]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { view, thinking };
}

export function Room({ code, onLeave }: { code: string; onLeave: () => void }) {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [mySeat, setMySeat] = useState<number | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [connected, setConnected] = useState(false);
  const { view, thinking } = useReplay(room);
  const mySeatRef = useRef<number | null>(null);
  mySeatRef.current = mySeat;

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

  useEffect(() => {
    refreshMe();
    const es = new EventSource(`/api/rooms/${code}/stream`);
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
  }, [code]);

  // Number discs under the dice numbers: each viewer's own choice, remembered on this device.
  const [discs, setDiscs] = useState(() => { try { return localStorage.getItem('hh:discs') !== 'off'; } catch { return true; } });
  const toggleDiscs = () => {
    setDiscs(!discs);
    try { localStorage.setItem('hh:discs', discs ? 'off' : 'on'); } catch { /* private window: fine for this visit */ }
  };

  if (!view) return <main class="home"><p>Loading room {code}…</p></main>;

  return (
    <div class="room">
      <header class="bar">
        <button class="link" onClick={onLeave} aria-label="Leave this game" data-testid="leave"><Icon name="arrow-left" /></button>
        <strong>{view.name}</strong>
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
        <Game room={view} code={code} mySeat={mySeat} isAdmin={isAdmin} chat={chat} thinking={thinking} discs={discs} onChanged={refreshMe} />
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
  const full = room.seats.length >= 4;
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
      {isAdmin && !full && (
        <div class="box" data-testid="add-bot">
          <h3><Icon name="robot" /> Add computer player</h3>
          <div class="row">
            {(['easy', 'medium', 'hard'] as const).map((l) => (
              <button key={l} data-testid={`add-bot-${l}`} onClick={() => change(runBot, () => api.addBot(code, l))}><Icon name="plus" /> {l[0].toUpperCase() + l.slice(1)}</button>
            ))}
          </div>
          <Err text={botErr} />
        </div>
      )}
      <button data-testid="copy-link" onClick={copyLink}><Icon name="copy" /> Copy invite link</button>
      {copied && <p class={copied === 'Copied' ? 'ok small' : 'err'} role="status" data-testid="copy-result"><Icon name={copied === 'Copied' ? 'check-circle' : 'prohibit'} size={16} /> {copied}</p>}
      <p class="muted small">{link}</p>
      {isAdmin && (
        <button class="primary" data-testid="start-game" disabled={room.seats.length < 3} onClick={() => change(runStart, () => api.start(code))}>
          <Icon name="play" /> Start game ({room.seats.length} players)
        </button>
      )}
      {isAdmin && <Err text={startErr} />}
      {isAdmin && room.seats.length < 3 && <p class="muted small">You need 3 or 4 players. Add a computer player or share the invite link.</p>}
      {!isAdmin && <p class="muted small">The host will start the game.</p>}
    </main>
  );
}
