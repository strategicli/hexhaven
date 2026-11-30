import { useEffect, useRef, useState } from 'preact/hooks';
import { RESOURCES } from '../../engine/index.ts';
import { api, clearToken, getToken, setToken, type ChatMsg, type Family, type RoomView } from './api.ts';
import { Board } from './Board.tsx';

const ICON: Record<string, string> = { brick: '🧱', lumber: '🪵', wool: '🐑', grain: '🌾', ore: '⛰️' };

/** Signed-in collinsgames.com account, if the hub's secret is configured here. */
function useFamily(): Family | null {
  const [family, setFamily] = useState<Family | null>(null);
  useEffect(() => {
    api.family().then((f) => {
      setFamily(f);
      // Visiting the hub's /api/me renews the year-long sign-in cookie, so playing here keeps you signed in.
      if (f.person) fetch(`${f.hub}/api/me`, { credentials: 'include' }).catch(() => {});
    }, () => setFamily(null));
  }, []);
  return family;
}

/** "Playing as …" for family members; a name box and a sign-in link for guests. */
function WhoAmI({ family, name, setName }: { family: Family | null; name: string; setName: (s: string) => void }) {
  if (family?.person) return <p class="whoami">Playing as <strong>{family.person.name}</strong></p>;
  return (
    <>
      <label>
        Your name
        <input value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={24} autoComplete="nickname" />
      </label>
      {family?.enabled && (
        <a class="small-link" href={`${family.hub}/sign-in?next=${encodeURIComponent(location.href)}`}>
          Sign in to play as yourself and count your wins
        </a>
      )}
    </>
  );
}

const roomCodeFromPath = () => /^\/r\/([A-Za-z0-9]{5})/.exec(location.pathname)?.[1]?.toUpperCase() ?? null;

