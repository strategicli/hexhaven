// UI for Desert Caravans (caravan). Owner: workstream D. API: web/src/modules/api.ts.
// Oasis ring and camels on the board, numbered trail ends, one prompt picker for the three
// prompts (vote / break a tie / place the camel), and a small camel summary in the Cards tab.

import { useState } from 'preact/hooks';
import { opt, type GameState, type ModPending } from '../../../engine/index.ts';
import { camelLimit, camelVpCap, camelEdges, openTrails, oasisOf, type CaravanState } from '../../../engine/modules/caravan/index.ts';
import { Icon } from '../icons.tsx';
import { Err, ResIcon, useRun } from '../util.tsx';
import type { BoardLayerProps, ViewProps, WebModule } from './api.ts';

const TRAIL_COLOR = ['#e0703a', '#4aa6d8', '#a56bd6'];
const cv = (state: GameState) => state.ext.caravan as CaravanState;

function OasisLayer({ state, center, size }: BoardLayerProps) {
  const id = oasisOf(state.board);
  if (!id) return null;
  const [x, y] = center(id);
  return (
    <g data-testid="oasis" pointer-events="none">
      <circle cx={x} cy={y} r={size * 0.62} fill="none" stroke="#2e8b57" stroke-width={4} stroke-dasharray="3 5" opacity={0.9} />
      <circle cx={x} cy={y - size * 0.38} r={5} fill="#6fc3ee" />
    </g>
  );
}

function CamelLayer({ state, px }: BoardLayerProps) {
  const c = cv(state);
  return (
    <g pointer-events="none" data-testid="camels">
      {c.trails.map((t, i) => (
        <g key={i}>
          {t.edges.map((e) => {
            const [a, b] = e.split('|').map(px);
            return (
              <g key={e}>
                <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={TRAIL_COLOR[i]} stroke-width={5} stroke-dasharray="7 4" stroke-linecap="round" opacity={0.95} />
                <circle cx={(a[0] + b[0]) / 2} cy={(a[1] + b[1]) / 2} r={5} fill={TRAIL_COLOR[i]} stroke="#1b1b1b" stroke-width={1} />
              </g>
            );
          })}
          {t.path.length > 0 && (() => {
            const [x, y] = px(t.path[t.path.length - 1]);
            return (
              <g>
                <circle cx={x} cy={y} r={9} fill="#1b1b1b" stroke={TRAIL_COLOR[i]} stroke-width={2.5} />
                <text x={x} y={y + 0.5} text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="700" fill="#fff">{i + 1}</text>
              </g>
            );
          })()}
        </g>
      ))}
    </g>
  );
}

const Dot = ({ i }: { i: number }) => <span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 6, background: TRAIL_COLOR[i], marginRight: 4 }} />;

function Stepper({ label, value, max, onChange, id }: { label: string; value: number; max: number; onChange: (n: number) => void; id: string }) {
  return (
    <span class="caravan-step">
      <ResIcon r={id} /> {label}
      <button class="chip" aria-label={`Less ${label}`} disabled={value <= 0} onClick={() => onChange(value - 1)}><Icon name="minus" size={14} /></button>
      <b data-testid={`caravan-bid-${id}`}>{value}</b>
      <button class="chip" aria-label={`More ${label}`} disabled={value >= max} onClick={() => onChange(value + 1)}><Icon name="plus" size={14} /></button>
    </span>
  );
}

