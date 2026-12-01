// UI for Gold River (river). Owner: workstream D. API: web/src/modules/api.ts.
// River sides under the roads, a Bridge build item, a coin row with the shop under the hand,
// and a coin badge per player.

import { RESOURCES, coins, opt } from '../../../engine/index.ts';
import { bridgeCost, buyCost, coinRatio, isPoorest, richest, riverEdges } from '../../../engine/modules/river/index.ts';
import { Icon } from '../icons.tsx';
import { Err, ICON, LABEL, useRun } from '../util.tsx';
import type { BoardLayerProps, ViewProps, WebModule } from './api.ts';

const GOLD = '#f2c94c';

function RiverLayer({ state, px }: BoardLayerProps) {
  return (
    <g class="river-layer" data-testid="river">
      {riverEdges(state).map((e) => {
        const [a, b] = e.split('|').map(px);
        return (
          <g key={e}>
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#1d5f8a" stroke-width={11} stroke-linecap="round" opacity={0.85} />
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#6fc3ee" stroke-width={5} stroke-linecap="round" />
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={GOLD} stroke-width={1.5} stroke-dasharray="1 7" stroke-linecap="round" />
          </g>
        );
      })}
    </g>
  );
}

function Shop({ state, me, legal, send }: ViewProps) {
  const [run, err] = useRun();
  const purse = coins(state, me);
  const left = 2 - ((state.ext.river?.bought as number | undefined) ?? 0);
  return (
    <div class="river-shop" data-testid="river-shop">
      <style>{`
        .river-shop { margin-top: 6px; display: flex; flex-direction: column; gap: 6px; }
        .river-shop .river-coins { display: flex; align-items: center; gap: 6px; font-weight: 700; }
        .river-shop .river-buy { display: flex; flex-wrap: wrap; gap: 6px; }
      `}</style>
      <div class="river-coins" data-testid="river-coins">
        <Icon name="hand-coins" size={18} /> {purse} gold {purse === 1 ? 'coin' : 'coins'}
        <small class="small"> ({buyCost(state)} coins buy 1 card, {Math.max(0, left)} buy{left === 1 ? '' : 's'} left this turn)</small>
      </div>
      {purse >= 2 && (
        <div class="river-buy">
          {RESOURCES.map((r) => {
            const can = legal.some((c) => c.type === 'river.buy' && c.resource === r);
            return (
              <button key={r} class="chip" disabled={!can} data-testid={`river-buy-${r}`} onClick={() => run(() => send({ type: 'river.buy', resource: r }))}>
                {ICON[r]} Buy {LABEL[r]}
              </button>
            );
          })}
        </div>
      )}
      {opt<boolean>(state, 'river', 'coinTrading') && (
        <div class="river-buy">
          {RESOURCES.map((r) => {
            const can = legal.some((c) => c.type === 'river.buyCoin' && c.give === r);
            return (
              <button key={r} class="chip" disabled={!can} data-testid={`river-coin-${r}`} onClick={() => run(() => send({ type: 'river.buyCoin', give: r }))}>
                {ICON[r]} {coinRatio(state, me)} {LABEL[r]} for 1 coin
              </button>
            );
          })}
        </div>
      )}
      <Err text={err} />
    </div>
  );
}

export const river: WebModule = {
  id: 'river',
  boardUnder: RiverLayer,
  buildItems: (state) => [{ key: "river.bridge", label: "Bridge", icon: "road-horizon", cost: bridgeCost(state), commands: ['river.buildBridge'] }],
  handExtra: Shop,
  playerBadges({ state, seat }) {
    const n = coins(state, seat);
    return (
      <>
        <span class="badge" data-testid={`coins-${seat}`} title="Gold coins"><Icon name="hand-coins" size={14} /> {n}</span>
        {richest(state) === seat && <span class="badge" data-testid={`richest-${seat}`} title={`Most coins: +${opt(state, "river", "richestVp")} points`}>Richest +{opt<number>(state, "river", "richestVp")}</span>}
        {isPoorest(state, seat) && <span class="badge" data-testid={`poorest-${seat}`} title="Fewest coins: loses points">Poorest</span>}
      </>
    );
  },
};
