import { hexCornerKeys, latticeToPixel, type GameState } from '../../engine/index.ts';

const SIZE = 50;
const TERRAIN_FILL: Record<string, string> = {
  hills: '#c4673b',
  forest: '#2f7a3d',
  pasture: '#8fcf5a',
  fields: '#e8c547',
  mountains: '#8a8f99',
  desert: '#e3d3a4',
};
const PORT_LABEL: Record<string, string> = { any: '3:1', brick: '2:1 🧱', lumber: '2:1 🪵', wool: '2:1 🐑', grain: '2:1 🌾', ore: '2:1 ⛰️' };

const px = (k: string) => latticeToPixel(k, SIZE);

export function Board({ state }: { state: GameState }) {
  const { board } = state;
  const all = Object.keys(board.vertices).map(px);
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const pad = SIZE * 1.1;
  const vb = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + 2 * pad, Math.max(...ys) - Math.min(...ys) + 2 * pad];
  const color = (seat: number) => state.players[seat]?.color ?? '#000';

  return (
    <svg class="board" viewBox={vb.join(' ')} role="img" aria-label="Game board">
      <rect x={vb[0]} y={vb[1]} width={vb[2]} height={vb[3]} fill="#2b6f97" rx={SIZE / 2} />
      {board.ports.map((p) => {
        const [a, b] = p.edge.split('|').map(px);
        const mx = (a[0] + b[0]) / 2;
        const my = (a[1] + b[1]) / 2;
        const len = Math.hypot(mx, my) || 1;
        const lx = mx + (mx / len) * SIZE * 0.55;
        const ly = my + (my / len) * SIZE * 0.55;
        return (
          <g key={p.edge}>
            <line x1={a[0]} y1={a[1]} x2={lx} y2={ly} class="port-line" />
            <line x1={b[0]} y1={b[1]} x2={lx} y2={ly} class="port-line" />
            <text x={lx} y={ly} class="port-label">{PORT_LABEL[p.kind]}</text>
          </g>
        );
      })}
      {board.hexes.map((h) => {
        const pts = hexCornerKeys(h.q, h.r).map(px);
        const cx = pts.reduce((a, p) => a + p[0], 0) / 6;
        const cy = pts.reduce((a, p) => a + p[1], 0) / 6;
        const red = h.number === 6 || h.number === 8;
        return (
          <g key={h.id}>
            <polygon points={pts.map((p) => p.join(',')).join(' ')} fill={TERRAIN_FILL[h.terrain]} class="hex" />
            {h.number !== null && (
              <>
                <circle cx={cx} cy={cy} r={SIZE * 0.32} class="token" />
                <text x={cx} y={cy} class={red ? 'token-num red' : 'token-num'}>{h.number}</text>
              </>
            )}
            {board.robber === h.id && <circle cx={cx} cy={cy + SIZE * 0.45} r={SIZE * 0.14} class="robber" />}
          </g>
        );
      })}
      {Object.entries(state.roads).map(([e, owner]) => {
        const [a, b] = e.split('|').map(px);
        return <line key={e} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={color(owner)} class="road" />;
      })}
      {Object.entries(state.buildings).map(([v, b]) => {
        const [x, y] = px(v);
        const r = SIZE * (b.kind === 'city' ? 0.24 : 0.17);
        return b.kind === 'city' ? (
          <rect key={v} x={x - r} y={y - r} width={2 * r} height={2 * r} fill={color(b.owner)} class="piece" />
        ) : (
          <circle key={v} cx={x} cy={y} r={r} fill={color(b.owner)} class="piece" />
        );
      })}
    </svg>
  );
}
