import { useRef, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { hexCenter, hexCornerKeys, latticeToPixel, type GameState } from '../../engine/index.ts';
import { activeWeb } from './modules/index.ts';

const SIZE = 50;
const TERRAIN_FILL: Record<string, string> = {
  hills: 'url(#hh-hills)',
  forest: 'url(#hh-forest)',
  pasture: 'url(#hh-pasture)',
  fields: 'url(#hh-fields)',
  mountains: 'url(#hh-mountains)',
  desert: 'url(#hh-desert)',
};
const PORT_LABEL: Record<string, string> = { any: '3:1', brick: '2:1 🧱', lumber: '2:1 🪵', wool: '2:1 🐑', grain: '2:1 🌾', ore: '2:1 ⛰️' };

/** How far a harbor badge sits off the coast edge, in hex radii (same for every harbor). */
const HARBOR_OUT = 0.78;
const px = (k: string) => latticeToPixel(k, SIZE);

export interface Targets {
  vertices?: string[];
  edges?: string[];
  hexes?: string[];
}

/** A piece shown faded where the player is about to build it (waiting for Confirm). */
export interface Ghost {
  kind: 'settlement' | 'city' | 'road';
  at: string; // vertex key, or edge key for a road
  color: string;
}

const MAX_ZOOM = 6;
type View = [number, number, number, number];

export function Board({ state, targets, ghost, onVertex, onEdge, onHex }: { state: GameState; targets?: Targets; ghost?: Ghost | null; onVertex?: (v: string) => void; onEdge?: (e: string) => void; onHex?: (h: string) => void }) {
  const { board } = state;
  const all = Object.keys(board.vertices).map(px);
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const pad = SIZE * 1.1;
  const vb: View = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + 2 * pad, Math.max(...ys) - Math.min(...ys) + 2 * pad];

  // ---- zoom and pan: the view is a window (viewBox) onto the whole board; "Fit" shows all of it ----
  const [zoom, setZoom] = useState<View | null>(null);
  const cur: View = zoom ?? vb;
  const svgRef = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, [number, number]>());
  const drag = useRef({ moved: 0, swallow: false });
  const clampView = ([x, y, w, h]: View): View => {
    w = Math.min(vb[2], Math.max(vb[2] / MAX_ZOOM, w));
    h = (w / vb[2]) * vb[3];
    return [Math.min(vb[0] + vb[2] - w, Math.max(vb[0], x)), Math.min(vb[1] + vb[3] - h, Math.max(vb[1], y)), w, h];
  };
  const toBoard = (cx: number, cy: number): [number, number] => {
    const m = svgRef.current!.getScreenCTM()!.inverse();
    const p = new DOMPoint(cx, cy).matrixTransform(m);
    return [p.x, p.y];
  };
  /** Zoom by factor keeping the board point under (cx, cy) still. */
  const zoomAt = (cx: number, cy: number, factor: number) => {
    const [px, py] = toBoard(cx, cy);
    const [x, y, w, h] = cur;
    const nw = Math.min(vb[2], Math.max(vb[2] / MAX_ZOOM, w / factor));
    const k = nw / w;
    setZoom(nw >= vb[2] - 0.5 ? null : clampView([px - (px - x) * k, py - (py - y) * k, nw, h * k]));
  };
  const zoomCenter = (factor: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
  };
  const panBy = (dx: number, dy: number) => {
    const s = 1 / svgRef.current!.getScreenCTM()!.a; // board units per screen pixel
    setZoom(clampView([cur[0] - dx * s, cur[1] - dy * s, cur[2], cur[3]]));
  };
  const onPointerDown = (e: PointerEvent) => {
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    drag.current.moved = 0;
    drag.current.swallow = false;
  };
  const onPointerMove = (e: PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const now: [number, number] = [e.clientX, e.clientY];
    if (pointers.current.size === 2) {
      // pinch: scale by the change in finger distance
      const other = [...pointers.current].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev[0] - other[0], prev[1] - other[1]);
      const after = Math.hypot(now[0] - other[0], now[1] - other[1]);
      pointers.current.set(e.pointerId, now);
      drag.current.moved = 99;
      if (before > 0 && after > 0) zoomAt((now[0] + other[0]) / 2, (now[1] + other[1]) / 2, after / before);
      return;
    }
    drag.current.moved += Math.hypot(now[0] - prev[0], now[1] - prev[1]);
    pointers.current.set(e.pointerId, now);
    if (drag.current.moved < 8 || !zoom) return; // a small wobble is still a tap; at "Fit" there is nothing to pan
    if (!svgRef.current!.hasPointerCapture(e.pointerId)) svgRef.current!.setPointerCapture(e.pointerId);
    panBy(now[0] - prev[0], now[1] - prev[1]);
  };
  const onPointerEnd = (e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
    // The click that follows a drag or pinch must not place anything.
    if (drag.current.moved >= 8 && (zoom || drag.current.moved === 99)) {
      drag.current.swallow = true;
      setTimeout(() => (drag.current.swallow = false), 60);
    }
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
  };
  const color = (seat: number) => state.players[seat]?.color ?? '#000';
  const mods = activeWeb(state);
  const fill = (terrain: string) => TERRAIN_FILL[terrain] ?? mods.find((m) => m.terrains?.[terrain])?.terrains?.[terrain].fill ?? '#888';
  const center = (id: string): [number, number] => {
    const [q, r] = id.split(',').map(Number);
    return px(hexCenter(q, r).join(','));
  };
  const layer = { state, px, center, size: SIZE };

  return (
    <div class="board-box">
    <svg
      ref={svgRef}
      class="board"
      viewBox={cur.join(' ')}
      role="img"
      aria-label="Game board"
      data-zoom={(vb[2] / cur[2]).toFixed(2)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onWheel={onWheel}
      onClickCapture={(e) => {
        if (drag.current.swallow) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
    >
      <defs>
        {/* Terrain art adapted from an MIT-licensed project; see THIRD_PARTY_NOTICES.md */}
        <pattern id="hh-water" patternUnits="userSpaceOnUse" width="40" height="40">
          <rect width="40" height="40" fill="#1a5276" />
          <path d="M0 20 Q10 14, 20 20 T40 20" stroke="#2471a3" stroke-width="2" fill="none" />
          <path d="M0 33 Q10 27, 20 33 T40 33" stroke="#2471a3" stroke-width="1.3" fill="none" opacity="0.5" />
        </pattern>
        <pattern id="hh-forest" patternUnits="userSpaceOnUse" width="24" height="28">
          <rect width="24" height="28" fill="#2d5a27" />
          <polygon points="6,24 12,24 9,4" fill="#1a4a1a" />
          <polygon points="6.5,20 11.5,20 9,8" fill="#236b23" />
          <polygon points="7,16 11,16 9,10" fill="#2d8a2d" />
          <rect x="8" y="24" width="2" height="4" fill="#5d4037" />
          <polygon points="18,28 24,28 21,10" fill="#1a4a1a" opacity="0.7" />
          <polygon points="18.5,24 23.5,24 21,14" fill="#236b23" opacity="0.7" />
        </pattern>
        <pattern id="hh-hills" patternUnits="userSpaceOnUse" width="20" height="16">
          <rect width="20" height="16" fill="#c45a2c" />
          <rect x="0" y="0" width="9" height="7" fill="#b84a1c" rx="1" />
          <rect x="10" y="0" width="9" height="7" fill="#d46a3c" rx="1" />
          <rect x="5" y="8" width="9" height="7" fill="#b84a1c" rx="1" />
          <rect x="15" y="8" width="5" height="7" fill="#d46a3c" rx="1" />
          <rect x="0" y="8" width="4" height="7" fill="#d46a3c" rx="1" />
        </pattern>
        <pattern id="hh-pasture" patternUnits="userSpaceOnUse" width="30" height="30">
          <rect width="30" height="30" fill="#90c26a" />
          <path d="M5,28 Q6,22 5,20 M7,28 Q8,24 7,22 M9,28 Q10,23 9,21" stroke="#6ba352" stroke-width="1.5" fill="none" />
          <path d="M20,28 Q21,23 20,21 M22,28 Q23,25 22,23 M24,28 Q25,24 24,22" stroke="#6ba352" stroke-width="1.5" fill="none" />
          <ellipse cx="15" cy="15" rx="5" ry="3" fill="#f5f5f5" opacity="0.6" />
          <circle cx="11" cy="14" r="2" fill="#f5f5f5" opacity="0.6" />
        </pattern>
        <pattern id="hh-fields" patternUnits="userSpaceOnUse" width="16" height="24">
          <rect width="16" height="24" fill="#d4a942" />
          <line x1="4" y1="24" x2="4" y2="6" stroke="#c49932" stroke-width="1" />
          <ellipse cx="4" cy="6" rx="2" ry="4" fill="#e8c050" />
          <line x1="12" y1="24" x2="12" y2="8" stroke="#c49932" stroke-width="1" />
          <ellipse cx="12" cy="8" rx="2" ry="4" fill="#e8c050" />
          <line x1="8" y1="24" x2="8" y2="10" stroke="#b08828" stroke-width="1" />
          <ellipse cx="8" cy="10" rx="2" ry="3.5" fill="#d4b040" />
        </pattern>
        <pattern id="hh-mountains" patternUnits="userSpaceOnUse" width="40" height="30">
          <rect width="40" height="30" fill="#6b6b6b" />
          <polygon points="0,30 20,5 40,30" fill="#5a5a5a" />
          <polygon points="10,30 20,10 30,30" fill="#7a7a7a" />
          <polygon points="17,10 20,5 23,10 20,12" fill="#e8e8e8" />
          <line x1="8" y1="25" x2="12" y2="20" stroke="#4a4a4a" stroke-width="1" />
          <line x1="28" y1="25" x2="32" y2="18" stroke="#4a4a4a" stroke-width="1" />
        </pattern>
        <pattern id="hh-desert" patternUnits="userSpaceOnUse" width="40" height="20">
          <rect width="40" height="20" fill="#e8d5a3" />
          <path d="M0,18 Q10,12 20,18 Q30,12 40,18" fill="#dcc890" opacity="0.6" />
          <path d="M0,14 Q10,8 20,14 Q30,8 40,14" fill="#d4c080" opacity="0.4" />
          <rect x="30" y="8" width="2" height="10" fill="#5a8a3a" rx="1" />
          <rect x="26" y="11" width="6" height="2" fill="#5a8a3a" rx="1" />
        </pattern>
        {mods.map((m) => m.svgDefs && <m.svgDefs key={m.id} />)}
      </defs>
      {/* Sea reaches far past the board, so it fills the whole frame at any shape or zoom (patterns keep their shape, never stretch). */}
      <rect x={vb[0] - 3000} y={vb[1] - 3000} width={vb[2] + 6000} height={vb[3] + 6000} fill="url(#hh-water)" />
      {board.ports.map((p) => {
        const [a, b] = p.edge.split('|').map(px);
        const mx = (a[0] + b[0]) / 2;
        const my = (a[1] + b[1]) / 2;
        // Outward = the edge's normal pointing away from the land tile that owns the edge (works on any board shape).
        const [ea, eb] = p.edge.split('|');
        const land = board.hexes.find((h) => h.terrain !== 'sea' && hexCornerKeys(h.q, h.r).includes(ea) && hexCornerKeys(h.q, h.r).includes(eb));
        const [cx, cy] = land ? center(land.id) : [0, 0];
        let nx = -(b[1] - a[1]);
        let ny = b[0] - a[0];
        if (nx * (mx - cx) + ny * (my - cy) < 0) (nx = -nx), (ny = -ny);
        const nl = Math.hypot(nx, ny) || 1;
        const lx = mx + (nx / nl) * SIZE * HARBOR_OUT;
        const ly = my + (ny / nl) * SIZE * HARBOR_OUT;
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
            <polygon points={pts.map((p) => p.join(',')).join(' ')} fill={fill(h.terrain)} class="hex" data-terrain={h.terrain} />
            {h.number !== null && (
              <>
                <circle cx={cx} cy={cy} r={SIZE * 0.36} class="token" />
                <text x={cx} y={cy - 3} class={red ? 'token-num red' : 'token-num'}>{h.number}</text>
                {/* Odds: one dot per way (of 36) to roll this number. Outlined so they read with or without the disc. */}
                {Array.from({ length: 6 - Math.abs(7 - h.number) }, (_, i) => i).map((i, _n, all) => (
                  <circle key={i} cx={cx + (i - (all.length - 1) / 2) * 5} cy={cy + 11} r={1.9} class={red ? 'odds red' : 'odds'} />
                ))}
              </>
            )}
            {board.robber === h.id && (
              <g class="robber" data-testid="robber" transform={`translate(${cx + SIZE * 0.3},${cy + SIZE * 0.3})`}>
                <path d="M-10,14 Q-10,-2 0,-3 Q10,-2 10,14 Z" />
                <circle cx="0" cy="-9" r="6" />
              </g>
            )}
          </g>
        );
      })}
      {targets?.hexes?.map((id) => {
        const h = board.hexes.find((x) => x.id === id)!;
        const pts = hexCornerKeys(h.q, h.r).map(px);
        return <polygon key={id} points={pts.map((p) => p.join(",")).join(" ")} class="target-hex" data-testid={`hex-${id}`} onClick={() => onHex?.(id)} />;
      })}
      {mods.map((m) => m.boardUnder && <m.boardUnder key={m.id} {...layer} />)}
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
      {mods.map((m) => m.boardOver && <m.boardOver key={m.id} {...layer} />)}
      {ghost && (ghost.kind === 'road' ? (() => {
        const [a, b] = ghost.at.split('|').map(px);
        return (
          <g class="ghost" data-testid="ghost-piece">
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} class="road-edge" />
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={ghost.color} class="road" />
          </g>
        );
      })() : (() => {
        const [x, y] = px(ghost.at);
        const k = ghost.kind === 'city' ? 1.35 : 1;
        const pts = [[-9, 10], [-9, -2], [0, -11], [9, -2], [9, 10]].map(([dx, dy]) => `${x + dx * k},${y + dy * k}`).join(' ');
        return <polygon points={pts} fill={ghost.color} class="piece ghost" data-testid="ghost-piece" />;
      })())}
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
    <div class="board-ctl">
      <button aria-label="Zoom in" data-testid="board-zoom-in" onClick={() => zoomCenter(1.5)}><Icon name="plus" /></button>
      <button aria-label="Zoom out" data-testid="board-zoom-out" disabled={!zoom} onClick={() => zoomCenter(1 / 1.5)}><Icon name="minus" /></button>
      <button aria-label="Fit the whole board" data-testid="board-fit" disabled={!zoom} onClick={() => setZoom(null)}>Fit</button>
    </div>
    </div>
  );
}
