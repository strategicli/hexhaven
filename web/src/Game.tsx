import type { ComponentChildren } from "preact";
import { AdvancedRules, resetPatch } from "./AdvancedRules.tsx";
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  COSTS,
  type AdminCommand,
  RESOURCES,
  canAfford,
  cardKinds,
  costOf,
  handTotal,
  HIDDEN_CARD,
  legalCitySpots,
  legalCommands,
  legalRoadSpots,
  legalSettlementSpots,
  longestRoadLength,
  victoryPoints,
  type Command,
  type DevCard,
  type GameState,
  type Hand,
  type ModPending,
  type Pending,
  type Resource,
  type TradeOffer,
} from '../../engine/index.ts';
import { api, type ChatMsg, type RoomView } from './api.ts';
import { Board, type Ghost, type Targets } from './Board.tsx';
import { Dice } from './Dice.tsx';
import { TurnOrder } from './TurnOrder.tsx';
import { Icon, type IconName } from './icons.tsx';
import { BankTrade, Composer, emptyDraft, Offers, type Draft } from './Trade.tsx';
import { art, Cost, Err, HAS_ART, ICON, LABEL, prettyLog, ResIcon, RES_COLOR, tileName, useRun } from './util.tsx';
import { activeWeb, webOwner } from './modules/index.ts';
import type { BuildItem, ViewProps, WebModule } from './modules/api.ts';

type Snap = 'peek' | 'half' | 'full';
type Tab = 'build' | 'trade' | 'cards' | 'log' | 'chat' | 'admin';
type Open = Exclude<Pending, { kind: 'discard' }>;
const openOf = (ps: Pending[]) => ps.find((p): p is Open => p.kind !== 'discard');
/** Selected build item key (base: road/settlement/city; modules: "sea.ship"...), or null. */
type Mode = string | null;
const isMod = (p: Pending): p is ModPending => p.kind.includes('.');

const BASE_ITEMS: BuildItem[] = [
  { key: 'road', label: 'Road', icon: 'road-horizon', cost: COSTS.road, commands: ['placeRoad'] },
  { key: 'settlement', label: 'Settlement', icon: 'house', cost: COSTS.settlement, commands: ['placeSettlement'] },
  { key: 'city', label: 'City', icon: 'buildings', cost: COSTS.city, commands: ['placeCity'] },
  { key: 'devCard', label: 'Dev card', icon: 'cards', cost: COSTS.devCard, command: { type: 'buyDevCard' } },
];

function buildItems(state: GameState, me: number, mods: WebModule[]): BuildItem[] {
  const hide = mods.flatMap((m) => m.hideBase ?? []);
  // Show what this player really pays: Pip the Planner, the Apothecary and the like lower it.
  return [...BASE_ITEMS.filter((i) => !(i.key === 'devCard' && hide.includes('devCard'))), ...mods.flatMap((m) => m.buildItems?.(state, me) ?? [])]
    .map((i) => (i.cost ? { ...i, cost: costOf(state, me, i.key, i.cost) } : i));
}

type Spot = { kind: 'vertex' | 'edge' | 'hex'; key: string };
/** Where on the board a command happens (its vertex/edge/hex field), if anywhere. */
function spotOf(c: Command): Spot | null {
  const x = c as Record<string, unknown>;
  if (typeof x.vertex === 'string') return { kind: 'vertex', key: x.vertex };
  if (typeof x.edge === 'string') return { kind: 'edge', key: x.edge };
  if (typeof x.hex === 'string') return { kind: 'hex', key: x.hex };
  return null;
}
/** The starting spot of a move command (its `from` field), if any. */
function fromOf(state: GameState, c: Command): Spot | null {
  const f = (c as Record<string, unknown>).from;
  if (typeof f !== 'string') return null;
  return { kind: f.includes('|') ? 'edge' : state.board.vertices[f] ? 'vertex' : 'hex', key: f };
}
/** Short button text for a command with no picker of its own. */
function commandLabel(c: Command): string {
  const { type, ...rest } = c as Record<string, unknown>;
  const args = Object.values(rest).map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ');
  return `${String(type).replace(/^\w+\./, '')}${args ? ` (${args})` : ''}`;
}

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
const CONFIRM = new Set<string>(['placeSettlement', 'placeCity', 'placeRoad', 'buyDevCard']);
/** What a pending build is called, and what it costs (free in setup and with Road Building). */
function previewInfo(c: Command, state: GameState, me: number): { text: string; cost: Hand | null } {
  const free = state.phase === 'setup' || state.pending.some((p) => p.kind === 'roadBuilding' && p.seat === me);
  const text = c.type === 'placeSettlement' ? 'Build a house here?' : c.type === 'placeCity' ? 'Upgrade to a city here?' : c.type === 'placeRoad' ? 'Build a road here?' : 'Buy a development card?';
  const kind = c.type === 'placeSettlement' ? 'settlement' : c.type === 'placeCity' ? 'city' : c.type === 'placeRoad' ? 'road' : 'devCard';
  return { text, cost: free && c.type !== 'buyDevCard' ? null : costOf(state, me, kind) };
}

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
  /** What is happening right now, in words ("Computer 2 is rolling…", "Ann built a road"). */
  narration: string | null;
  /** Sends my move (placements show on the board before the server answers). */
  send: (c: Command) => Promise<void>;
  onChanged: () => Promise<void> | void;
}

