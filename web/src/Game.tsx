import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  COSTS,
  RESOURCES,
  canAfford,
  handTotal,
  legalCitySpots,
  legalCommands,
  legalRoadSpots,
  legalSettlementSpots,
  longestRoadLength,
  victoryPoints,
  type Command,
  type DevCard,
  type Hand,
  type Pending,
  type Resource,
  type TradeOffer,
} from '../../engine/index.ts';
import { api, type ChatMsg, type RoomView } from './api.ts';
import { Board, type Targets } from './Board.tsx';
import { Icon, type IconName } from './icons.tsx';
import { BankTrade, Composer, emptyDraft, Offers, type Draft } from './Trade.tsx';
import { art, Cost, Err, ResIcon, LABEL, prettyLog, RES_COLOR, tileName, useRun } from './util.tsx';

type Tab = 'build' | 'trade' | 'cards' | 'log' | 'chat' | 'admin';
type Open = Exclude<Pending, { kind: 'discard' }>;
const openOf = (ps: Pending[]) => ps.find((p): p is Open => p.kind !== 'discard');
type Mode = 'road' | 'settlement' | 'city' | null;

const TAB_ICON: Record<Tab, IconName> = { build: 'hammer', trade: 'swap', cards: 'cards', log: 'list-bullets', chat: 'chat-circle', admin: 'crown' };
const TAB_LABEL: Record<Tab, string> = { build: 'Build', trade: 'Trade', cards: 'Cards', log: 'Log', chat: 'Chat', admin: 'Admin' };

const DEV_INFO: Record<DevCard, { name: string; desc: string }> = {
  knight: { name: 'Knight', desc: 'Move the robber and take a card from a neighbor.' },
  roadBuilding: { name: 'Road Building', desc: 'Build 2 roads for free.' },
  yearOfPlenty: { name: 'Year of Plenty', desc: 'Take any 2 cards from the bank.' },
  monopoly: { name: 'Monopoly', desc: 'Pick a card type. Everyone gives you all of theirs.' },
  vp: { name: 'Victory point', desc: 'Secret. Counts 1 point at the end.' },
};

type Send = (c: Command) => Promise<void>;

export interface GameProps {
  room: RoomView;
  /** Show the number discs under the dice numbers (the viewer's own choice). */
  discs: boolean;
  code: string;
  mySeat: number | null;
  isAdmin: boolean;
  chat: ChatMsg[];
  /** Name of a computer whose moves are still being shown, if any. */
  thinking: string | null;
  onChanged: () => Promise<void> | void;
}

