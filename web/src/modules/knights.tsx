// UI for Keeps & Raiders (knights). Owner: workstream B. API: web/src/modules/api.ts.
// Art stand-ins (emoji, plain shapes) are listed in docs/ART_NEEDED.md.

import { useState } from 'preact/hooks';
import { RESOURCES, type Command, type GameState, type ModPending } from '../../../engine/index.ts';
import { CARDS } from '../../../engine/modules/knights/progress.ts';
import { TRACKS, TRACK_COMMODITY, TRACK_NAME, ks, type KState, type Track } from '../../../engine/modules/knights/state.ts';
import { Icon } from '../icons.tsx';
import { Err, ICON, LABEL, useRun } from '../util.tsx';
import type { BoardLayerProps, BuildItem, ViewProps, WebModule } from './api.ts';

const TRACK_COLOR: Record<Track, string> = { trade: '#d9a400', politics: '#2f6fd0', science: '#2f9a4a' };
const LEVEL_MARK = ['', 'I', 'II', 'III'];
const FACE_TEXT: Record<string, string> = { raider: '⛵ Raiders', trade: '🟡 Trade gate', politics: '🔵 Politics gate', science: '🟢 Science gate' };
const COMMODITY_LIST = ['paper', 'cloth', 'coin'];
const k = (s: GameState) => ks(s) as KState | undefined;

/** Which extra choice a progress card needs when played from the hand. */
const CARD_PARAM: Record<string, 'resource' | 'commodity' | 'resources' | 'commodities' | 'target' | 'dice' | undefined> = {
  resourceSweep: 'resource', goodsSweep: 'commodity', harvestOrder: 'resources', commodityOrder: 'commodities',
  silverTongue: 'target', turncoat: 'target', quietSpy: 'target', alchemy: 'dice',
};

const PROMPT_TEXT: Record<string, (who: string, mine: boolean, p: ModPending) => string> = {
  'knights.metroPlace': (w, m, p) => (m ? `Tap one of your cities for the ${TRACK_NAME[p.track as Track]} metropolis` : `${w} is placing a metropolis`),
  'knights.loseCity': (w, m) => (m ? 'The raiders won: tap the city you will lose' : `${w} is choosing a city to lose`),
  'knights.defenderPick': (w, m) => (m ? 'You helped defend the realm! Pick a progress deck' : `${w} is picking a progress card`),
  'knights.aqueductPick': (w, m) => (m ? 'Your aqueduct: take 1 resource' : `${w} is using the aqueduct`),
  'knights.progressDiscard': (w, m) => (m ? 'Too many progress cards: put one back' : `${w} is putting back a progress card`),
  'knights.freeKnight': (w, m, p) => (m ? `Tap a glowing corner for a free knight (${p.left} left)` : `${w} is placing free knights`),
  'knights.freePromote': (w, m, p) => (m ? `Tap a knight to promote it for free (${p.left} left)` : `${w} is promoting knights`),
  'knights.merchant': (w, m) => (m ? 'Tap a tile next to your home for the merchant' : `${w} is placing the merchant`),
  'knights.inspector': (w, m) => (m ? 'Tap a road with an open end to remove it' : `${w} is removing a road`),
  'knights.inventor': (w, m) => (m ? 'Tap two tiles to swap their numbers' : `${w} is swapping numbers`),
  'knights.engineer': (w, m) => (m ? 'Tap one of your cities for a free wall' : `${w} is building a wall`),
  'knights.removeKnight': (w, m) => (m ? 'Turncoat! Tap one of your knights to remove' : `${w} is removing a knight`),
};

function cmdLabel(c: Command, state: GameState, nameOf: (s: number) => string): string {
  const x = c as Record<string, any>;
  if (c.type === 'knights.finish') return 'Done';
  if (c.type === 'knights.defenderPick') return x.track ? `${TRACK_NAME[x.track as Track]} deck` : 'No cards left: skip';
  if (c.type === 'knights.aqueductPick') return x.resource ? `${ICON[x.resource]} ${LABEL[x.resource]}` : 'No thanks';
  if (c.type === 'knights.progressDiscard') return `Put back ${CARDS[x.card]?.name ?? x.card}`;
  void state;
  void nameOf;
  return c.type.replace('knights.', '');
}

// ---- board pieces ---------------------------------------------------------------

