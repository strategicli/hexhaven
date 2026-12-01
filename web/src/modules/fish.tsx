// UI for Fisherfolk (fish). API: web/src/modules/api.ts. Rules: docs/EXPANSIONS.md "Fisherfolk".

import { victoryTarget, type GameState, type ModCommand } from '../../../engine/index.ts';
import { fishCost, type FishOption, type FishState } from '../../../engine/modules/fish/index.ts';
import { Err, ICON, LABEL, useRun } from '../util.tsx';
import type { BoardLayerProps, ViewProps, WebModule } from './api.ts';

const fx = (state: GameState): FishState => state.ext.fish;
const info = (state: GameState) => state.board.ext?.fish as { grounds: string[]; lake: string | null; lakeNumbers: number[] } | undefined;

/** Fish marks over the fishing grounds, and the lake's four numbers. Art stand-ins: see docs/ART_NEEDED.md. */
function Grounds({ state, center, size }: BoardLayerProps) {
  const f = info(state);
  if (!f) return null;
  const mark = { fontSize: size * 0.4, textAnchor: 'middle', pointerEvents: 'none' } as const;
  return (
    <g data-testid="fish-grounds">
      {f.grounds.map((id) => {
        const [x, y] = center(id);
        return <text key={id} x={x} y={y - size * 0.55} style={mark}>🐟</text>;
      })}
      {f.lake && (() => {
        const [x, y] = center(f.lake);
        return (
          <g>
            <text x={x} y={y - size * 0.45} style={mark}>🐟</text>
            <text x={x} y={y + size * 0.62} style={{ ...mark, fontSize: size * 0.26, fill: '#fff', fontWeight: 700, stroke: '#0b3a55', strokeWidth: 3, paintOrder: 'stroke' }}>
              {f.lakeNumbers.join(' · ')}
            </text>
          </g>
        );
      })()}
    </g>
  );
}

function HandExtra({ state, me }: ViewProps) {
  const x = fx(state);
  return (
    <p class="small" data-testid="fish-hand">
      🐟 <b>{x.fish[me]}</b> fish
      {x.boot === me && <> · 🥾 You hold the old boot: you need {victoryTarget(state, me)} points to win</>}
    </p>
  );
}

const OPTIONS: { key: FishOption; label: string }[] = [
  { key: 'robber', label: 'Send the robber away' },
  { key: 'steal', label: 'Steal a card from a player' },
  { key: 'bank', label: 'Take a resource from the bank' },
  { key: 'road', label: 'Build a road for free' },
  { key: 'devcard', label: 'Take a development card' },
];

function Panel({ state, me, legal, send, nameOf }: ViewProps) {
  const [run, err] = useRun();
  const x = fx(state);
  const mod = (c: unknown) => c as ModCommand;
  const spends = (o: FishOption) => legal.filter((c) => c.type === 'fish.spend' && mod(c).option === o);
  const label = (o: FishOption, c: ModCommand) => (o === 'steal' ? nameOf(c.target as number) : o === 'bank' ? `${ICON[c.resource as string]} ${LABEL[c.resource as string]}` : 'Do it');
  const passes = legal.filter((c) => c.type === 'fish.passBoot');
  return (
    <div class="box" data-testid="fish-panel">
      <p><b>🐟 Fish: {x.fish[me]}</b> <span class="small">{x.tokens?.[me]?.length ? `(${x.tokens[me].length} of 7 tokens) ` : ""}Spend on your turn after rolling.</span></p>
      {OPTIONS.map(({ key, label: name }) => {
        const cmds = spends(key);
        return (
          <div key={key} data-testid={`fish-opt-${key}`}>
            <p class="small">{name} ({fishCost(state, key)} fish)</p>
            {cmds.length ? (
              <div class="chips">
                {cmds.map((c, i) => <button key={i} class="chip" onClick={() => run(() => send(c))}>{label(key, mod(c))}</button>)}
              </div>
            ) : (
              <p class="small">{x.fish[me] < fishCost(state, key) ? `Needs ${fishCost(state, key)} fish.` : 'Not possible right now.'}</p>
            )}
          </div>
        );
      })}
      {x.boot === me && (
        <div data-testid="fish-boot">
          <p class="small">🥾 Give the old boot (once a turn, to a player with as many points as you or more)</p>
          {passes.length ? (
            <div class="chips">{passes.map((c, i) => <button key={i} class="chip" onClick={() => run(() => send(c))}>{nameOf(mod(c).target as number)}</button>)}</div>
          ) : (
            <p class="small">Nobody can take it right now.</p>
          )}
        </div>
      )}
      <Err text={err} />
    </div>
  );
}

function Badges({ state, seat }: { state: GameState; seat: number }) {
  const x = fx(state);
  return (
    <>
      <span class="badge" title="Fish" data-testid={`fish-${seat}`}>🐟 {x.fish[seat]}</span>
      {x.boot === seat && <span class="badge" title="Needs one more point to win" data-testid="fish-boot-badge">🥾 Old boot</span>}
    </>
  );
}

export const fish: WebModule = {
  id: 'fish',
  // Plain stand-ins; the sea module's own sea fill wins when Open Seas is on (it is earlier in the registry).
  terrains: { sea: { fill: '#17517a', word: 'open water' }, lake: { fill: '#5fb3d9', word: 'lake' } },
  boardUnder: Grounds,
  handExtra: HandExtra,
  panel: Panel,
  playerBadges: Badges,
};