export function Game(props: GameProps) {
  const { room, code, mySeat: me, isAdmin, chat, thinking, narration, discs } = props;
  const state = room.state!;
  const [mode, setMode] = useState<Mode>(null);
  const [tab, setTab] = useState<Tab>(me === null ? 'log' : 'build');
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [run, err] = useRun();
  const [seeBoard, setSeeBoard] = useState(false);
  // Phone bottom sheet: which of three heights it rests at, plus a live height while the handle is dragged.
  const [snap, setSnap] = useState<Snap>('peek');
  const [drag, setDrag] = useState<number | null>(null);
  const [peekH, setPeekH] = useState(280);
  const [mainH, setMainH] = useState(600);
  const mainRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const dragStart = useRef({ y: 0, h: 0, moved: 0 });
  const [busy, setBusy] = useState(false);
  /** A build or purchase waiting for Confirm. */
  const [preview, setPreview] = useState<Command | null>(null);
  /** The End turn button was pressed and is waiting for "Yes". */
  const [confirmEnd, setConfirmEnd] = useState(false);

  const nameOf = (s: number) => room.seats.find((x) => x.seat === s)?.name ?? state.players[s]?.name ?? `Seat ${s + 1}`;
  const myTurn = me !== null && me === state.current;
  const over = state.phase === 'over';
  const legal = useMemo(() => (me !== null ? legalCommands(state, me) : []), [state, me]);
  const has = (t: Command['type']) => legal.some((c) => c.type === t);

  const anyDiscard = state.pending.some((p) => p.kind === 'discard');
  const myDiscard = state.pending.find((p) => p.kind === 'discard' && p.seat === me);
  const top = anyDiscard ? undefined : openOf(state.pending);
  const freeToAct = state.phase === 'main' && state.hasRolled && state.pending.length === 0;

  const mods = activeWeb(state);
  const items = me !== null ? buildItems(state, me, mods) : [];
  // A prompt addressed to me that I can answer now (discards and module prompts may be answered in any order).
  const promptMine = state.phase === 'main' && me !== null && legal.length > 0 && state.pending.some((p) => p.seat === me);
  const [from, setFrom] = useState<string | null>(null);

  useEffect(() => {
    if (!myTurn || !freeToAct) setMode(null);
  }, [myTurn, freeToAct]);
  useEffect(() => setFrom(null), [mode, state.seq]);
  // Measure the play area, and the sheet while it rests at peek (its natural height).
  // The ref (not the state) is read inside the observer, so a callback fired by the resize itself sees the new snap.
  const resting = useRef(true);
  resting.current = snap === 'peek' && drag === null;
  useEffect(() => {
    const m = mainRef.current, sh = sheetRef.current;
    if (!m || !sh || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      setMainH(m.clientHeight);
      if (resting.current && sh.offsetHeight > 0) setPeekH(sh.offsetHeight);
    });
    ro.observe(m);
    ro.observe(sh);
    return () => ro.disconnect();
  }, []);
  // Choosing something to build means looking at the board: drop the sheet back to peek.
  useEffect(() => { if (mode) setSnap('peek'); }, [mode]);
  const half = Math.max(peekH + 200, Math.round(mainH * 0.5));
  const full = Math.max(half + 60, mainH - 100);
  const sheetH = drag ?? (snap === 'peek' ? null : snap === 'half' ? half : full);
  const nextSnap: Record<Snap, Snap> = { peek: 'half', half: 'full', full: 'peek' };
  const onGrabUp = () => {
    const d = dragStart.current;
    if (d.moved < 6) setSnap(nextSnap[snap]);
    else {
      const h = drag ?? d.h;
      const opts: [Snap, number][] = [['peek', peekH], ['half', half], ['full', full]];
      setSnap(opts.reduce((a, b) => (Math.abs(b[1] - h) < Math.abs(a[1] - h) ? b : a))[0]);
    }
    setDrag(null);
  };
  useEffect(() => setPreview(null), [mode, state.seq, over]);
  useEffect(() => setConfirmEnd(false), [state.seq, mode, over]);

  // ---- what the board lets me tap: legal commands that name a board spot ----
  const tapCmds: Command[] = useMemo(() => {
    if (me === null || over || thinking || busy) return [];
    if (state.phase === 'setup') return myTurn ? legal : [];
    if (promptMine) return legal.filter((c) => spotOf(c));
    if (myTurn && freeToAct && mode) {
      const it = items.find((i) => i.key === mode);
      return it?.commands ? legal.filter((c) => it.commands!.includes(c.type)) : [];
    }
    return [];
  }, [legal, me, myTurn, mode, over, freeToAct, thinking, busy, promptMine]);
  // Move commands (with `from`) take two taps: first the piece, then where it goes.
  const twoStep = tapCmds.some((c) => fromOf(state, c));
  const picking = twoStep && from === null;
  const shown = picking ? tapCmds : twoStep ? tapCmds.filter((c) => (c as Record<string, unknown>).from === from) : tapCmds;
  const targets: Targets = useMemo(() => {
    const t: Required<Targets> = { vertices: [], edges: [], hexes: [] };
    for (const c of shown) {
      const sp = picking ? fromOf(state, c) : spotOf(c);
      if (!sp) continue;
      const list = sp.kind === 'vertex' ? t.vertices : sp.kind === 'edge' ? t.edges : t.hexes;
      if (!list.includes(sp.key)) list.push(sp.key);
    }
    return t;
  }, [shown, picking]);

  // Throws on failure, so each caller can show the message beside its own control.
  const sendCmd: Send = async (c) => {
    if (busy) throw new Error('One moment, still sending the last move.');
    setBusy(true);
    try {
      await props.send(c);
      setMode(null);
    } finally {
      setBusy(false);
    }
  };
  const send = (c: Command) => run(() => sendCmd(c));
  const onTap = (kind: Spot['kind'], key: string) => {
    if (picking) return setFrom(key);
    const c = shown.find((x) => {
      const sp = spotOf(x);
      return sp?.kind === kind && sp.key === key;
    });
    if (!c) return;
    // Houses, cities and roads wait for a Confirm; everything else goes straight away.
    if (CONFIRM.has(c.type)) setPreview(c);
    else send(c);
  };
  const onVertex = (v: string) => onTap('vertex', v);
  const onEdge = (e: string) => onTap('edge', e);
  const onHex = (h: string) => onTap('hex', h);

  // ---- status line ----
  const mp = me !== null ? state.players[me] : null;
  const botName = (s: number) => room.seats.find((x) => x.seat === s)?.bot != null;
  let status: string;
  if (over) status = `${nameOf(state.winner ?? state.current)} won the game!`;
  else if (thinking) status = narration ?? `${thinking} is thinking…`;
  else if (narration && !(me !== null && (myTurn || !!myDiscard || promptMine || (!anyDiscard && !!top && top.seat === me)))) status = narration; // what someone else just did, while nothing is asked of me
  else if (state.orderRoll && !state.orderRoll.fin) {
    status = myTurn ? 'Roll the dice to see who goes first' : `${nameOf(state.current)} is rolling for turn order`;
  } else if (state.phase === 'setup') {
    const first = state.setup!.step < state.players.length;
    const ord = first ? 'first' : 'second';
    if (myTurn) status = state.setup!.vertex ? 'Now pick a road next to your new settlement' : `Pick a spot for your ${ord} settlement`;
    else status = botName(state.current) ? `${nameOf(state.current)} is thinking…` : `${nameOf(state.current)} is picking a spot for a ${ord} settlement`;
  } else if (myDiscard?.kind === 'discard') status = `A 7 was rolled! Choose ${myDiscard.count} cards to give up`;
  else if (promptMine && !anyDiscard && state.pending.some((p) => p.seat === me && isMod(p))) {
    const p = state.pending.find((x): x is ModPending => x.seat === me && isMod(x))!;
    status = webOwner(state, p.kind)?.promptText?.(p, true, nameOf(me!)) ?? 'Your move: see the prompt';
  } else if (top && isMod(top)) {
    status = webOwner(state, top.kind)?.promptText?.(top, top.seat === me, nameOf(top.seat)) ?? `Waiting for ${nameOf(top.seat)}`;
  }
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
    const label = items.find((i) => i.key === mode)?.label.toLowerCase() ?? mode;
    status = picking ? `Tap the piece to move` : `Tap a glowing spot: ${label}`;
  } else if (state.sbp) {
    status = botName(state.current) ? `${nameOf(state.current)} is thinking…` : state.sbp.paired ? (myTurn ? 'Your paired turn: build, trade with the bank, play a card, or end it' : `Paired turn: ${nameOf(state.current)} may build and play a card`) : myTurn ? 'Special Building Phase: build or buy, or pass' : `Special Building Phase: ${nameOf(state.current)} may build or buy`;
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
    setSnap((s) => (s === 'peek' ? 'half' : s));
  };

  const canTrade = myTurn && freeToAct && !state.sbp; // no trading in the Special Building Phase
  const canBank = myTurn && freeToAct && !(state.sbp && !state.sbp.paired); // a paired turn may still trade with the bank
  /** Not my turn, but I may still ask the current player for a trade (the engine allows exactly that). */
  const canOffer = me !== null && !myTurn && freeToAct && !state.sbp;
  const offersForMe = me !== null ? state.offers.filter((o) => o.to.includes(me)) : [];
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
  const ghost: Ghost | null = (() => {
    if (!preview || me === null) return null;
    const x = preview as Record<string, string>;
    const kind = preview.type === 'placeSettlement' ? 'settlement' : preview.type === 'placeCity' ? 'city' : preview.type === 'placeRoad' ? 'road' : null;
    return kind ? { kind, at: x.vertex ?? x.edge, color: state.players[me].color } : null;
  })();
  // A computer is acting (its moves are being replayed, or it is its turn): show it clearly.
  const actingName = thinking ?? (!over && botName(state.current) ? nameOf(state.current) : null);
  const acting = !!actingName;
  const actingColor = room.seats.find((s) => s.name === actingName)?.color ?? '#e8b04a';
  const myPrompt = !over && me !== null && (!!myDiscard || promptMine || (!anyDiscard && !!top && top.seat === me));
  const tapPrompt = !over && promptMine && tapCmds.length > 0;
  const view: ViewProps | null = me !== null ? { state, me, legal, send: sendCmd, nameOf } : null;
  const hideDev = mods.some((m) => m.hideBase?.includes('devCards'));
  const tabs: Tab[] = me === null ? ['log', 'chat'] : ['build', 'trade', 'cards', 'log', 'chat', ...(isAdmin ? (['admin'] as Tab[]) : [])];
  // At the low "peek" height a pinned question (an offer, a card pick) would be cut off: lift the panel when a new one arrives.
  const needsRoom = !over && me !== null && ((myPrompt && !tapPrompt) || offersForMe.some((o) => o.responses[me] === undefined));
  const needsKey = needsRoom ? `${offersForMe.map((o) => o.id).join(',')}|${state.pending.filter((p) => p.seat === me).map((p) => p.kind).join(',')}` : '';
  useEffect(() => {
    if (needsKey) setSnap((s) => (s === 'peek' ? 'half' : s));
  }, [needsKey]);
  const endTurnBtn = state.phase === 'main' && !myPrompt && !state.sbp && (
    <button class={`primary big${primary.cmd?.type === 'roll' ? '' : ' compact'}`} data-testid="primary-button" disabled={!primary.cmd || busy} onClick={() => primary.cmd && (primary.cmd.type === 'endTurn' ? setConfirmEnd(true) : send(primary.cmd))}>
      <Icon name={primary.icon} size={20} /> {primary.label}
    </button>
  );
  const compactPrimary = primary.cmd?.type !== 'roll';

  return (
    <>
      <Players room={room} me={me} />
      <div ref={mainRef} style={{ '--peek': `${peekH}px` }} class={`main ${thinking ? 'locked' : ''} ${myPrompt || state.offers.some((o) => me !== null && (o.to.includes(me) || o.from === me)) ? 'prompting' : ''}`}>
        <div class="board-col">
      <div class="status" data-testid="status" role="status">
        {acting && <span class="hourglass" data-testid="thinking-icon"><Icon name="hourglass" size={22} /></span>}
        <span class="grow">{status}</span>
        {state.dice && (
          <span class="dice" data-testid="dice" aria-label={`Rolled ${state.dice.total}`}>
            <Dice dice={state.dice.white} rollKey={`t${state.turn}:${state.dice.white}`} size={40} total={state.dice.total} red={mods.some((m) => m.redDie)} />
            {mods.map((m) => m.diceExtra?.(state)).filter(Boolean).map((t) => <small key={t} class="dice-extra" data-testid="dice-extra">{t}</small>)}
          </span>
        )}
      </div>
        <section class={`board-wrap ${acting ? 'acting' : ''}`} data-testid="board-wrap" style={acting ? { '--who': actingColor } : undefined}>
          <Board state={state} targets={ghost ? { ...targets, vertices: targets.vertices?.filter((v) => v !== ghost.at), edges: targets.edges?.filter((e) => e !== ghost.at) } : targets} ghost={ghost} discs={discs} onVertex={onVertex} onEdge={onEdge} onHex={onHex} />
        </section>
        </div>
        <aside ref={sheetRef} class={`side snap-${snap} ${drag !== null ? 'dragging' : ''} ${sheetH !== null ? 'sized' : ''}`} style={sheetH !== null ? { '--sheet-h': `${sheetH}px` } : undefined}>
          <div class="sheet-top">
          <button class="grab" aria-label={snap === 'full' ? 'Lower the panel' : 'Raise the panel'} data-testid="sheet-handle"
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); dragStart.current = { y: e.clientY, h: sheetRef.current?.offsetHeight ?? peekH, moved: 0 }; }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const d = dragStart.current;
              d.moved = Math.max(d.moved, Math.abs(d.y - e.clientY));
              if (d.moved >= 6) setDrag(Math.min(full, Math.max(peekH, d.h + d.y - e.clientY)));
            }}
            onPointerUp={onGrabUp}
            onPointerCancel={() => setDrag(null)}
            onClick={(e) => { if (e.detail === 0) setSnap(nextSnap[snap]); }}><i /></button>
          {me !== null && !over && (
            <div class="side-fixed">
              {mp && view && <MyHand key={me} view={view} mods={mods} aside={compactPrimary && !confirmEnd ? endTurnBtn : null} />}
              <TurnOrder state={state} me={me} admin={isAdmin} nameOf={nameOf} send={sendCmd} />
              {state.sbp && !myPrompt && <SpecialBuild state={state} me={me} nameOf={nameOf} busy={busy} onPass={() => send({ type: 'endTurn' })} />}
              {preview && (
                <div class="confirm-bar" data-testid="confirm-bar" role="group" aria-label="Confirm your build">
                  <p class="confirm-text"><b>{previewInfo(preview, state, me).text}</b> {previewInfo(preview, state, me).cost && <Cost hand={previewInfo(preview, state, me).cost!} />}</p>
                  <div class="actions">
                    <button class="primary big" data-testid="confirm-place" disabled={busy} onClick={() => run(async () => { const c = preview; setPreview(null); await sendCmd(c); })}>
                      <Icon name="check" size={24} /> Confirm
                    </button>
                    <button class="big" data-testid="cancel-place" onClick={() => setPreview(null)}>
                      <Icon name="x" size={24} /> Cancel
                    </button>
                  </div>
                </div>
              )}
              {confirmEnd && (
                <div class="confirm-bar" data-testid="end-confirm-bar" role="group" aria-label="Confirm ending your turn">
                  <p class="confirm-text"><b>End your turn?</b> <span class="muted small">Anything you have not built or traded is over.</span></p>
                  <div class="actions">
                    <button class="primary big" data-testid="end-confirm" disabled={busy} onClick={() => run(async () => { setConfirmEnd(false); await sendCmd({ type: 'endTurn' }); })}>
                      <Icon name="flag" size={24} /> Yes, end turn
                    </button>
                    <button class="big" data-testid="end-cancel" onClick={() => setConfirmEnd(false)}>
                      <Icon name="x" size={24} /> Keep playing
                    </button>
                  </div>
                </div>
              )}
              <div class="actions">
                {!compactPrimary && endTurnBtn}
                {(mode || from !== null) && (
                  <button data-testid="build-cancel" onClick={() => { setMode(null); setFrom(null); }}>
                    <Icon name="x" /> Cancel
                  </button>
                )}
              </div>
              {!tapPrompt && (primary.cmd || state.phase !== 'main') && <Err text={err} />}
              {/* Anything meant for me is pinned here, so it is never hidden behind the tabs. */}
              <Prompt view={view!} tapErr={tapPrompt ? err : ''} />
              <Offers code={code} state={state} me={me} onCounter={counter} />
            </div>
          )}
          <nav class="tabs" role="tablist">
            {tabs.map((t) => (
              <button key={t} role="tab" id={`tabbtn-${t}`} aria-controls="tabpanel" aria-selected={tab === t} class={`${tab === t ? 'on' : ''}${t === 'trade' && offersForMe.length > 0 && tab !== 'trade' ? ' alert' : ''}`} data-testid={`tab-${t}`} onClick={() => { setTab(t); setSnap((s) => (s === 'peek' ? 'half' : s)); }}>
                <Icon name={TAB_ICON[t]} size={18} /> {TAB_LABEL[t]}
                {t === 'trade' && offersForMe.length > 0 && <b class="tab-badge" data-testid="trade-badge" aria-label={`${offersForMe.length} offer${offersForMe.length > 1 ? 's' : ''} for you`}>{offersForMe.length}</b>}
              </button>
            ))}
          </nav>
          </div>
          <div class="side-scroll">
            <div class="tabpanel" id="tabpanel" role="tabpanel" aria-labelledby={`tabbtn-${tab}`}>
              {tab === 'build' && me !== null && <BuildSheet onPreview={setPreview} state={state} me={me} items={items} legal={legal} myTurn={myTurn} freeToAct={freeToAct} mode={mode} setMode={setMode} send={sendCmd} />}
              {tab === 'trade' && me !== null && (
                <>
                  <BankTrade code={code} state={state} me={me} canTrade={canBank} />
                  <Composer code={code} state={state} me={me} draft={draft} setDraft={setDraft} canTrade={canTrade} canOffer={canOffer} freeToAct={freeToAct} />
                </>
              )}
              {tab === 'cards' && me !== null && !hideDev && <DevCards state={state} me={me} has={has} send={sendCmd} />}
              {tab === 'cards' && view && mods.map((m) => m.panel && <m.panel key={m.id} {...view} />)}
              {tab === 'log' && <Log room={room} tiles={robberTiles.current} me={me} />}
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

