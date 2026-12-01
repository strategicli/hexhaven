// Dice drawn with plain SVG (stand-in art, see docs/ART_NEEDED.md) and a short tumble before a result shows.

import { useEffect, useState } from 'preact/hooks';
import { playDice } from './alerts.ts';

const PIPS: Record<number, [number, number][]> = {
  1: [[1, 1]],
  2: [[0, 0], [2, 2]],
  3: [[0, 0], [1, 1], [2, 2]],
  4: [[0, 0], [2, 0], [0, 2], [2, 2]],
  5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]],
  6: [[0, 0], [2, 0], [0, 1], [2, 1], [0, 2], [2, 2]],
};

export function Die({ n, size = 28, tumbling = false, red = false }: { n: number; size?: number; tumbling?: boolean; red?: boolean }) {
  return (
    <svg class={`die ${tumbling ? 'tumble' : ''}`} viewBox="0 0 30 30" width={size} height={size} role="img" aria-label={`Die showing ${n}`}>
      <rect x="1.5" y="1.5" width="27" height="27" rx="6" fill={red ? "#c62828" : "#f6ecd2"} stroke="#3b2f1a" stroke-width="2" />
      {PIPS[n].map(([x, y], i) => <circle key={i} cx={7.5 + x * 7.5} cy={7.5 + y * 7.5} r="2.6" fill={red ? "#fff" : "#1a1a1a"} />)}
    </svg>
  );
}

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const face = () => 1 + Math.floor(Math.random() * 6);
/** Rolls already shown in this page session (a roll only tumbles the first time it appears). */
const seen = new Set<string>();

/**
 * Two dice. A roll tumbles for about 0.7 s (with the rattle sound), then shows its faces and, if given,
 * the total. Rolls already on screen when the page opens just show.
 */
export function Dice({ dice, rollKey, size = 28, total, sound = true, red = false }: { dice: [number, number]; rollKey: string; size?: number; total?: number; sound?: boolean; red?: boolean }) {
  const fresh = !seen.has(rollKey) && performance.now() > 2500;
  const [tumbling, setTumbling] = useState(fresh && !reduced());
  const [faces, setFaces] = useState<[number, number]>(dice);
  useEffect(() => {
    const isNew = !seen.has(rollKey);
    seen.add(rollKey);
    if (!isNew || performance.now() < 2500 || reduced()) return setTumbling(false);
    if (sound) playDice();
    setTumbling(true);
    const spin = window.setInterval(() => setFaces([face(), face()]), 90);
    const end = window.setTimeout(() => {
      clearInterval(spin);
      setFaces(dice);
      setTumbling(false);
    }, 700);
    return () => {
      clearInterval(spin);
      clearTimeout(end);
    };
  }, [rollKey]);
  const shown = tumbling ? faces : dice;
  return (
    <span class="dice-pair" data-testid="dice-faces" data-tumbling={tumbling ? '1' : '0'}>
      <Die n={shown[0]} size={size} tumbling={tumbling} />
      <Die n={shown[1]} size={size} tumbling={tumbling} red={red} />
      {total !== undefined && !tumbling && <b class="dice-total" style={{ fontSize: `${size * 0.9}px` }} data-testid="dice-total">= {total}</b>}
    </span>
  );
}