function Pieces({ state, px, center, size }: BoardLayerProps) {
  const st = k(state);
  if (!st) return null;
  const color = (seat: number) => state.players[seat]?.color ?? '#000';
  const r = size * 0.2;
  return (
    <g class="knights-layer" pointer-events="none">
      {Object.entries(st.walls).map(([v, o]) => {
        const [x, y] = px(v);
        return <circle key={`w${v}`} cx={x} cy={y} r={size * 0.36} fill="none" stroke="#5b5b5b" stroke-width={size * 0.08} stroke-dasharray={`${size * 0.1} ${size * 0.04}`} data-owner={o} />;
      })}
      {TRACKS.map((t) => {
        const v = st.metro[t]?.vertex;
        if (!v) return null;
        const [x, y] = px(v);
        const i = TRACKS.indexOf(t);
        return (
          <g key={`m${t}`} transform={`translate(${x + (i - 1) * size * 0.22},${y - size * 0.42})`}>
            <rect x={-size * 0.1} y={-size * 0.16} width={size * 0.2} height={size * 0.32} fill={TRACK_COLOR[t]} stroke="#222" stroke-width="1.5" />
            <title>{TRACK_NAME[t]} metropolis</title>
          </g>
        );
      })}
      {Object.entries(st.knights).map(([v, kn]) => {
        const [x, y] = px(v);
        return (
          <g key={`k${v}`} opacity={kn.active ? 1 : 0.6} data-testid={`knight-${v}`}>
            <path d={`M${x - r},${y - r} h${2 * r} v${r} q0,${r} ${-r},${1.4 * r} q${-r},${-0.4 * r} ${-r},${-1.4 * r} z`} fill={color(kn.owner)} stroke={kn.active ? '#ffd23f' : '#222'} stroke-width={kn.active ? 3 : 1.5} stroke-dasharray={kn.active ? undefined : '3 2'} />
            <text x={x} y={y + r * 0.35} text-anchor="middle" font-size={r * 1.1} font-weight="bold" fill="#111" stroke="#fff" stroke-width="0.6">{LEVEL_MARK[kn.level]}</text>
            <title>{`${state.players[kn.owner]?.name}: ${['', 'basic', 'strong', 'mighty'][kn.level]} knight, ${kn.active ? 'awake' : 'resting'}`}</title>
          </g>
        );
      })}
      {st.merchant && (() => {
        const [x, y] = center(st.merchant.hex);
        return (
          <g>
            <circle cx={x - size * 0.42} cy={y + size * 0.28} r={size * 0.17} fill={color(st.merchant.seat)} stroke="#222" />
            <text x={x - size * 0.42} y={y + size * 0.34} text-anchor="middle" font-size={size * 0.2}>🧺</text>
            <title>Merchant</title>
          </g>
        );
      })()}
    </g>
  );
}

// ---- panel ---------------------------------------------------------------------

function RaiderTrack({ state }: { state: GameState }) {
  const st = k(state)!;
  const cities = Object.values(state.buildings).filter((b) => b.kind === 'city').length;
  const defense = Object.values(st.knights).filter((x) => x.active).reduce((a, x) => a + x.level, 0);
  return (
    <div class="knights-raid" data-testid="knights-raiders">
      <div class="knights-steps">
        {Array.from({ length: 7 }, (_, i) => <span key={i} class={`knights-step ${i < st.raider ? 'on' : ''}`}>{i === 6 ? '🏰' : i < st.raider ? '⛵' : ''}</span>)}
      </div>
      <p class="small">Raiders: {st.raider} of 7. Attack strength {cities} (cities), defense {defense} (awake knights). {st.robberActive ? 'The robber is awake.' : 'The robber sleeps until the first attack.'}</p>
    </div>
  );
}