// ---- Special Building Phase (5-6 players) ----

/** Between turns, each other player in order may build or buy. A big Pass button makes skipping quick. */
function SpecialBuild({ state, me, nameOf, busy, onPass }: { state: GameState; me: number; nameOf: (s: number) => string; busy: boolean; onPass: () => void }) {
  const sbp = state.sbp!;
  const mine = state.current === me;
  const later = sbp.left.map(nameOf);
  return (
    <div class="box sbp" data-testid="sbp-box">
      <h3><Icon name="hammer" /> {sbp.paired ? 'Paired turn' : 'Special Building Phase'}</h3>
      {mine ? (
        <>
          <p>{sbp.paired ? 'Your paired turn: build, trade with the bank and play a card. No rolling and no trading with players.' : 'Your turn to build or buy. No trading and no playing cards.'}</p>
          <div class="actions">
            <button class="primary big" data-testid="sbp-pass" disabled={busy} onClick={onPass}><Icon name="flag" size={24} /> Pass</button>
          </div>
        </>
      ) : (
        <p><Icon name="hourglass" /> {nameOf(state.current)} {sbp.paired ? 'may build, trade with the bank or play a card' : 'may build or buy'}.</p>
      )}
      <p class="small muted">{later.length ? `Then: ${later.join(', ')}. ` : ''}{nameOf(sbp.then)} plays next.</p>
    </div>
  );
}