export function App() {
  const [code, setCode] = useState(roomCodeFromPath());
  useEffect(() => {
    const onPop = () => setCode(roomCodeFromPath());
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  const go = (c: string | null) => {
    history.pushState(null, '', c ? `/r/${c}` : '/');
    setCode(c);
  };
  return code ? <Room code={code} onLeave={() => go(null)} /> : <Home onEnter={go} />;
}

// ---- Home: create / join / import ------------------------------------------

function Home({ onEnter }: { onEnter: (code: string) => void }) {
  const [name, setName] = useState(localStorage.getItem('hh:name') ?? '');
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState('');
  const family = useFamily();
  const signedIn = !!family?.person;
  const remember = () => localStorage.setItem('hh:name', name.trim());

  const create = async () => {
    try {
      remember();
      const who = family?.person?.name ?? name.trim();
      const r = await api.create(`${who || 'Someone'}'s game`, name);
      setToken(r.code, r.token);
      onEnter(r.code);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const importFile = async (file: File) => {
    try {
      const r = await api.importFile(JSON.parse(await file.text()));
      setToken(r.code, r.token);
      onEnter(r.code);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <main class="home">
      <a class="back-link" href="https://collinsgames.com">← All Collins Games</a>
      <h1>⬢ Hexhaven</h1>
      <p class="muted">Family game night.</p>
      <WhoAmI family={family} name={name} setName={setName} />
      <button class="primary" disabled={!signedIn && !name.trim()} onClick={create}>Create a game</button>
      <div class="row">
        <input placeholder="Room code" value={joinCode} maxLength={5} onInput={(e) => setJoinCode(e.currentTarget.value.toUpperCase())} />
        <button disabled={joinCode.length !== 5} onClick={() => (remember(), onEnter(joinCode))}>Join</button>
      </div>
      <label class="file">
        Import a saved game
        <input type="file" accept="application/json,.json" onChange={(e) => e.currentTarget.files?.[0] && importFile(e.currentTarget.files[0])} />
      </label>
      {error && <p class="error">{error}</p>}
    </main>
  );
}

// ---- Room: lobby + game ------------------------------------------------------

type Tab = 'log' | 'chat' | 'admin';

function Room({ code, onLeave }: { code: string; onLeave: () => void }) {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [mySeat, setMySeat] = useState<number | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('log');
  const [connected, setConnected] = useState(false);

  // Who am I in this room?
  const refreshMe = async () => {
    if (!getToken(code)) return;
    try {
      const r = await api.me(code);
      setMySeat(r.me?.seat ?? null);
      setIsAdmin(!!r.me?.admin);
    } catch {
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
        setRoom(m.room);
        const me = m.room.seats.find((s: { seat: number }) => s.seat === mySeatRef.current);
        if (me) setIsAdmin(me.admin);
      } else if (m.kind === 'chat') {
        setChat((c) => [...c, m.chat]);
      }
    };
    return () => es.close();
  }, [code]);

  const mySeatRef = useRef<number | null>(null);
  mySeatRef.current = mySeat;

  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
      setTimeout(() => setError(''), 4000);
    }
  };

  if (!room) return <main class="home"><p>Loading room {code}…</p></main>;

  const state = room.state;
  const myTurn = state && mySeat === state.current;
  const nameOf = (seat: number) => room.seats.find((s) => s.seat === seat)?.name ?? `Seat ${seat + 1}`;

  return (
    <div class="room">
      <header class="bar">
        <button class="link" onClick={onLeave}>⬅</button>
        <strong>{room.name}</strong>
        <span class="code" title="Room code">{code}</span>
        <span class={connected ? 'dot on' : 'dot'} title={connected ? 'Live' : 'Reconnecting…'} />
      </header>

      {!state ? (
        <Lobby room={room} code={code} mySeat={mySeat} isAdmin={isAdmin} run={run} onJoined={refreshMe} />
      ) : (
        <>
          <div class="status">
            {state.phase === 'over'
              ? 'Game over'
              : myTurn
                ? state.hasRolled ? 'Your turn — build, trade, or end turn' : 'Your turn — roll!'
                : `${nameOf(state.current)}'s turn`}
            {state.dice && <span class="dice">🎲 {state.dice.white[0]} + {state.dice.white[1]} = {state.dice.total}</span>}
          </div>
          <div class="main">
            <section class="board-wrap"><Board state={state} /></section>
            <aside class="side">
              <ul class="players">
                {state.players.map((p) => (
                  <li key={p.seat} class={p.seat === state.current ? 'current' : ''}>
                    <span class="swatch" style={{ background: p.color }} />
                    {p.name}
                    {room.seats.find((s) => s.seat === p.seat)?.admin && ' ⭐'}
                    <span class="muted"> · {Object.values(p.hand).reduce((a, b) => a + b, 0)} cards</span>
                  </li>
                ))}
              </ul>
              <nav class="tabs">
                {(['log', 'chat', ...(isAdmin ? ['admin'] : [])] as Tab[]).map((t) => (
                  <button key={t} class={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
                ))}
              </nav>
              {tab === 'log' && <Log room={room} />}
              {tab === 'chat' && <Chat chat={chat} nameOf={nameOf} code={code} canPost={mySeat !== null} run={run} />}
              {tab === 'admin' && isAdmin && <Admin code={code} room={room} run={run} />}
            </aside>
          </div>
          {mySeat !== null && (
            <footer class="hand">
              <div class="cards">
                {RESOURCES.map((r) => (
                  <span key={r} class="card"><span>{ICON[r]}</span>{state.players[mySeat].hand[r]}</span>
                ))}
              </div>
              {myTurn && state.phase === 'main' && (
                state.hasRolled
                  ? <button class="primary" onClick={() => run(() => api.command(code, { type: 'endTurn' }))}>End turn</button>
                  : <button class="primary" onClick={() => run(() => api.command(code, { type: 'roll' }))}>Roll 🎲</button>
              )}
            </footer>
          )}
        </>
      )}
      {error && <div class="toast">{error}</div>}
    </div>
  );
}

function Lobby(props: { room: RoomView; code: string; mySeat: number | null; isAdmin: boolean; run: (fn: () => Promise<unknown>) => void; onJoined: () => void }) {
  const { room, code, mySeat, isAdmin, run } = props;
  const [name, setName] = useState(localStorage.getItem('hh:name') ?? '');
  const family = useFamily();
  const signedIn = !!family?.person;
  const link = `${location.origin}/r/${code}`;
  const open = room.seats.filter((s) => !s.claimed);
  const join = (seat?: number) =>
    run(async () => {
      const r = await api.join(code, name, seat);
      setToken(code, r.token);
      if (!signedIn) localStorage.setItem('hh:name', name.trim());
      props.onJoined();
    });

  return (
    <main class="home">
      <h2>Waiting for players</h2>
      <ul class="players">
        {room.seats.map((s) => (
          <li key={s.seat}>
            <span class="swatch" style={{ background: s.color }} />
            {s.name}{s.admin && ' ⭐'}{!s.claimed && <span class="muted"> (open seat)</span>}{s.seat === mySeat && <span class="muted"> (you)</span>}
          </li>
        ))}
      </ul>
      {mySeat === null && (
        <>
          <WhoAmI family={family} name={name} setName={setName} />
          {open.length
            ? open.map((s) => <button key={s.seat} onClick={() => join(s.seat)}>Take {s.name}'s seat</button>)
            : <button class="primary" disabled={!signedIn && !name.trim()} onClick={() => join()}>Join game</button>}
        </>
      )}
      <button onClick={() => navigator.clipboard?.writeText(link)}>Copy invite link</button>
      <p class="muted small">{link}</p>
      {isAdmin && (
        <button class="primary" disabled={room.seats.length < 2} onClick={() => run(() => api.start(code))}>
          Start game ({room.seats.length} players)
        </button>
      )}
    </main>
  );
}

function Log({ room }: { room: RoomView }) {
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => ref.current?.scrollTo(0, ref.current.scrollHeight), [room.log.length]);
  return (
    <ol class="log" ref={ref}>
      {room.log.map((l) => (
        <li key={l.seq} class={l.reverted ? 'reverted' : l.actor.startsWith('admin') ? 'admin' : ''}>{l.text}</li>
      ))}
    </ol>
  );
}

function Chat(props: { chat: ChatMsg[]; nameOf: (s: number) => string; code: string; canPost: boolean; run: (fn: () => Promise<unknown>) => void }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => ref.current?.scrollTo(0, ref.current.scrollHeight), [props.chat.length]);
  const send = (e: Event) => {
    e.preventDefault();
    if (!text.trim()) return;
    props.run(() => api.chat(props.code, text));
    setText('');
  };
  return (
    <div class="chat">
      <ol class="log" ref={ref}>
        {props.chat.map((m) => (
          <li key={m.id}><strong>{props.nameOf(m.seat)}:</strong> {m.text}</li>
        ))}
      </ol>
      {props.canPost && (
        <form onSubmit={send} class="row">
          <input value={text} maxLength={500} onInput={(e) => setText(e.currentTarget.value)} placeholder="Say something…" />
          <button>Send</button>
        </form>
      )}
    </div>
  );
}

function Admin({ code, room, run }: { code: string; room: RoomView; run: (fn: () => Promise<unknown>) => void }) {
  const [d1, setD1] = useState(3);
  const [d2, setD2] = useState(4);
  const state = room.state!;
  return (
    <div class="admin">
      <div class="row">
        <button onClick={() => run(() => api.undo(code, 1))}>↶ Undo last</button>
        <button onClick={() => run(() => api.undo(code, 2))}>↶ Undo 2</button>
      </div>
      <div class="row">
        <span>Next roll</span>
        <select value={d1} onChange={(e) => setD1(+e.currentTarget.value)}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select>
        <select value={d2} onChange={(e) => setD2(+e.currentTarget.value)}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select>
        <button onClick={() => run(() => api.command(code, { type: 'admin.forceDice', dice: [d1, d2] }))}>Set</button>
      </div>
      <div class="row">
        <span>Whose turn</span>
        <select value={state.current} onChange={(e) => run(() => api.command(code, { type: 'admin.setCurrent', seat: +e.currentTarget.value }))}>
          {state.players.map((p) => <option key={p.seat} value={p.seat}>{p.name}</option>)}
        </select>
      </div>
      <div class="row">
        <span>Victory points</span>
        <input type="number" min={3} max={30} value={state.rules.victoryPoints}
          onChange={(e) => run(() => api.command(code, { type: 'admin.setRules', rules: { victoryPoints: +e.currentTarget.value } }))} />
      </div>
      <a class="button" href={api.exportUrl(code)} download>⬇ Export game</a>
      <p class="muted small">More admin tools (edit hands, move pieces, free-edit mode) arrive in M4.</p>
    </div>
  );
}
