// UI for Open Seas (sea). Owner: workstream A. API: web/src/modules/api.ts.
// Sea, gold and fog tiles; ships, the pirate and island flags on the board; the Ship and
// Move ship build items; the gold picker; the "road or ship" switch for the second setup piece.

import { useState } from 'preact/hooks';
import { RESOURCES, type GameState, type ModPending, type Resource } from '../../../engine/index.ts';
import { islandsOf, seaOf } from '../../../engine/modules/sea/geometry.ts';
import { shipCost, shipLimit, setupShipSpots, shipCount } from '../../../engine/modules/sea/ships.ts';
import { Icon } from '../icons.tsx';
import { Err, LABEL, RES_COLOR, ResIcon, useRun } from '../util.tsx';
import type { BoardLayerProps, ViewProps, WebModule } from './api.ts';

const SeaDefs = () => (
  <>
    {/* Open sea: a little deeper than the water around the board, so tiles read as tiles. */}
    <pattern id="sea-tile" patternUnits="userSpaceOnUse" width="30" height="30">
      <rect width="30" height="30" fill="#14486b" />
      <path d="M0 10 Q7.5 5, 15 10 T30 10" stroke="#2a78a6" stroke-width="1.4" fill="none" opacity="0.7" />
      <path d="M0 24 Q7.5 19, 15 24 T30 24" stroke="#2a78a6" stroke-width="1.1" fill="none" opacity="0.45" />
    </pattern>
    {/* Gold: dark rock with bright veins and nuggets (distinct from mountains and fields). */}
    <pattern id="sea-gold" patternUnits="userSpaceOnUse" width="34" height="30">
      <rect width="34" height="30" fill="#8a5a1a" />
      <polygon points="0,30 10,12 20,30" fill="#6e4512" />
      <polygon points="14,30 26,10 34,30" fill="#7a4e16" />
      <path d="M4,26 L12,18 L9,14 L17,8" stroke="#ffd23f" stroke-width="2" fill="none" />
      <path d="M22,26 L27,19 L31,21" stroke="#ffe27a" stroke-width="1.6" fill="none" />
      <circle cx="17" cy="20" r="2.6" fill="#ffd23f" />
      <circle cx="8" cy="8" r="1.8" fill="#ffe27a" />
      <circle cx="28" cy="9" r="1.6" fill="#ffd23f" />
    </pattern>
    {/* Fog: face-down tile, grey mist over water. */}
    <pattern id="sea-fog" patternUnits="userSpaceOnUse" width="36" height="28">
      <rect width="36" height="28" fill="#8f9eac" />
      <ellipse cx="9" cy="8" rx="11" ry="4.5" fill="#d3dde5" opacity="0.8" />
      <ellipse cx="27" cy="16" rx="12" ry="4.5" fill="#e4ebf0" opacity="0.85" />
      <ellipse cx="12" cy="23" rx="10" ry="3.5" fill="#c3cfd9" opacity="0.8" />
      <text x="18" y="17" text-anchor="middle" font-size="12" fill="#5c6b78" font-weight="700">?</text>
    </pattern>
  </>
);

const flat = (a: number) => (Math.abs(a) > 60 ? 0 : a);