function Tracks({ state, me }: { state: GameState; me: number }) {
  const st = k(state)!;
  return (
    <table class="knights-tracks">
      <thead><tr><th></th>{TRACKS.map((t) => <th key={t} style={{ color: TRACK_COLOR[t] }}>{TRACK_NAME[t]}</th>)}</tr></thead>
      <tbody>
        {state.players.map((p) => (
          <tr key={p.seat} class={p.seat === me ? 'me' : ''}>
            <td><span class="swatch" style={{ background: p.color }} /> {p.name}</td>
            {TRACKS.map((t) => <td key={t}>{st.levels[p.seat][t]}{st.metro[t]?.seat === p.seat ? ' 🏛️' : ''}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PlayCard({ view, card }: { view: ViewProps; card: string }) {
  const { state, me, legal, send, nameOf } = view;
  const [run, err] = useRun();
  const [picks, setPicks] = useState<string[]>([]);
  const [dice, setDice] = useState<[number, number]>([3, 4]);
  const def = CARDS[card];
  const param = CARD_PARAM[card];
  const playable = legal.some((c) => c.type === 'knights.playProgress' && (c as any).card === card);
  const play = (extra: Record<string, unknown>) => run(() => send({ type: 'knights.playProgress', card, ...extra } as Command));
  const opponents = state.players.filter((p) => p.seat !== me);
  let controls;
  if (!playable) controls = <small class="muted">{def.beforeRoll ? 'Play before you roll' : 'Not playable now'}</small>;
  else if (param === 'resource' || param === 'commodity') {
    const list = param === 'resource' ? RESOURCES : COMMODITY_LIST;
    controls = <div class="chips">{list.map((r) => <button key={r} class="chip" onClick={() => play({ resource: r })}>{ICON[r]} {LABEL[r]}</button>)}</div>;
  } else if (param === 'resources' || param === 'commodities') {
    const list = param === 'resources' ? RESOURCES : COMMODITY_LIST;
    controls = (
      <div class="chips">
        {list.map((r) => <button key={r} class="chip" onClick={() => setPicks(picks.length >= 2 ? [r] : [...picks, r])}>{ICON[r]} {LABEL[r]}</button>)}
        <span class="small">{picks.map((r) => ICON[r]).join(' ') || 'pick 2'}</span>
        <button class="chip" disabled={picks.length !== 2} onClick={() => play({ resources: picks })}><Icon name="check" size={16} /> Take</button>
      </div>
    );
  } else if (param === 'target') {
    controls = <div class="chips">{opponents.map((p) => <button key={p.seat} class="chip" onClick={() => play({ target: p.seat })}><span class="swatch" style={{ background: p.color }} /> {nameOf(p.seat)}</button>)}</div>;
  } else if (param === 'dice') {
    const pick = (i: 0 | 1) => (
      <select value={dice[i]} onChange={(e) => { const d: [number, number] = [...dice]; d[i] = +(e.target as HTMLSelectElement).value; setDice(d); }}>
        {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    );
    controls = <div class="chips">{pick(0)} {pick(1)} <button class="chip" onClick={() => play({ dice })}><Icon name="dice-five" size={16} /> Use</button></div>;
  } else controls = <button class="chip" onClick={() => play({})}><Icon name="play" size={16} /> Play</button>;
  return (
    <li class="knights-card" data-testid={`progress-${card}`}>
      <span class="knights-dot" style={{ background: TRACK_COLOR[def.track] }} title={`${TRACK_NAME[def.track]} card`} /> <b>{def.name}</b> <span class="small">{def.text}</span>
      {controls}
      <Err text={err} />
    </li>
  );
}

function Panel(view: ViewProps) {
  const { state, me } = view;
  const st = k(state);
  if (!st) return null;
  const hand = st.hands[me];
  return (
    <div class="box knights-panel" data-testid="knights-panel">
      <style>{CSS}</style>
      <h3><Icon name="sword" /> Raiders</h3>
      <RaiderTrack state={state} />
      <h3><Icon name="buildings" /> City improvements</h3>
      <Tracks state={state} me={me} />
      <p class="small">Level 3 opens a power: Trade = trading house (trade goods 2:1), Politics = fortress (mighty knights), Science = aqueduct (a card when a roll gives you nothing). First to level 4 gets that metropolis (+2 points).</p>
      <h3><Icon name="cards" /> Progress cards ({hand.length} of 4)</h3>
      {hand.length ? <ul class="knights-cards">{[...new Set(hand)].map((c) => <PlayCard key={c} view={view} card={c} />)}</ul> : <p class="small muted">None yet. Gate faces on the event die hand them out.</p>}
      {st.vpCards[me].length > 0 && <p class="small">Point cards: {st.vpCards[me].map((c) => CARDS[c].name).join(', ')}</p>}
    </div>
  );
}

function HandExtra({ state, me }: ViewProps) {
  const st = k(state);
  if (!st) return null;
  const face = state.dice?.extra?.event as string | undefined;
  return (
    <p class="small hand-meta" data-testid="knights-hand">
      <span><Icon name="cards" size={14} /> Progress {st.hands[me].length}/4</span>
      <span>⛵ Raiders {st.raider}/7</span>
      {state.dice && <span>Red die <b style={{ color: '#c62828' }}>{state.dice.white[1]}</b>{face ? `, ${FACE_TEXT[face]}` : ''}</span>}
    </p>
  );
}

function Prompt(view: ViewProps & { pending: ModPending }) {
  const { state, legal, send, nameOf, pending } = view;
  const [run, err] = useRun();
  const spots = legal.filter((c) => ['vertex', 'edge', 'hex'].some((f) => typeof (c as any)[f] === 'string'));
  const buttons = legal.filter((c) => !spots.includes(c));
  return (
    <div class="box" data-testid="prompt-module">
      <p><Icon name="hourglass" /> {PROMPT_TEXT[pending.kind]?.(nameOf(pending.seat), true, pending) ?? 'Your move'}</p>
      {spots.length > 0 && <p class="small">Tap a glowing spot on the board.</p>}
      <div class="chips">
        {buttons.map((c, i) => <button key={i} class="chip" data-testid={`prompt-cmd-${i}`} onClick={() => run(() => send(c))}>{cmdLabel(c, state, nameOf)}</button>)}
      </div>
      <Err text={err} />
    </div>
  );
}

function Badges({ state, seat }: { state: GameState; seat: number }) {
  const st = k(state);
  if (!st) return null;
  const metros = TRACKS.filter((t) => st.metro[t]?.seat === seat);
  const strength = Object.values(st.knights).filter((x) => x.owner === seat && x.active).reduce((a, x) => a + x.level, 0);
  return (
    <>
      <span class="badge" title="Improvement levels: trade / politics / science">{TRACKS.map((t) => st.levels[seat][t]).join('/')}</span>
      {strength > 0 && <span class="badge" title="Awake knight strength"><Icon name="sword" size={14} /> {strength}</span>}
      {metros.map((t) => <span key={t} class="badge" style={{ borderColor: TRACK_COLOR[t] }}>🏛️ {TRACK_NAME[t]}</span>)}
      {st.defender[seat] > 0 && <span class="badge" title="Defender of the Realm">🛡️ {st.defender[seat]}</span>}
      {st.merchant?.seat === seat && <span class="badge">🧺 Merchant</span>}
      {st.hands[seat].length > 0 && <span class="badge" title="Progress cards"><Icon name="cards" size={14} /> {st.hands[seat].length}</span>}
    </>
  );
}

function buildItems(state: GameState, me: number): BuildItem[] {
  const st = k(state);
  if (!st) return [];
  const items: BuildItem[] = [
    { key: 'knights.wall', label: 'City wall', icon: 'buildings', cost: { brick: 2 }, commands: ['knights.buildWall'] },
    { key: 'knights.knight', label: 'Knight', icon: 'sword', cost: { wool: 1, ore: 1 }, commands: ['knights.buildKnight'] },
    { key: 'knights.promote', label: 'Promote knight', icon: 'sword', cost: { wool: 1, ore: 1 }, commands: ['knights.promote'] },
    { key: 'knights.activate', label: 'Wake knight', icon: 'sword', cost: { grain: 1 }, commands: ['knights.activate'] },
    { key: 'knights.act', label: 'Move knight', icon: 'sword', commands: ['knights.moveKnight', 'knights.displace'] },
    { key: 'knights.chase', label: 'Chase robber', icon: 'mask-sad', commands: ['knights.chaseRobber'] },
  ];
  if (st.turnFx.apothecary) items.push({ key: 'knights.cheapCity', label: 'City (Apothecary)', icon: 'buildings', cost: { ore: 2, grain: 1 }, commands: ['knights.cheapCity'] });
  for (const t of TRACKS) {
    const lvl = st.levels[me][t];
    if (lvl >= 5) continue;
    const n = Math.max(0, lvl + 1 - (st.turnFx.crane ? 1 : 0));
    items.push({ key: `knights.improve.${t}`, label: `${TRACK_NAME[t]} to ${lvl + 1}`, icon: 'storefront', cost: { [TRACK_COMMODITY[t]]: n }, command: { type: 'knights.improve', track: t } as Command });
  }
  return items;
}

const CSS = `
.knights-steps{display:flex;gap:4px;margin:4px 0}
.knights-step{width:28px;height:28px;border-radius:6px;background:#dfe7ef;display:flex;align-items:center;justify-content:center;font-size:16px}
.knights-step.on{background:#f4c7c3}
.knights-tracks{width:100%;border-collapse:collapse;font-size:14px}
.knights-tracks th,.knights-tracks td{padding:3px 4px;text-align:center}
.knights-tracks td:first-child{text-align:left}
.knights-tracks tr.me{font-weight:bold}
.knights-cards{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:6px}
.knights-card{padding:4px 8px;background:rgba(0,0,0,.03);border-radius:4px}
.knights-dot{display:inline-block;width:10px;height:10px;border-radius:50%;vertical-align:middle}
.knights-card .chips{margin-top:4px}
`;

export const knights: WebModule = {
  id: 'knights',
  cards: {
    paper: { icon: '📜', label: 'Paper', color: '#8a6d3b' },
    cloth: { icon: '🧵', label: 'Cloth', color: '#a0457a' },
    coin: { icon: '🪙', label: 'Coin', color: '#7b6a1e' },
  },
  hideBase: ['devCard', 'devCards'],
  boardOver: Pieces,
  buildItems,
  handExtra: HandExtra,
  panel: Panel,
  prompt: Prompt,
  promptText: (p, mine, who) => PROMPT_TEXT[p.kind]?.(who, mine, p) ?? (mine ? 'Your move' : `Waiting for ${who}`),
  playerBadges: Badges,
};