function Prompt({ state, me, send, pending }: ViewProps & { pending: ModPending }) {
  const [run, err] = useRun();
  const [trail, setTrail] = useState(-1);
  const [grain, setGrain] = useState(0);
  const [wool, setWool] = useState(0);
  const hand = state.players[me].hand;
  const style = <style>{`
    .caravan-trails { display: flex; flex-wrap: wrap; gap: 6px; }
    .caravan-step { display: inline-flex; align-items: center; gap: 6px; margin-right: 10px; }
  `}</style>;
  if (pending.kind === 'caravan.choose') {
    const tied = pending.trails as number[];
    return (
      <div class="box" data-testid="prompt-caravan-choose">
        {style}
        <h3><Icon name="path" /> Tie: pick the trail that grows</h3>
        <div class="caravan-trails">
          {tied.map((t) => <button key={t} class="chip" data-testid={`caravan-choose-${t}`} onClick={() => run(() => send({ type: 'caravan.choose', trail: t }))}><Dot i={t} />Trail {t + 1}</button>)}
        </div>
        <Err text={err} />
      </div>
    );
  }
  if (pending.kind === 'caravan.place') {
    return (
      <div class="box" data-testid="prompt-caravan-place">
        <p><Icon name="path" /> <Dot i={pending.trail as number} />Tap a glowing side to lay the camel for trail {(pending.trail as number) + 1}.</p>
      </div>
    );
  }
  const open = openTrails(state);
  const chosen = trail >= 0 && open.includes(trail) ? trail : open[0];
  const voted = Object.keys(cv(state).vote?.votes ?? {}).length;
  // Official rules (option openVote): bids are open and go round the table one at a time.
  const openVote = opt<boolean>(state, 'caravan', 'openVote');
  const bidder = state.pending.find((p) => p.kind === 'caravan.vote')?.seat;
  const bids = Object.entries(cv(state).vote?.votes ?? {}).map(([s, v]) => `${state.players[+s].name}: trail ${v.trail + 1}, ${(v.bid.grain ?? 0) + (v.bid.wool ?? 0)} card(s)`);
  if (openVote && bidder !== me) {
    return (
      <div class="box" data-testid="prompt-caravan-wait">
        <h3><Icon name="path" /> Camel vote</h3>
        <p class="small">{bidder === undefined ? 'Waiting…' : `${state.players[bidder].name} bids next.`}{bids.length ? ` Bids so far: ${bids.join('; ')}.` : ''}</p>
      </div>
    );
  }
  return (
    <div class="box" data-testid="prompt-caravan-vote">
      {style}
      <h3><Icon name="path" /> A home was built: vote for a camel trail</h3>
      <p class="small">Bid grain and wool to push your trail: each card is one vote. {openVote ? 'Everyone who bids pays, and bids are open.' : 'Only voters on the winning trail pay.'} {voted} of {state.players.length} have voted.{openVote && bids.length ? ` Bids so far: ${bids.join('; ')}.` : ''}</p>
      <div class="caravan-trails">
        {open.map((t) => <button key={t} class={t === chosen ? 'chip on' : 'chip'} data-testid={`caravan-trail-${t}`} onClick={() => setTrail(t)}><Dot i={t} />Trail {t + 1}</button>)}
      </div>
      <div>
        <Stepper id="grain" label="Grain" value={grain} max={hand.grain ?? 0} onChange={setGrain} />
        <Stepper id="wool" label="Wool" value={wool} max={hand.wool ?? 0} onChange={setWool} />
      </div>
      <button class="chip on" data-testid="caravan-vote" onClick={() => run(() => send({ type: 'caravan.vote', trail: chosen, bid: { grain, wool } }))}>
        Vote{grain + wool > 0 ? ` (bid ${grain + wool})` : ' (no bid)'}
      </button>
      <Err text={err} />
    </div>
  );
}

export const caravan: WebModule = {
  id: 'caravan',
  boardUnder: OasisLayer,
  boardOver: CamelLayer,
  prompt: Prompt,
  promptText(p, mine, who) {
    if (p.kind === 'caravan.vote') return mine ? 'Vote for a camel trail' : `Waiting for ${who} to vote on the camel trail`;
    if (p.kind === 'caravan.choose') return mine ? 'The vote is tied: pick a trail' : `${who} is breaking a tie between camel trails`;
    return mine ? 'Tap a side to place the camel' : `${who} is placing a camel`;
  },
  panel({ state }) {
    const placed = camelEdges(state).length;
    return (
      <div class="box" data-testid="caravan-panel">
        <h3><Icon name="path" /> Desert Caravans</h3>
        <p class="small">{placed} of {camelLimit(state)} camels placed. Each of your homes on a camel side scores 1 point (at most {camelVpCap(state)}).</p>
        <div class="chips">
          {cv(state).trails.map((t, i) => <span key={i} class="chip static"><Dot i={i} />Trail {i + 1}: {t.edges.length} camel{t.edges.length === 1 ? '' : 's'}</span>)}
        </div>
      </div>
    );
  },
  playerBadges({ state, seat }) {
    const ends = new Set(camelEdges(state).flatMap((e) => state.board.edges[e].vertices));
    const n = Math.min(camelVpCap(state), Object.entries(state.buildings).filter(([v, b]) => b.owner === seat && ends.has(v)).length);
    return n > 0 ? <span class="badge" data-testid={`camel-vp-${seat}`} title="Homes beside camels">Camels +{n}</span> : null;
  },
};
