import { useState } from 'preact/hooks';
import type { Hand } from '../../engine/index.ts';
import { Icon } from './icons.tsx';

export const ICON: Record<string, string> = { brick: '🧱', lumber: '🪵', wool: '🐑', grain: '🌾', ore: '⛰️' };
export const LABEL: Record<string, string> = { brick: 'Brick', lumber: 'Lumber', wool: 'Wool', grain: 'Grain', ore: 'Ore' };
export const RES_COLOR: Record<string, string> = { brick: '#b8532a', lumber: '#2d6a2d', wool: '#6fa84c', grain: '#b8891f', ore: '#6d6d78' };

/** Turn the engine's log line into friendlier wording. */
export function prettyLog(text: string): string {
  let t = text
    .replace('built a settlement', 'built a house')
    .replace(/ — robber!$/, ': the robber is coming!')
    .replace(' — no production', ': nobody got anything');
  const i = t.indexOf(' — ');
  if (i > 0) {
    const parts = t.slice(i + 3).split('; ').map((p) => p.replace(/^(.+?) \+(.+)$/, '$1 got $2'));
    t = `${t.slice(0, i)}: ${parts.join(', ')}`;
  }
  return t;
}

export function Cost({ hand }: { hand: Hand }) {
  return (
    <span class="cost">
      {Object.entries(hand)
        .filter(([, n]) => n)
        .map(([r, n]) => (
          <span key={r} class="cost-item" title={LABEL[r]}>
            {n}
            {ICON[r]}
          </span>
        ))}
    </span>
  );
}

export type Run = (fn: () => Promise<unknown>) => void;

/** Runs an action and keeps its error message so the caller can show it beside its own button. */
export function useRun(): [Run, string] {
  const [err, setErr] = useState('');
  const run: Run = async (fn) => {
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return [run, err];
}

export const Err = ({ text }: { text: string }) =>
  text ? (
    <p class="err" role="alert" data-testid="error">
      <Icon name="prohibit" size={16} /> {text}
    </p>
  ) : null;
