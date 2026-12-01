// UI for Oil Wells (oil). API: web/src/modules/api.ts. Rules: docs/EXPANSIONS.md "Oil Wells".

import { Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { RESOURCES, type GameState, type ModCommand } from '../../../engine/index.ts';
import { destroyedOf, disasterAt, maxReserve, officialOil, oilCap, trackLength, type OilState } from '../../../engine/modules/oil/index.ts';
import { CardName, Err, useRun } from '../util.tsx';
import type { BoardLayerProps, ViewProps, WebModule } from './api.ts';

const ox = (state: GameState): OilState => state.ext.oil;

/** A derrick stand-in on each well tile. Art: see docs/ART_NEEDED.md. */
function Wells({ state, center, size }: BoardLayerProps) {
  const wells = (state.board.ext?.oil?.wells ?? []) as string[];
  return (
    <g data-testid="oil-wells">
      {wells.map((id) => {
        const [x, y] = center(id);
        return <text key={id} x={x} y={y - size * 0.55} style={{ fontSize: size * 0.42, textAnchor: 'middle', pointerEvents: 'none' }}>🛢️</text>;
      })}
    </g>
  );
}

/** Shared pollution meter: six dots, filled as pollution rises. */
const Pollution = ({ state }: { state: GameState }) => {
  const p = ox(state).pollution;
  return (
    <span title={`Pollution ${p} of ${disasterAt(state)}: at ${disasterAt(state)} a disaster strikes`} data-testid="oil-pollution">
      ☣️ Pollution {'●'.repeat(p)}{'○'.repeat(disasterAt(state) - p)}
      {officialOil(state) && <> · 🌊 Disaster track {destroyedOf(state).length} of {trackLength(state)}</>}
    </span>
  );
};

function HandExtra({ state, me }: ViewProps) {
  const r = ox(state).reserve[me];
  return (
    <p class="small" data-testid="oil-hand">
      <Pollution state={state} />
      {r > 0 && <> · 🔒 {r} reserve {r === 1 ? 'point' : 'points'}</>}
    </p>
  );
}

function Panel({ state, me, legal, send }: ViewProps) {
  const [run, err] = useRun();
  const [pick, setPick] = useState<string[]>([]);
  const x = ox(state);
  const mod = (c: unknown) => c as ModCommand;
  const order = (a: string[]) => [...a].sort((p, q) => RESOURCES.indexOf(p as never) - RESOURCES.indexOf(q as never));
  const refine = legal.find((c) => c.type === 'oil.refine' && pick.length === 2 && order(pick).join() === (mod(c).resources as string[]).join());
  const lock = legal.find((c) => c.type === 'oil.lock');
  const metros = legal.filter((c) => c.type === 'oil.metropolis');
  const mine = Object.entries(x.metros ?? {}).filter(([, o]) => o === me).length;
  return (
    <div class="box" data-testid="oil-panel">
      <p><b>🛢️ Oil: {state.players[me].hand.oil}</b> <span class="small"><Pollution state={state} /></span></p>
      <p class="small">{officialOil(state) ? `Refine 1 oil into 2 of the same card (each one adds pollution; you hold at most ${oilCap(state)} oil). Pick the card twice:` : 'Refine 1 oil into any 2 resources (twice a turn; each one adds pollution). Pick two:'}</p>
      <div class="chips">
        {RESOURCES.map((r) => (
          <button key={r} class="chip" disabled={pick.length >= 2} onClick={() => setPick([...pick, r])}><CardName r={r} /></button>
        ))}
      </div>
      <p class="small" data-testid="oil-pick">{pick.length ? pick.map((r, i) => <Fragment key={i}>{i > 0 && ' + '}<CardName r={r} /></Fragment>) : 'Nothing picked yet.'}</p>
      <div class="chips">
        <button class="chip good" data-testid="oil-refine" disabled={!refine} onClick={() => run(async () => { await send(refine!); setPick([]); })}>Refine</button>
        <button class="chip" disabled={!pick.length} onClick={() => setPick([])}>Clear</button>
      </div>
      <p class="small">{officialOil(state) ? `Sequester 1 oil a turn, if you used none: 3 sequestered make a point (${x.reserve[me]} so far). The most sequestered oil holds the Champion point.` : `Lock away 2 oil for 1 permanent point (${x.reserve[me]} of ${maxReserve(state)} used).`}</p>
      <div class="chips">
        <button class="chip good" data-testid="oil-lock" disabled={!lock} onClick={() => run(() => send(lock!))}>{officialOil(state) ? 'Sequester' : 'Lock away'}</button>
      </div>
      {officialOil(state) && (
        <>
          <p class="small">Metropolis: upgrade one of your cities for 1 brick, 1 grain, 1 ore and 2 oil. It is worth 3 points, pays 3 cards, and floods cannot touch it{mine ? ` (you have ${mine})` : ''}.</p>
          <div class="chips">
            {metros.map((c, i) => (
              <button key={i} class="chip good" data-testid="oil-metropolis" onClick={() => run(() => send(c))}>Metropolis{metros.length > 1 ? ` ${i + 1}` : ''}</button>
            ))}
            {!metros.length && <button class="chip" data-testid="oil-metropolis" disabled>Metropolis</button>}
          </div>
        </>
      )}
      <Err text={err} />
    </div>
  );
}

function Badges({ state, seat }: { state: GameState; seat: number }) {
  const r = ox(state).reserve[seat];
  return r > 0 ? <span class="badge" title="Reserve points" data-testid={`oil-reserve-${seat}`}>🔒 {r}</span> : null;
}

export const oil: WebModule = {
  id: 'oil',
  cards: { oil: { icon: '🛢️', label: 'Oil', color: '#2b2b36' } },
  boardUnder: Wells,
  handExtra: HandExtra,
  panel: Panel,
  playerBadges: Badges,
};