/** A little sailing boat in the owner's color, standing on side `e`. */
function Boat({ x, y, angle, color, scale, dark }: { x: number; y: number; angle: number; color: string; scale: number; dark?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${angle}) scale(${scale})`} data-testid={dark ? 'pirate' : 'ship'} style="pointer-events:none">
      <path d="M-13,0 Q-9,8 0,8 Q9,8 13,0 Z" fill={color} stroke="#111" stroke-width="1.6" />
      <path d="M0,-13 L0,0" stroke="#111" stroke-width="1.6" />
      <path d="M1.5,-12 L11,-2 L1.5,-2 Z" fill={dark ? '#222' : '#fff'} stroke="#111" stroke-width="1" />
      {dark && <path d="M0,-13 L-6,-11 L0,-9 Z" fill="#c0392b" stroke="#111" stroke-width="0.8" />}
    </g>
  );
}

function SeaOver({ state, px, center, size }: BoardLayerProps) {
  const sea = seaOf(state);
  if (!sea) return null;
  const k = size / 50;
  const color = (seat: number) => state.players[seat]?.color ?? '#000';
  // One flag per claimed island, on its first tile.
  const { list } = islandsOf(state.board.hexes);
  const flags = list
    .map((isl) => ({ isl, seat: isl.map((id) => sea.claimed[id]).find((s) => s !== undefined) }))
    .filter((f): f is { isl: string[]; seat: number } => f.seat !== undefined);
  return (
    <g data-testid="sea-layer">
      {Object.entries(sea.ships).map(([e, owner]) => {
        const [a, b] = e.split('|').map(px);
        const deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
        const norm = deg > 90 ? deg - 180 : deg <= -90 ? deg + 180 : deg;
        return <Boat key={e} x={(a[0] + b[0]) / 2} y={(a[1] + b[1]) / 2 - 3 * k} angle={flat(norm)} color={color(owner)} scale={1.5 * k} />;
      })}
      {sea.pirate && (() => {
        const [x, y] = center(sea.pirate);
        return <Boat x={x} y={y + 6 * k} angle={0} color="#1d1d1d" scale={2 * k} dark />;
      })()}
      {flags.map(({ isl, seat }) => {
        const [x, y] = center(isl[0]);
        return (
          <g key={isl[0]} transform={`translate(${x - 0.42 * size} ${y - 0.5 * size}) scale(${k})`} data-testid={`island-flag-${isl[0]}`} style="pointer-events:none">
            <path d="M0,14 L0,-12" stroke="#111" stroke-width="2" />
            <path d="M0,-12 L14,-6 L0,0 Z" fill={color(seat)} stroke="#111" stroke-width="1.4" />
          </g>
        );
      })}
    </g>
  );
}

/** SEA-26: choose free resources from the gold. */
function GoldPicker({ state, send, pending }: ViewProps & { pending: ModPending }) {
  const count = pending.count as number;
  const bank = RESOURCES.reduce((a, r) => a + state.bank[r], 0);
  const need = Math.min(count, bank);
  const [picks, setPicks] = useState<Resource[]>([]);
  const [run, err] = useRun();
  const tally = (r: Resource) => picks.filter((x) => x === r).length;
  return (
    <div class="box" data-testid="prompt-gold">
      <h3><Icon name="hand-coins" /> Gold! Pick {need} free resource{need === 1 ? '' : 's'} ({picks.length} of {need})</h3>
      <div class="res-row">
        {RESOURCES.map((r) => (
          <button key={r} class={`res ${tally(r) ? 'on' : ''}`} data-testid={`gold-pick-${r}`} disabled={picks.length >= need || state.bank[r] <= tally(r)} style={{ '--c': RES_COLOR[r] }} onClick={() => setPicks([...picks, r])}>
            <span class="em"><ResIcon r={r} /></span><span>{LABEL[r]}</span><b>{tally(r) || ''}</b>
          </button>
        ))}
      </div>
      <div class="row">
        <button class="primary" data-testid="gold-confirm" disabled={picks.length !== need} onClick={() => run(async () => { await send({ type: 'sea.goldPick', resources: picks }); setPicks([]); })}>
          <Icon name="check" /> Take {need === 0 ? 'nothing (the bank is empty)' : 'these'}
        </button>
        {picks.length > 0 && <button onClick={() => setPicks([])}><Icon name="trash" /> Clear</button>}
      </div>
      <Err text={err} />
    </div>
  );
}

/** Under the hand: the road-or-ship switch in setup round 2, and ships left. */
function SeaHand({ state, me, legal, send }: ViewProps) {
  const [run, err] = useRun();
  const sea = seaOf(state);
  if (!sea) return null;
  const choose = legal.some((c) => c.type === 'sea.chooseShip');
  const used = shipCount(state, me);
  const pick = (ship: boolean) => (
    <button class="chip" disabled={ship && !!state.setup?.vertex && setupShipSpots(state, state.setup.vertex).length === 0} title={ship ? 'A ship needs a side of this settlement that touches the sea' : undefined} data-testid={ship ? 'sea-choose-ship' : 'sea-choose-road'} aria-pressed={sea.shipNext === ship} style={sea.shipNext === ship ? 'font-weight:700;outline:2px solid #ffd23f' : ''} onClick={() => run(() => send({ type: 'sea.chooseShip', ship }))}>
      <Icon name={ship ? 'path' : 'road-horizon'} size={16} /> {ship ? 'Ship' : 'Road'}
    </button>
  );
  return (
    <div class="small" data-testid="sea-hand">
      {choose && (
        <div class="chips" data-testid="sea-choice">
          <span>Second piece:</span> {pick(false)} {pick(true)}
          <span class="muted"> then tap a glowing spot</span>
        </div>
      )}
      {(used > 0 || state.phase === 'main') && <span title="Ships you can still build">Ships left: {shipLimit(state) - used}</span>}
      <Err text={err} />
    </div>
  );
}

function SeaBadges({ state, seat }: { state: GameState; seat: number }) {
  const sea = seaOf(state);
  if (!sea) return null;
  const ships = shipCount(state, seat);
  const bonus = sea.bonus[seat] ?? 0;
  return (
    <>
      {ships > 0 && <span class="badge" title="Ships on the board" data-testid={`ships-${seat}`}><Icon name="path" size={14} /> {ships} {ships === 1 ? "ship" : "ships"}</span>}
      {bonus > 0 && <span class="badge" title="Points for new islands" data-testid={`islands-${seat}`}><Icon name="flag" size={14} /> Islands +{bonus}</span>}
    </>
  );
}

export const sea: WebModule = {
  id: 'sea',
  terrains: {
    sea: { fill: 'url(#sea-tile)', word: 'open sea' },
    gold: { fill: 'url(#sea-gold)', word: 'gold' },
    fog: { fill: 'url(#sea-fog)', word: 'fog' },
  },
  svgDefs: SeaDefs,
  boardOver: SeaOver,
  buildItems: (state) => [
    { key: 'sea.ship', label: 'Ship', icon: 'path', cost: shipCost(state), commands: ['sea.buildShip'] },
    { key: 'sea.move', label: 'Move ship', icon: 'swap', commands: ['sea.moveShip'] },
  ],
  handExtra: SeaHand,
  prompt: GoldPicker,
  promptText: (p, mine, who) => {
    const n = p.count as number;
    return mine ? `Gold! Pick ${n} free resource${n === 1 ? '' : 's'}` : `Waiting for ${who} to pick gold`;
  },
  playerBadges: SeaBadges,
};