// ---- players strip ----------------------------------------------------------

function Players({ room, me }: { room: RoomView; me: number | null }) {
  const state = room.state!;
  const over = state.phase === 'over';
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // Only the strip scrolls (never the page): bring the current player into view.
    const ul = ref.current, li = ul?.querySelector<HTMLElement>('li.current');
    if (ul && li) ul.scrollTo({ left: li.offsetLeft - ul.offsetLeft - 8, behavior: 'smooth' });
  }, [state.current]);
  return (
    <ul class="players" data-testid="players" ref={ref}>
      {state.players.map((p) => {
        const seat = room.seats.find((s) => s.seat === p.seat);
        const lr = longestRoadLength(state, p.seat);
        const devs = Object.values(p.dev).reduce((a, b) => a + b, 0);
        return (
          <li key={p.seat} class={p.seat === state.current && state.phase !== 'over' ? 'current' : ''} data-testid={`player-${p.seat}`} style={{ borderLeftColor: p.color }}>
            <div class="pname">
              {state.order && <b class="ord" title="Turn order">{state.order.indexOf(p.seat) + 1}</b>}
              <span class="nm">{p.name}</span>
            </div>
            <div class="pstats">
              {/* Everyone sees the points anyone can count; hidden victory-point cards are added only for their owner, and for all at the end. */}
              <span title={p.seat === me ? 'Your points, including hidden victory-point cards' : over ? 'Final points' : 'Points you can see (hidden victory-point cards are not counted)'} data-testid={`vp-${p.seat}`}>
                <Icon name="trophy" size={14} /> {victoryPoints(state, p.seat, { includeHidden: p.seat === me || over })}
              </span>
              <span title="Resource cards" data-testid={`cards-${p.seat}`}><Icon name="cards" size={14} /> {handTotal(p.hand)}</span>
              <span title="Development cards held" data-testid={`devs-${p.seat}`}>dev {devs}</span>
              <span title="Knights played"><Icon name="sword" size={14} /> {p.played.knight}</span>
            </div>
            <div class="badges">
              {state.longestRoad === p.seat && <span class="badge" data-testid={`longest-road-${p.seat}`}><Icon name="road-horizon" size={14} /> Longest road {lr}</span>}
              {state.largestArmy === p.seat && <span class="badge" data-testid={`largest-army-${p.seat}`}><Icon name="sword" size={14} /> Largest army</span>}
              {activeWeb(state).map((m) => m.playerBadges && <m.playerBadges key={m.id} state={state} seat={p.seat} />)}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ---- my hand ----------------------------------------------------------------

function MyHand({ view, mods, aside }: { view: ViewProps; mods: WebModule[]; aside?: ComponentChildren }) {
  const { state, me } = view;
  const p = state.players[me];
  const total = victoryPoints(state, me, { includeHidden: true });
  // "+1" / "-1" pops on a card whose count just changed, then fades.
  const handSig = JSON.stringify(p.hand);
  const prevHand = useRef<Record<string, number> | null>(null);
  const [delta, setDelta] = useState<{ d: Record<string, number>; k: number }>({ d: {}, k: 0 });
  useEffect(() => {
    const was = prevHand.current;
    prevHand.current = { ...p.hand };
    if (!was) return;
    const d: Record<string, number> = {};
    for (const r of Object.keys(p.hand)) if ((p.hand[r] ?? 0) !== (was[r] ?? 0)) d[r] = (p.hand[r] ?? 0) - (was[r] ?? 0);
    if (!Object.keys(d).length) return;
    setDelta((o) => ({ d, k: o.k + 1 }));
    const t = window.setTimeout(() => setDelta((o) => ({ ...o, d: {} })), 2000);
    return () => clearTimeout(t);
  }, [handSig]);
  return (
    <div class="hand" data-testid="hand">
      <div class="cards">
        {cardKinds(state).map((r) => (
          <span key={r} class={`rcard ${p.hand[r] ? '' : 'zero'}`} style={{ '--c': RES_COLOR[r] }} data-testid={`hand-${r}`}>
            {HAS_ART.has(r) ? <img class="rcard-img" src={art(`card-${r}`)} alt="" width={40} height={60} /> : <span class="em">{ICON[r]}</span>}
            {delta.d[r] ? <i key={delta.k} class={`delta ${delta.d[r] > 0 ? 'up' : 'down'}`} data-testid={`delta-${r}`} aria-hidden="true">{delta.d[r] > 0 ? '+' : ''}{delta.d[r]}</i> : null}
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
        {/* the End turn button sits here, small, so the pinned offers and prompts below get the room */}
        {aside}
      </p>
      {mods.map((m) => m.handExtra && <m.handExtra key={m.id} {...view} />)}
    </div>
  );
}

// ---- prompts ----------------------------------------------------------------

function Prompt({ view, tapErr }: { view: ViewProps; tapErr: string }) {
  const { state, me, nameOf, send, legal } = view;
  const [run, err] = useRun();
  const discards = state.pending.filter((p) => p.kind === 'discard');
  const mine = discards.find((p) => p.seat === me);
  // Keyed on the hand so a second 7 right after a discard starts a fresh picker. Without it the old
  // picks (say 11 bricks) outlive the smaller hand and every button stays locked.
  if (mine?.kind === 'discard') return <DiscardPicker key={JSON.stringify(state.players[me].hand)} count={mine.count} hand={state.players[me].hand} kinds={cardKinds(state)} send={send} />;
  if (discards.length) {
    return <div class="box" data-testid="prompt-waiting"><Icon name="hourglass" /> Waiting for {discards.map((d) => nameOf(d.seat)).join(' and ')} to give up cards.</div>;
  }
  // A module prompt addressed to me that I can answer now.
  const modMine = legal.length ? state.pending.find((p): p is ModPending => p.seat === me && isMod(p)) : undefined;
  if (modMine) {
    const w = webOwner(state, modMine.kind);
    if (w?.prompt) return <w.prompt {...view} pending={modMine} />;
    return <FallbackPrompt view={view} pending={modMine} tapErr={tapErr} />;
  }
  const top = openOf(state.pending);
  if (!top) return null;
  if (isMod(top)) {
    const text = webOwner(state, top.kind)?.promptText?.(top, top.seat === me, nameOf(top.seat)) ?? `Waiting for ${nameOf(top.seat)}`;
    return <div class="box" data-testid="prompt-waiting"><Icon name="hourglass" /> {text}</div>;
  }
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

/** Used for a module prompt whose module has no picker yet: tap spots on the board, or one button per other command. */
function FallbackPrompt({ view, pending, tapErr }: { view: ViewProps; pending: ModPending; tapErr: string }) {
  const [run, err] = useRun();
  const buttons = view.legal.filter((c) => !spotOf(c));
  const spots = view.legal.length - buttons.length;
  return (
    <div class="box" data-testid="prompt-module">
      <p><Icon name="hourglass" /> {webOwner(view.state, pending.kind)?.promptText?.(pending, true, view.nameOf(view.me)) ?? pending.kind}</p>
      {spots > 0 && <p class="small">Tap a glowing spot on the board.</p>}
      <div class="chips">
        {buttons.map((c, i) => <button key={i} class="chip" data-testid={`prompt-cmd-${i}`} onClick={() => run(() => view.send(c))}>{commandLabel(c)}</button>)}
      </div>
      <Err text={err || tapErr} />
    </div>
  );
}

function DiscardPicker({ count, hand, kinds, send }: { count: number; hand: Hand; kinds: string[]; send: Send }) {
  const [pick, setPick] = useState<Hand>({});
  const [run, err] = useRun();
  const n = handTotal(pick);
  const bump = (r: string, d: number) => {
    const v = (pick[r] ?? 0) + d;
    if (v < 0 || v > hand[r] || (d > 0 && n >= count)) return;
    setPick({ ...pick, [r]: v });
  };
  return (
    <div class="box" data-testid="prompt-discard">
      <h3><Icon name="cards" /> Give up {count} cards ({n} of {count})</h3>
      <div class="res-row">
        {kinds.map((r) => (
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

function BuildSheet(props: { onPreview: (c: Command) => void; state: NonNullable<RoomView['state']>; me: number; items: BuildItem[]; legal: Command[]; myTurn: boolean; freeToAct: boolean; mode: Mode; setMode: (m: Mode) => void; send: Send }) {
  const { state, me, legal, myTurn, freeToAct } = props;
  const [run, err] = useRun();
  const hand = state.players[me].hand;
  return (
    <div class="box" data-testid="build-sheet">
      <div class="build-grid">
        {props.items.map((r) => {
          const types = r.commands ?? (r.command ? [r.command.type] : []);
          const ok = legal.some((c) => types.includes(c.type));
          const why = !myTurn ? 'Wait for your turn' : !state.hasRolled ? 'Roll first' : !freeToAct ? 'Finish the open step' : r.cost && !canAfford(hand, r.cost) ? 'Not enough cards' : !ok ? (r.key === 'devCard' ? 'Deck is empty' : r.command ? 'Not now' : 'No place to build') : '';
          const isOn = props.mode === r.key;
          return (
            <button key={r.key} class={`build ${isOn ? 'on' : ''}`} data-testid={`build-${r.key}`} disabled={!ok}
              onClick={() => (r.command ? (CONFIRM.has(r.command.type) ? props.onPreview(r.command) : run(() => props.send(r.command!))) : props.setMode(isOn ? null : r.key))}>
              {r.key === 'devCard' ? <img class="back-img" src={art('card-back')} alt="" width={22} height={33} /> : <Icon name={r.icon} size={26} />}
              <span class="bl">{r.label}</span>
              {r.cost && <Cost hand={r.cost} />}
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

function Log({ room, tiles, me }: { room: RoomView; tiles: Map<number, string>; me: number | null }) {
  const lines = [...room.log].reverse().slice(0, 120);
  const state = room.state!;
  const who = (s: number) => state.players[s]?.name ?? 'Someone';
  return (
    <ol class="log" data-testid="log">
      {lines.map((l) => {
        // The thief and the victim are told which card it was (the server hides it from everyone else).
        const e = l.ev;
        const text = e?.type === 'stolen' && (e.card as string) !== HIDDEN_CARD ? `${who(e.seat)} stole 1 ${LABEL[e.card] ?? e.card} from ${who(e.victim)}` : prettyLog(l.text, tiles.get(l.seq));
        const hl = l.reverted ? '' : /stole a card from|^.* stole 1 /.test(text) ? (e?.type === 'stolen' && (e.victim === me || e.seat === me) ? 'hl hot' : 'hl') : / moved the robber/.test(text) ? 'hl' : / ended their turn/.test(text) ? 'turn' : '';
        return (
          <li key={l.seq} data-testid="log-line" class={`${l.reverted ? 'reverted' : l.actor.startsWith('admin') ? 'admin' : ''} ${hl}`.trim()}>
            {l.bot && <Icon name="robot" size={14} />} {text}
          </li>
        );
      })}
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
      <AdvancedRules rules={state.rules} players={state.players.length} started
        set={(kind, key, value, std) => run(() => api.command(code, { type: "admin.setRules", rules: kind === "field" ? { [key]: value ?? std } : { options: { [key]: (value ?? std) as number } } } as AdminCommand))}
        reset={() => run(() => api.command(code, { type: "admin.setRules", rules: resetPatch(state.rules, state.players.length) }))} />
      <a class="button" href={api.exportUrl(code)} download><Icon name="download" /> Save the game</a>
      <Err text={err} />
      <p class="muted small">More admin tools arrive later.</p>
    </div>
  );
}

// ---- win screen ---------------------------------------------------------------

/** How the dice fell: bars for each total this game, and the bell curve of what to expect (ways out of 36). */
function RollChart({ counts }: { counts?: Record<number, number> }) {
  const totals = Array.from({ length: 11 }, (_, i) => i + 2);
  const rolls = totals.reduce((a, n) => a + (counts?.[n] ?? 0), 0);
  if (!rolls) return null;
  const expected = (n: number) => (rolls * (6 - Math.abs(7 - n))) / 36;
  const top = Math.max(1, ...totals.map((n) => Math.max(counts?.[n] ?? 0, expected(n))));
  const W = 300, H = 130, L = 8, B = 22, T = 8, bw = (W - 2 * L) / 11;
  const x = (n: number) => L + (n - 2) * bw + bw / 2;
  const y = (v: number) => T + (H - B - T) * (1 - v / top);
  return (
    <figure class="roll-chart" data-testid="roll-chart">
      <figcaption><b>How the dice fell</b> <span class="muted small">{rolls} rolls. The line is what to expect.</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Rolls of each total from 2 to 12: ${totals.map((n) => `${n}: ${counts?.[n] ?? 0}`).join(', ')}`}>
        {totals.map((n) => {
          const v = counts?.[n] ?? 0;
          return (
            <g key={n}>
              <rect x={x(n) - bw * 0.36} y={y(v)} width={bw * 0.72} height={H - B - y(v)} rx={2} class={n === 7 ? 'bar seven' : 'bar'} />
              {v > 0 && <text x={x(n)} y={y(v) - 2} class="bar-n">{v}</text>}
              <text x={x(n)} y={H - 7} class="axis-n">{n}</text>
            </g>
          );
        })}
        <polyline points={totals.map((n) => `${x(n)},${y(expected(n))}`).join(' ')} class="curve" />
      </svg>
    </figure>
  );
}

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
        <RollChart counts={state.rollCounts} />
        <a class="button primary" href="https://collinsgames.com" data-testid="win-back"><Icon name="arrow-left" /> Back to all games</a>
        <button onClick={onSeeBoard} data-testid="win-see-board"><Icon name="path" /> Look at the board</button>
      </div>
    </div>
  );
}