export function Game(props: GameProps) {
  const { room, code, mySeat: me, isAdmin, chat, thinking, discs } = props;
  const state = room.state!;
  const [mode, setMode] = useState<Mode>(null);
  const [tab, setTab] = useState<Tab>(me === null ? 'log' : 'build');
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [run, err] = useRun();
  const [seeBoard, setSeeBoard] = useState(false);
  const [busy, setBusy] = useState(false);

  const nameOf = (s: number) => room.seats.find((x) => x.seat === s)?.name ?? state.players[s]?.name ?? `Seat ${s + 1}`;
  const myTurn = me !== null && me === state.current;
  const over = state.phase === 'over';
  const legal = useMemo(() => (me !== null ? legalCommands(state, me) : []), [state, me]);
  const has = (t: Command['type']) => legal.some((c) => c.type === t);

  const anyDiscard = state.pending.some((p) => p.kind === 'discard');
  const myDiscard = state.pending.find((p) => p.kind === 'discard' && p.seat === me);
  const top = anyDiscard ? undefined : openOf(state.pending);
  const freeToAct = state.phase === 'main' && state.hasRolled && state.pending.length === 0;

  useEffect(() => {
    if (!myTurn || !freeToAct) setMode(null);
  }, [myTurn, freeToAct]);

  // ---- what the board lets me tap ----
  const targets: Targets = useMemo(() => {
    if (me === null || over || thinking || busy) return {};
    if (state.phase === 'setup') {
      if (!myTurn) return {};
      return state.setup?.vertex ? { edges: legalRoadSpots(state, me) } : { vertices: legalSettlementSpots(state, me) };
    }
    if (top && top.seat === me) {
      if (top.kind === 'moveRobber') return { hexes: state.board.hexes.filter((h) => h.id !== state.board.robber).map((h) => h.id) };
      if (top.kind === 'roadBuilding') return { edges: legalRoadSpots(state, me) };
      return {};
    }
    if (myTurn && freeToAct && mode) {
      if (mode === 'road') return canAfford(state.players[me].hand, COSTS.road) ? { edges: legalRoadSpots(state, me) } : {};
      if (mode === 'settlement') return canAfford(state.players[me].hand, COSTS.settlement) ? { vertices: legalSettlementSpots(state, me) } : {};
      return canAfford(state.players[me].hand, COSTS.city) ? { vertices: legalCitySpots(state, me) } : {};
    }
    return {};
  }, [state, me, myTurn, mode, top, over, freeToAct, thinking, busy]);

  // Throws on failure, so each caller can show the message beside its own control.
  const sendCmd: Send = async (c) => {
    if (busy) throw new Error('One moment, still sending the last move.');
    setBusy(true);
    try {
      await api.command(code, c);
      setMode(null);
      await props.onChanged();
    } finally {
      setBusy(false);
    }
  };
  const send = (c: Command) => run(() => sendCmd(c));
  const onVertex = (vertex: string) => send(mode === 'city' && state.phase === 'main' ? { type: 'placeCity', vertex } : { type: 'placeSettlement', vertex });
  const onEdge = (edge: string) => send({ type: 'placeRoad', edge });
  const onHex = (hex: string) => send({ type: 'moveRobber', hex });

  // ---- status line ----
  const mp = me !== null ? state.players[me] : null;
  const botName = (s: number) => room.seats.find((x) => x.seat === s)?.bot != null;
  let status: string;
  if (over) status = `${nameOf(state.winner ?? state.current)} won the game!`;
  else if (thinking) status = `${thinking} is thinking…`;
  else if (state.phase === 'setup') {
    const first = state.setup!.step < state.players.length;
    const ord = first ? 'first' : 'second';
    if (myTurn) status = state.setup!.vertex ? 'Now pick a road next to your new settlement' : `Pick a spot for your ${ord} settlement`;
    else status = botName(state.current) ? `${nameOf(state.current)} is thinking…` : `${nameOf(state.current)} is picking a spot for a ${ord} settlement`;
  } else if (myDiscard?.kind === 'discard') status = `A 7 was rolled! Choose ${myDiscard.count} cards to give up`;
  else if (anyDiscard) {
    const w = state.pending.filter((p) => p.kind === 'discard').map((p) => nameOf(p.seat));
    status = `Waiting for ${w.join(' and ')} to give up cards`;
  } else if (top && top.seat === me) {
    status =
      top.kind === 'moveRobber' ? 'Tap a hex to move the robber'
      : top.kind === 'steal' ? 'Choose who to take a card from'
      : `Build a free road (${top.left} left): tap a glowing road spot`;
  } else if (top) {
    const what = top.kind === 'moveRobber' ? 'move the robber' : top.kind === 'steal' ? 'take a card' : 'build roads';
    status = botName(top.seat) ? `${nameOf(top.seat)} is thinking…` : `Waiting for ${nameOf(top.seat)} to ${what}`;
  } else if (mode && myTurn) {
    status = `Tap a glowing spot to build a ${mode}`;
  } else if (myTurn) status = state.hasRolled ? 'Your turn: build, trade, or end your turn' : 'Your turn: roll the dice';
  else status = botName(state.current) ? `${nameOf(state.current)} is thinking…` : `${nameOf(state.current)}'s turn`;

  const primary = (() => {
    if (!myTurn || state.phase !== 'main' || state.pending.length) return { label: 'Wait', icon: 'hourglass' as IconName, cmd: null };
    return state.hasRolled
      ? { label: 'End turn', icon: 'flag' as IconName, cmd: { type: 'endTurn' } as Command }
      : { label: 'Roll the dice', icon: 'dice-five' as IconName, cmd: { type: 'roll' } as Command };
  })();

  const counter = (o: TradeOffer) => {
    setDraft({ give: { ...o.want }, want: { ...o.give }, to: [o.from], counterOf: o.id });
    setTab('trade');
  };

  const canTrade = myTurn && freeToAct;
  // A counter draft only makes sense while the offer it answers is still open and addressed to me.
  useEffect(() => {
    if (draft.counterOf === undefined) return;
    if (me === null || !state.offers.some((o) => o.id === draft.counterOf && o.to.includes(me))) setDraft(emptyDraft());
  }, [state.offers, state.turn, me, draft.counterOf]);
  // Remember where the robber went for each "moved the robber" log line (the log itself does not say).
  const robberTiles = useRef(new Map<number, string>());
  if (!thinking) {
    const last = [...room.log].reverse().find((l) => !l.reverted && l.text.endsWith(' moved the robber'));
    if (last && !robberTiles.current.has(last.seq)) robberTiles.current.set(last.seq, tileName(state.board.hexes.find((h) => h.id === state.board.robber)));
  }
  // A prompt only I can answer (discard, steal, robber, free roads) replaces the Wait button and shrinks the board.
  const myPrompt = !over && me !== null && (!!myDiscard || (!anyDiscard && !!top && top.seat === me));
  const tapPrompt =!over && !!top && top.seat === me && top.kind !== 'steal';
  const tabs: Tab[] = me === null ? ['log', 'chat'] : ['build', 'trade', 'cards', 'log', 'chat', ...(isAdmin ? (['admin'] as Tab[]) : [])];

  return (
    <>
      <div class="status" data-testid="status" role="status">
        <span>{status}</span>
        {state.dice && (
          <span class="dice" data-testid="dice">
            <Icon name="dice-five" size={18} /> {state.dice.white[0]} + {state.dice.white[1]} = {state.dice.total}
          </span>
        )}
      </div>
      <Players room={room} />
      <div class={`main ${thinking ? 'locked' : ''} ${myPrompt || state.offers.some((o) => me !== null && (o.to.includes(me) || o.from === me)) ? 'prompting' : ''}`}>
        <section class="board-wrap">
          <Board state={state} targets={targets} discs={discs} onVertex={onVertex} onEdge={onEdge} onHex={onHex} />
        </section>
        <aside class="side">
          {me !== null && !over && (
            <div class="side-fixed">
              {mp && <MyHand state={state} me={me} />}
              <div class="actions">
                {state.phase === 'main' && !myPrompt && <button class="primary big" data-testid="primary-button" disabled={!primary.cmd || busy} onClick={() => primary.cmd && send(primary.cmd)}>
                  <Icon name={primary.icon} size={24} /> {primary.label}
                </button>}
                {mode && (
                  <button data-testid="build-cancel" onClick={() => setMode(null)}>
                    <Icon name="x" /> Cancel
                  </button>
                )}
              </div>
              {!tapPrompt && (primary.cmd || state.phase !== 'main') && <Err text={err} />}
              {/* Anything meant for me is pinned here, so it is never hidden behind the tabs. */}
              <Prompt state={state} me={me} nameOf={nameOf} send={sendCmd} tapErr={tapPrompt ? err : ''} />
              <Offers code={code} state={state} me={me} onCounter={counter} />
            </div>
          )}
          <nav class="tabs" role="tablist">
            {tabs.map((t) => (
              <button key={t} role="tab" id={`tabbtn-${t}`} aria-controls="tabpanel" aria-selected={tab === t} class={tab === t ? 'on' : ''} data-testid={`tab-${t}`} onClick={() => setTab(t)}>
                <Icon name={TAB_ICON[t]} size={18} /> {TAB_LABEL[t]}
              </button>
            ))}
          </nav>
          <div class="side-scroll">
            <div class="tabpanel" id="tabpanel" role="tabpanel" aria-labelledby={`tabbtn-${tab}`}>
              {tab === 'build' && me !== null && <BuildSheet state={state} me={me} legal={legal} myTurn={myTurn} freeToAct={freeToAct} mode={mode} setMode={(m) => { setMode(m); }} send={sendCmd} />}
              {tab === 'trade' && me !== null && (
                <>
                  <BankTrade code={code} state={state} me={me} canTrade={canTrade} />
                  <Composer code={code} state={state} me={me} draft={draft} setDraft={setDraft} canTrade={canTrade} freeToAct={freeToAct} />
                </>
              )}
              {tab === 'cards' && me !== null && <DevCards state={state} me={me} has={has} send={sendCmd} />}
              {tab === 'log' && <Log room={room} tiles={robberTiles.current} />}
              {tab === 'chat' && <Chat chat={chat} nameOf={nameOf} code={code} canPost={me !== null} />}
              {tab === 'admin' && isAdmin && <Admin code={code} room={room} />}
            </div>
          </div>
        </aside>
      </div>
      {over && !seeBoard && <WinScreen room={room} onSeeBoard={() => setSeeBoard(true)} />}
      {over && seeBoard && (
        <div class="actions over-bar">
          <button class="primary" onClick={() => setSeeBoard(false)} data-testid="show-win"><Icon name="trophy" /> Show the winner</button>
        </div>
      )}
    </>
  );
}

