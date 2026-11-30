import { hexCornerKeys, latticeToPixel, type GameState } from '../../engine/index.ts';
import { art, RES_COLOR } from './util.tsx';

const SIZE = 50;
const TERRAINS = ['hills', 'forest', 'pasture', 'fields', 'mountains', 'desert'];
/** Size of one texture repeat. The textures are seamless, so neighbouring hexes show different parts with no visible seam. */
const TEX = SIZE * 2.2;

const px = (k: string) => latticeToPixel(k, SIZE);

export interface Targets {
  vertices?: string[];
  edges?: string[];
  hexes?: string[];
}

export function Board({ state, targets, discs = true, onVertex, onEdge, onHex }: { state: GameState; targets?: Targets; discs?: boolean; onVertex?: (v: string) => void; onEdge?: (e: string) => void; onHex?: (h: string) => void }) {
  const { board } = state;
  const all = Object.keys(board.vertices).map(px);
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const pad = SIZE * 1.25; // room for the port badges and their 2:1 labels
  const vb = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + 2 * pad, Math.max(...ys) - Math.min(...ys) + 2 * pad];
  const color = (seat: number) => state.players[seat]?.color ?? '#000';

  return (
    <svg class="board" viewBox={vb.join(' ')} role="img" aria-label="Game board">
      <defs>
        <pattern id="hh-water" patternUnits="userSpaceOnUse" width={TEX} height={TEX}>
          <image href={art('sea')} width={TEX} height={TEX} />
        </pattern>
        {TERRAINS.map((t) => (
          <pattern key={t} id={`hh-${t}`} patternUnits="userSpaceOnUse" width={TEX} height={TEX}>
            <image href={art(t)} width={TEX} height={TEX} />
          </pattern>
        ))}
      </defs>
      <rect x={vb[0]} y={vb[1]} width={vb[2]} height={vb[3]} fill="url(#hh-water)" rx={SIZE / 2} />
      {board.hexes.map((h) => {
        const pts = hexCornerKeys(h.q, h.r).map(px);
        const cx = pts.reduce((a, p) => a + p[0], 0) / 6;
        const cy = pts.reduce((a, p) => a + p[1], 0) / 6;
        const red = h.number === 6 || h.number === 8;
        return (
          <g key={h.id}>
            <polygon points={pts.map((p) => p.join(',')).join(' ')} fill={`url(#hh-${h.terrain})`} class="hex" />
            {h.number !== null && (
              <>
                {discs && <image href={art('token')} x={cx - SIZE * 0.4} y={cy - SIZE * 0.4} width={SIZE * 0.8} height={SIZE * 0.8} class="token" />}
                <text x={cx} y={cy} class={`token-num${red ? ' red' : ''}${discs ? '' : ' bare'}`}>{h.number}</text>
              </>
            )}
            {board.robber === h.id && (
              <g class="robber" data-testid="robber" transform={`translate(${cx + SIZE * 0.52},${cy + SIZE * 0.4})`}>
                {/* beside the number disc, never on top of it */}
                <image href={art('robber')} x={-15} y={-15} width={30} height={30} />
              </g>
            )}
          </g>
        );
      })}
      {/* Ports: the two corners you can trade from are marked with gold, and a badge offshore shows the deal. */}
      {board.ports.map((p) => {
        const [a, b] = p.edge.split('|').map(px);
        const mx = (a[0] + b[0]) / 2;
        const my = (a[1] + b[1]) / 2;
        const len = Math.hypot(mx, my) || 1;
        const lx = mx + (mx / len) * SIZE * 0.62;
        const ly = my + (my / len) * SIZE * 0.62;
        const any = p.kind === 'any';
        return (
          <g key={p.edge} class="port" data-testid={`port-${p.kind}`}>
            <title>{any ? 'Port: trade 3 of the same card for 1' : `Port: trade 2 ${p.kind} for 1`}</title>
            <line x1={mx} y1={my} x2={lx} y2={ly} class="port-stem" />
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} class="port-edge" />
            <circle cx={a[0]} cy={a[1]} r={5.5} class="port-corner" />
            <circle cx={b[0]} cy={b[1]} r={5.5} class="port-corner" />
            <circle cx={lx} cy={ly} r={18} class="port-badge" stroke={any ? '#f2c14e' : RES_COLOR[p.kind]} />
            {any ? (
              <text x={lx} y={ly} class="port-ratio">3:1</text>
            ) : (
              <>
                <image href={art(`icon-${p.kind}`)} x={lx - 14} y={ly - 16} width={28} height={28} />
                <text x={lx} y={ly + 23} class="port-label">2:1</text>
              </>
            )}
          </g>
        );
      })}
      {targets?.hexes?.map((id) => {
        const h = board.hexes.find((x) => x.id === id)!;
        const pts = hexCornerKeys(h.q, h.r).map(px);
        return <polygon key={id} points={pts.map((p) => p.join(",")).join(" ")} class="target-hex" data-testid={`hex-${id}`} onClick={() => onHex?.(id)} />;
      })}
      {Object.entries(state.roads).map(([e, owner]) => {
        const [a, b] = e.split("|").map(px);
        return (
          <g key={e}>
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} class="road-edge" />
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={color(owner)} class="road" />
          </g>
        );
      })}
      {Object.entries(state.buildings).map(([v, b]) => {
        const [x, y] = px(v);
        const k = b.kind === "city" ? 1.35 : 1;
        const pts = [[-9, 10], [-9, -2], [0, -11], [9, -2], [9, 10]].map(([dx, dy]) => `${x + dx * k},${y + dy * k}`).join(" ");
        return <polygon key={v} points={pts} fill={color(b.owner)} class={b.kind === "city" ? "piece city" : "piece"} data-testid={`building-${v}`} />;
      })}
      {targets?.edges?.map((e) => {
        const [a, b] = e.split("|").map(px);
        return (
          <g key={e} class="target" data-testid={`edge-${e}`} onClick={() => onEdge?.(e)}>
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} class="target-edge" />
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} class="hit" />
          </g>
        );
      })}
      {targets?.vertices?.map((v) => {
        const [x, y] = px(v);
        return (
          <g key={v} class="target" data-testid={`vertex-${v}`} onClick={() => onVertex?.(v)}>
            <circle cx={x} cy={y} r={9} class="target-vertex" />
            <circle cx={x} cy={y} r={25} class="hit" />
          </g>
        );
      })}
    </svg>
  );
}
