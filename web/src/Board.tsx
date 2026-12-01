import { useRef, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { hexCenter, hexCornerKeys, latticeToPixel, type GameState } from '../../engine/index.ts';
import { activeWeb } from './modules/index.ts';
import { art, RES_COLOR } from './util.tsx';

const SIZE = 50;
const TERRAINS = ['hills', 'forest', 'pasture', 'fields', 'mountains', 'desert'];
/** Size of one texture repeat. The textures are seamless, so neighbouring hexes show different parts with no visible seam. */
const TEX = SIZE * 2.2;

/** How far a harbor badge sits off the coast edge, in hex radii (same for every harbor). */
const HARBOR_OUT = 0.78;
const px = (k: string) => latticeToPixel(k, SIZE);

/** Where a harbor's badge sits: the edge ends, the edge midpoint, and the badge centre pushed off the coast along the edge normal. */
function portSpot(board: GameState['board'], edge: string) {
  const [ea, eb] = edge.split('|');
  const [a, b] = [px(ea), px(eb)];
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  // Outward = the edge's normal pointing away from the land tile that owns the edge (works on any board shape).
  const land = board.hexes.find((h) => h.terrain !== 'sea' && hexCornerKeys(h.q, h.r).includes(ea) && hexCornerKeys(h.q, h.r).includes(eb));
  const [cx, cy] = land ? px(hexCenter(land.q, land.r).join(',')) : [0, 0];
  let nx = -(b[1] - a[1]);
  let ny = b[0] - a[0];
  if (nx * (mx - cx) + ny * (my - cy) < 0) (nx = -nx), (ny = -ny);
  const nl = Math.hypot(nx, ny) || 1;
  return { a, b, mx, my, lx: mx + (nx / nl) * SIZE * HARBOR_OUT, ly: my + (ny / nl) * SIZE * HARBOR_OUT };
}

/** A settlement is one small house; a city is a taller double-roofed block (one big peak, one small), so they never look alike. */
const HOUSE: number[][] = [[-9, 10], [-9, -2], [0, -11], [9, -2], [9, 10]];
const CITY: number[][] = [[-14, 11], [-14, -7], [-9, -17], [-4, -7], [-4, -1], [5, -6], [14, -1], [14, 11]]; // tall pointed tower + low gabled hall, about 1.4x the house
const piecePoints = (kind: string, x: number, y: number) => (kind === 'city' ? CITY : HOUSE).map(([dx, dy]) => `${x + dx},${y + dy}`).join(' ');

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

/** Keys that appeared since the last change (none on the first draw), so a new piece can pulse once. */
function useFresh(keys: string[]): Set<string> {
  const seen = useRef<{ sig: string; all: Set<string> | null; fresh: Set<string> }>({ sig: '', all: null, fresh: new Set() });
  const sig = keys.join(';');
  const r = seen.current;
  if (sig !== r.sig) {
    r.fresh = r.all ? new Set(keys.filter((k) => !r.all!.has(k))) : new Set();
    r.all = new Set(keys);
    r.sig = sig;
  }
  return r.fresh;
}

export function Board({ state, targets, ghost, discs = true, onVertex, onEdge, onHex }: { state: GameState; targets?: Targets; ghost?: Ghost | null; discs?: boolean; onVertex?: (v: string) => void; onEdge?: (e: string) => void; onHex?: (h: string) => void }) {
  const { board } = state;
  // "Fit" frame: tight around the corners and the harbor badges (with their 2:1 labels), a small margin all round.
  const all = Object.keys(board.vertices).map(px);
  const spots = board.ports.map((p) => portSpot(board, p.edge));
  const xs = [...all.map((p) => p[0]), ...spots.flatMap((s) => [s.lx - 20, s.lx + 20])];
  const ys = [...all.map((p) => p[1]), ...spots.flatMap((s) => [s.ly - 20, s.ly + 36])];
  const pad = 6;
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
  const fill = (terrain: string) => (TERRAINS.includes(terrain) ? `url(#hh-${terrain})` : undefined) ?? mods.find((m) => m.terrains?.[terrain])?.terrains?.[terrain].fill ?? '#888';
  const center = (id: string): [number, number] => {
    const [q, r] = id.split(',').map(Number);
    return px(hexCenter(q, r).join(','));
  };
  const layer = { state, px, center, size: SIZE };
  // A piece that just went down (anyone's) pulses so the eye finds it.
  const fresh = useFresh([...Object.keys(state.roads), ...Object.entries(state.buildings).map(([v, b]) => `${v}#${b.kind}`)]);
  const freshSpots = [...fresh].map((k): [string, number, number] => {
    if (k.includes('#')) {
      const [x, y] = px(k.split('#')[0]);
      return [k, x, y];
    }
    const [a, b] = k.split('|').map(px);
    return [k, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  });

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
        <pattern id="hh-water" patternUnits="userSpaceOnUse" width={TEX} height={TEX}>
          <image href={art('sea')} width={TEX} height={TEX} />
        </pattern>
        {TERRAINS.map((t) => (
          <pattern key={t} id={`hh-${t}`} patternUnits="userSpaceOnUse" width={TEX} height={TEX}>
            <image href={art(t)} width={TEX} height={TEX} />
          </pattern>
        ))}
        {mods.map((m) => m.svgDefs && <m.svgDefs key={m.id} />)}
      </defs>
      {/* Sea reaches far past the board, so it fills the whole frame at any shape or zoom (patterns keep their shape, never stretch). */}
      <rect x={vb[0] - 3000} y={vb[1] - 3000} width={vb[2] + 6000} height={vb[3] + 6000} fill="url(#hh-water)" />
      {board.hexes.map((h) => {
        const pts = hexCornerKeys(h.q, h.r).map(px);
        const cx = pts.reduce((a, p) => a + p[0], 0) / 6;
        const cy = pts.reduce((a, p) => a + p[1], 0) / 6;
        const red = h.number === 6 || h.number === 8;
        const blocked = board.robber === h.id; // the robber stands here: this number does not pay
        return (
          <g key={h.id}>
            <polygon points={pts.map((p) => p.join(',')).join(' ')} fill={fill(h.terrain)} class="hex" data-terrain={h.terrain} />
            {h.number !== null && (
              <g class={blocked ? 'blocked' : undefined} data-testid={blocked ? 'blocked-number' : undefined}>
                {discs && <image href={art('token')} x={cx - SIZE * 0.4} y={cy - SIZE * 0.4} width={SIZE * 0.8} height={SIZE * 0.8} class="token" />}
                <text x={cx} y={cy - 3} class={`token-num${red ? ' red' : ''}${discs ? '' : ' bare'}`}>{h.number}</text>
                {/* Odds: one dot per way (of 36) to roll this number. Outlined so they read with or without the disc. */}
                {Array.from({ length: 6 - Math.abs(7 - h.number) }, (_, i) => i).map((i, _n, all) => (
                  <circle key={i} cx={cx + (i - (all.length - 1) / 2) * 5} cy={cy + 11} r={1.9} class={red ? 'odds red' : 'odds'} />
                ))}
                {blocked && <line x1={cx - SIZE * 0.34} y1={cy - 3} x2={cx + SIZE * 0.34} y2={cy - 3} class="strike" />}
              </g>
            )}
            {blocked && (
              <g class="robber" data-testid="robber" transform={`translate(${cx + SIZE * 0.66},${cy + SIZE * 0.38})`}>
                {/* big enough to spot at a glance, standing beside the number so it stays readable */}
                <image href={art('robber')} x={-22} y={-26} width={44} height={44} />
              </g>
            )}
          </g>
        );
      })}
      {/* Ports: the two corners you can trade from are marked with gold, and a badge offshore shows the deal. */}
      {board.ports.map((p) => {
        const { a, b, mx, my, lx, ly } = portSpot(board, p.edge);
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
        const pts = piecePoints(b.kind, x, y);
        return <polygon key={v} points={pts} fill={color(b.owner)} class={`piece${b.kind === "city" ? " city" : ""}${fresh.has(`${v}#${b.kind}`) ? " fresh" : ""}`} data-testid={`building-${v}`} />;
      })}
      {freshSpots.map(([k, x, y]) => <circle key={k} cx={x} cy={y} r={14} class="fresh-ring" data-testid="fresh-ring" />)}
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
        const pts = piecePoints(ghost.kind, x, y);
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