// ---- players strip ----------------------------------------------------------

function Players({ room }: { room: RoomView }) {
  const state = room.state!;
  return (
    <ul class="players" data-testid="players">
      {state.players.map((p) => {
        const seat = room.seats.find((s) => s.seat === p.seat);
        const lr = longestRoadLength(state, p.seat);
        const devs = Object.values(p.dev).reduce((a, b) => a + b, 0);
        return (
          <li key={p.seat} class={p.seat === state.current && state.phase !== 'over' ? 'current' : ''} data-testid={`player-${p.seat}`} style={{ borderLeftColor: p.color }}>
            <div class="pname">
              <span class="nm">{p.name}</span>
            </div>
            <div class="pstats">
              <span title="Victory points" data-testid={`vp-${p.seat}`}><Icon name="trophy" size={14} /> {victoryPoints(state, p.seat)}</span>
              <span title="Resource cards" data-testid={`cards-${p.seat}`}><Icon name="cards" size={14} /> {handTotal(p.hand)}</span>
              <span title="Knights played"><Icon name="sword" size={14} /> {p.played.knight}</span>
              {devs > 0 && <span title="Development cards">+{devs}</span>}
            </div>
            <div class="badges">
              {state.longestRoad === p.seat && <span class="badge" data-testid={`longest-road-${p.seat}`}><Icon name="road-horizon" size={14} /> Longest road {lr}</span>}
              {state.largestArmy === p.seat && <span class="badge" data-testid={`largest-army-${p.seat}`}><Icon name="sword" size={14} /> Largest army</span>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ---- my hand ----------------------------------------------------------------

function MyHand({ state, me }: { state: RoomView['state'] & object; me: number }) {
  const p = state.players[me];
  const total = victoryPoints(state, me, { includeHidden: true });
  return (
    <div class="hand" data-testid="hand">
      <div class="cards">
        {RESOURCES.map((r) => (
          <span key={r} class={`rcard ${p.hand[r] ? '' : 'zero'}`} style={{ '--c': RES_COLOR[r] }} data-testid={`hand-${r}`}>
            <img class="rcard-img" src={art(`card-${r}`)} alt="" width={40} height={60} />
            <b>{p.hand[r]}</b>
            <small>{LABEL[r]}</small>
          </span>
        ))}
      </div>
      <p class="small hand-meta">
        <span data-testid="my-vp"><Icon name="trophy" size={14} /> {total} of {state.rules.victoryPoints} points</span>
        {(['knight', 'roadBuilding', 'yearOfPlenty', 'monopoly', 'vp'] as DevCard[]).filter((c) => p.dev[c] > 0).map((c) => (
          <span key={c} class="devtag">
            {DEV_INFO[c].name} {p.dev[c]}
            {p.devNew[c] > 0 && ` (${p.devNew[c]} new: can play next turn)`}
          </span>
        ))}
      </p>
    </div>
  );
}

// ---- prompts ----------------------------------------------------------------

function Prompt({ state, me, nameOf, send, tapErr }: { state: NonNullable<RoomView['state']>; me: number; nameOf: (s: number) => string; send: Send; tapErr: string }) {
  const [run, err] = useRun();
  const discards = state.pending.filter((p) => p.kind === 'discard');
  const mine = discards.find((p) => p.seat === me);
  // Keyed on the hand so a second 7 right after a discard starts a fresh picker. Without it the old
  // picks (say 11 bricks) outlive the smaller hand and every button stays locked.
  if (mine?.kind === 'discard') return <DiscardPicker key={JSON.stringify(state.players[me].hand)} count={mine.count} hand={state.players[me].hand} send={send} />;
  if (discards.length) {
    return <div class="box" data-testid="prompt-waiting"><Icon name="hourglass" /> Waiting for {discards.map((d) => nameOf(d.seat)).join(' and ')} to give up cards.</div>;
  }
  const top = openOf(state.pending);
  if (!top) return null;
  if (top.seat !== me) {
    const what = top.kind === 'moveRobber' ? 'move the robber' : top.kind === 'steal' ? 'take a card' : 'build free roads';
    return <div class="box" data-testid="prompt-waiting"><Icon name="hourglass" /> Waiting for {nameOf(top.seat)} to {what}.</div>;
  }
  if (top.kind === 'moveRobber') return <div class="box" data-testid="prompt-robber"><p><Icon name="mask-sad" /> Tap any hex on the board to move the robber there.</p><Err text={tapErr} /></div>;
  if (top.kind === 'roadBuilding') return <div class="box" data-testid="prompt-roads"><p><Icon name="road-horizon" /> Tap a glowing spot to build a free road. {top.left} left.</p><Err text={tapErr} /></div>;
  return (
    <div class="box" data-testid="prompt-steal">
      <h3><Icon name="users" /> Take a card from…</h3>
      <div class="chips">
        {top.victims.map((v) => (
          <button key={v} class="chip" data-testid={`steal-${v}`} onClick={() => run(() => send({ type: 'steal', victim: v }))}>
            <Icon name="hand-grabbing" size={18} /> <span class="swatch" style={{ background: state.players[v].color }} /> {nameOf(v)} ({handTotal(state.players[v].hand)} cards)
          </button>
        ))}
      </div>
      <Err text={err} />
    </div>
  );
}

function DiscardPicker({ count, hand, send }: { count: number; hand: Hand; send: Send }) {
  const [pick, setPick] = useState<Hand>({});
  const [run, err] = useRun();
  const n = handTotal(pick);
  const bump = (r: Resource, d: number) => {
    const v = (pick[r] ?? 0) + d;
    if (v < 0 || v > hand[r] || (d > 0 && n >= count)) return;
    setPick({ ...pick, [r]: v });
  };
  return (
    <div class="box" data-testid="prompt-discard">
      <h3><Icon name="cards" /> Give up {count} cards ({n} of {count})</h3>
      <div class="res-row">
        {RESOURCES.map((r) => (
          <div key={r} class="res-wrap">
            <button class={`res ${pick[r] ? 'on' : ''}`} data-testid={`discard-add-${r}`} disabled={hand[r] <= (pick[r] ?? 0) || n >= count} style={{ '--c': RES_COLOR[r] }} onClick={() => bump(r, 1)}>
              <span class="em"><ResIcon r={r} /></span><span>{LABEL[r]}</span><b>{pick[r] ?? 0}/{hand[r]}</b>
            </button>
            {(pick[r] ?? 0) > 0 && <button class="mini" aria-label={`Keep one ${LABEL[r]}`} data-testid={`discard-remove-${r}`} onClick={() => bump(r, -1)}><Icon name="minus" size={14} /></button>}
          </div>
        ))}
      </div>
      <button class="primary" data-testid="discard-confirm" disabled={n !== count} onClick={() => run(() => send({ type: 'discard', cards: pick }))}>
        <Icon name="check" /> Give up these {count}
      </button>
      <Err text={err} />
    </div>
  );
}

// ---- build sheet --------------------------------------------------------------

function BuildSheet(props: { state: NonNullable<RoomView['state']>; me: number; legal: Command[]; myTurn: boolean; freeToAct: boolean; mode: Mode; setMode: (m: Mode) => void; send: Send }) {
  const { state, me, legal, myTurn, freeToAct } = props;
  const [run, err] = useRun();
  const hand = state.players[me].hand;
  const rows: { key: 'road' | 'settlement' | 'city' | 'devCard'; label: string; icon: IconName; spot: Command['type'] }[] = [
    { key: 'road', label: 'Road', icon: 'road-horizon', spot: 'placeRoad' },
    { key: 'settlement', label: 'Settlement', icon: 'house', spot: 'placeSettlement' },
    { key: 'city', label: 'City', icon: 'buildings', spot: 'placeCity' },
    { key: 'devCard', label: 'Dev card', icon: 'cards', spot: 'buyDevCard' },
  ];
  return (
    <div class="box" data-testid="build-sheet">
      <div class="build-grid">
        {rows.map((r) => {
          const ok = legal.some((c) => c.type === r.spot);
          const why = !myTurn ? 'Wait for your turn' : !state.hasRolled ? 'Roll first' : !freeToAct ? 'Finish the open step' : !canAfford(hand, COSTS[r.key]) ? 'Not enough cards' : !ok ? (r.key === 'devCard' ? 'Deck is empty' : 'No place to build') : '';
          const isOn = props.mode === r.key;
          return (
            <button key={r.key} class={`build ${isOn ? 'on' : ''}`} data-testid={`build-${r.key}`} disabled={!ok}
              onClick={() => (r.key === 'devCard' ? run(() => props.send({ type: 'buyDevCard' })) : props.setMode(isOn ? null : r.key))}>
              {r.key === 'devCard' ? <img class="back-img" src={art('card-back')} alt="" width={22} height={33} /> : <Icon name={r.icon} size={26} />}
              <span class="bl">{r.label}</span>
              <Cost hand={COSTS[r.key]} />
              {why && <small class="muted">{why}</small>}
            </button>
          );
        })}
      </div>
      <Err text={err} />
    </div>
  );
}

// ---- development cards --------------------------------------------------------

function DevCards({ state, me, has, send }: { state: NonNullable<RoomView['state']>; me: number; has: (t: Command['type']) => boolean; send: Send }) {
  const p = state.players[me];
  const [run, err] = useRun();
  const [picker, setPicker] = useState<'yop' | 'monopoly' | null>(null);
  const [yop, setYop] = useState<Resource[]>([]);
  const need = Math.min(2, handTotal(state.bank)); // same rule as the engine
  // Close the pickers when the turn changes or the card can no longer be played.
  useEffect(() => { setPicker(null); setYop([]); }, [state.turn]);
  const canYop = has('playYearOfPlenty');
  const canMono = has('playMonopoly');
  useEffect(() => {
    if ((picker === 'yop' && !canYop) || (picker === 'monopoly' && !canMono)) setPicker(null);
  }, [picker, canYop, canMono]);
  const cards = (Object.keys(DEV_INFO) as DevCard[]).filter((c) => p.dev[c] > 0 || c !== 'vp');
  const playType: Record<string, Command['type']> = { knight: 'playKnight', roadBuilding: 'playRoadBuilding', yearOfPlenty: 'playYearOfPlenty', monopoly: 'playMonopoly' };
  const play = (c: DevCard) => {
    if (c === 'yearOfPlenty') { setYop([]); setPicker(picker === 'yop' ? null : 'yop'); }
    else if (c === 'monopoly') setPicker(picker === 'monopoly' ? null : 'monopoly');
    else run(() => send({ type: c === 'knight' ? 'playKnight' : 'playRoadBuilding' }));
  };
  return (
    <div class="box" data-testid="dev-cards">
      {cards.map((c) => {
        const info = DEV_INFO[c];
        const canPlay = c !== 'vp' && has(playType[c]);
        return (
          <div key={c} class="devrow">
            <img class="devcard-img" src={art(`card-${c}`)} alt="" width={48} height={72} />
            <div class="grow">
              <b>{info.name}</b> <span data-testid={`dev-count-${c}`}>x{p.dev[c]}</span>
              <div class="muted small">{info.desc}{p.devNew[c] > 0 && c !== 'vp' ? ` ${p.devNew[c]} new: can play next turn.` : ''}</div>
            </div>
            {c !== 'vp' && (
              <button data-testid={`dev-play-${c}`} disabled={!canPlay} onClick={() => play(c)}><Icon name="play" /> Play</button>
            )}
          </div>
        );
      })}
      {picker === 'yop' && (
        <div data-testid="year-picker">
          <p class="small">Pick {need} cards to take ({yop.length} of {need}):</p>
          <div class="res-row">
            {RESOURCES.map((r) => (
              <button key={r} class="res" data-testid={`year-pick-${r}`} disabled={yop.length >= need || state.bank[r] <= yop.filter((x) => x === r).length} style={{ '--c': RES_COLOR[r] }} onClick={() => setYop([...yop, r])}>
                <span class="em"><ResIcon r={r} /></span><span>{LABEL[r]}</span><b>{yop.filter((x) => x === r).length || ''}</b>
              </button>
            ))}
          </div>
          <div class="row">
            <button class="primary" data-testid="year-confirm" disabled={need === 0 || yop.length !== need} onClick={() => run(async () => { await send({ type: 'playYearOfPlenty', resources: yop }); setPicker(null); setYop([]); })}><Icon name="check" /> Take them</button>
            <button onClick={() => setYop([])}><Icon name="trash" /> Clear</button>
            <button onClick={() => { setPicker(null); setYop([]); }}><Icon name="x" /> Cancel</button>
          </div>
        </div>
      )}
      {picker === 'monopoly' && (
        <div data-testid="monopoly-picker">
          <p class="small">Which card do you want from everyone?</p>
          <div class="res-row">
            {RESOURCES.map((r) => (
              <button key={r} class="res" data-testid={`monopoly-pick-${r}`} style={{ '--c': RES_COLOR[r] }} onClick={() => run(async () => { await send({ type: 'playMonopoly', resource: r }); setPicker(null); })}>
                <span class="em"><ResIcon r={r} /></span><span>{LABEL[r]}</span>
              </button>
            ))}
          </div>
          <button onClick={() => setPicker(null)}><Icon name="x" /> Cancel</button>
        </div>
      )}
      <Err text={err} />
    </div>
  );
}

// ---- log, chat, admin ---------------------------------------------------------

function Log({ room, tiles }: { room: RoomView; tiles: Map<number, string> }) {
  const lines = [...room.log].reverse().slice(0, 120);
  return (
    <ol class="log" data-testid="log">
      {lines.map((l) => (
        <li key={l.seq} data-testid="log-line" class={l.reverted ? 'reverted' : l.actor.startsWith('admin') ? 'admin' : ''}>
          {l.bot && <Icon name="robot" size={14} />} {prettyLog(l.text, tiles.get(l.seq))}
        </li>
      ))}
    </ol>
  );
}

function Chat(props: { chat: ChatMsg[]; nameOf: (s: number) => string; code: string; canPost: boolean }) {
  const [text, setText] = useState('');
  const [run, err] = useRun();
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => ref.current?.scrollTo(0, ref.current.scrollHeight), [props.chat.length]);
  const sendMsg = (e: Event) => {
    e.preventDefault();
    if (!text.trim()) return;
    run(() => api.chat(props.code, text));
    setText('');
  };
  return (
    <div class="chat">
      <ol class="log chatlog" ref={ref}>
        {props.chat.map((m) => (
          <li key={m.id}><strong>{props.nameOf(m.seat)}:</strong> {m.text}</li>
        ))}
      </ol>
      {props.canPost && (
        <form onSubmit={sendMsg} class="row">
          <input value={text} maxLength={500} onInput={(e) => setText(e.currentTarget.value)} placeholder="Say something…" data-testid="chat-input" />
          <button data-testid="chat-send"><Icon name="paper-plane-tilt" /> Send</button>
        </form>
      )}
      <Err text={err} />
    </div>
  );
}

function Admin({ code, room }: { code: string; room: RoomView }) {
  const [d1, setD1] = useState(3);
  const [d2, setD2] = useState(4);
  const [run, err] = useRun();
  const state = room.state!;
  const [pts, setPts] = useState(String(state.rules.victoryPoints));
  useEffect(() => setPts(String(state.rules.victoryPoints)), [state.rules.victoryPoints]);
  // Only send when the person is done typing (Enter or leaving the box), not on every spinner tick.
  const commitPts = () => {
    const n = Math.round(+pts);
    if (n === state.rules.victoryPoints) return;
    if (!(n >= 3 && n <= 30)) { setPts(String(state.rules.victoryPoints)); return; }
    run(() => api.command(code, { type: 'admin.setRules', rules: { victoryPoints: n } }));
  };
  return (
    <div class="admin box">
      <div class="row">
        <button onClick={() => run(() => api.undo(code, 1))}><Icon name="arrow-u-up-left" /> Undo last</button>
        <button onClick={() => run(() => api.undo(code, 2))}><Icon name="arrow-u-up-left" /> Undo 2</button>
      </div>
      <div class="row">
        <span>Next roll</span>
        <select value={d1} onChange={(e) => setD1(+e.currentTarget.value)}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select>
        <select value={d2} onChange={(e) => setD2(+e.currentTarget.value)}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select>
        <button onClick={() => run(() => api.command(code, { type: 'admin.forceDice', dice: [d1, d2] }))}><Icon name="check" /> Set</button>
      </div>
      <div class="row">
        <span>Whose turn</span>
        <select value={state.current} onChange={(e) => run(() => api.command(code, { type: 'admin.setCurrent', seat: +e.currentTarget.value }))}>
          {state.players.map((p) => <option key={p.seat} value={p.seat}>{p.name}</option>)}
        </select>
      </div>
      <div class="row">
        <span>Points to win</span>
        <input type="number" min={3} max={30} value={pts} aria-label="Points to win"
          onInput={(e) => setPts(e.currentTarget.value)} onBlur={commitPts} onKeyDown={(e) => e.key === 'Enter' && commitPts()} />
      </div>
      <a class="button" href={api.exportUrl(code)} download><Icon name="download" /> Save the game</a>
      <Err text={err} />
      <p class="muted small">More admin tools arrive later.</p>
    </div>
  );
}

// ---- win screen ---------------------------------------------------------------

function WinScreen({ room, onSeeBoard }: { room: RoomView; onSeeBoard: () => void }) {
  const state = room.state!;
  const winner = state.winner ?? state.current;
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => titleRef.current?.focus(), []);
  const rows = state.players
    .map((p) => ({ p, vp: victoryPoints(state, p.seat, { includeHidden: true }) }))
    .sort((a, b) => b.vp - a.vp);
  return (
    <div class="win" data-testid="win-screen" role="dialog" aria-modal="true" aria-labelledby="win-title">
      <div class="win-card">
        <img class="trophy-img" src={art('trophy')} alt="" width={112} height={112} />
        <h2 id="win-title" ref={titleRef} tabIndex={-1} data-testid="win-title">{state.players[winner].name} won!</h2>
        <ol class="final">
          {rows.map(({ p, vp }) => (
            <li key={p.seat} class={p.seat === winner ? 'champ' : ''} data-testid={`final-${p.seat}`}>
              <span class="swatch" style={{ background: p.color }} /> <span class="grow">{p.name}</span> <b>{vp} points</b>
            </li>
          ))}
        </ol>
        <a class="button primary" href="https://collinsgames.com" data-testid="win-back"><Icon name="arrow-left" /> Back to all games</a>
        <button onClick={onSeeBoard} data-testid="win-see-board"><Icon name="path" /> Look at the board</button>
      </div>
    </div>
  );
}
