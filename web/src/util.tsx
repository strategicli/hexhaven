import { useState } from 'preact/hooks';
import type { Hand } from '../../engine/index.ts';
import { Icon } from './icons.tsx';

/** Path to a picture in web/public/art. */
export const art = (name: string) => `/art/${name}.webp`;

/** Emoji per card kind, for plain-text places (rule sets add their cards here, see modules/index.ts). */
export const ICON: Record<string, string> = { brick: '🧱', lumber: '🪵', wool: '🐑', grain: '🌾', ore: '⛰️', gold: '🪙' };
/** Card kinds that have storybook art (the five resources); rule-set cards fall back to their emoji. */
export const HAS_ART = new Set(['brick', 'lumber', 'wool', 'grain', 'ore']);
/** A card's small picture (replaces the old emoji). Give `alt` where no word sits beside it. */
export const ResIcon = ({ r, alt = '' }: { r: string; alt?: string }) =>
  HAS_ART.has(r) ? <img class="res-img" src={art(`icon-${r}`)} alt={alt} width={24} height={24} /> : <span class="res-emoji" aria-label={alt || undefined}>{ICON[r] ?? '?'}</span>;
/** A card's picture and name, for buttons and prompts (one look everywhere a card is named). */
export const CardName = ({ r }: { r: string }) => <><ResIcon r={r} /> {LABEL[r] ?? r}</>;
export const LABEL: Record<string, string> = { brick: 'Brick', lumber: 'Lumber', wool: 'Wool', grain: 'Grain', ore: 'Ore', gold: 'Gold coin' };
export const RES_COLOR: Record<string, string> = { brick: '#b8532a', lumber: '#2d6a2d', wool: '#6fa84c', grain: '#b8891f', ore: '#6d6d78', gold: '#f2c94c' };

const TERRAIN_WORD: Record<string, string> = { hills: 'hills', forest: 'forest', pasture: 'pasture', fields: 'fields', mountains: 'mountains', desert: 'desert' };
const RULE_WORD: Record<string, (v: string) => string> = {
  victoryPoints: (v) => `Points to win changed to ${v}`,
  discardLimit: (v) => `Cards you can keep on a 7 changed to ${v}`,
  friendlyRobber: (v) => `Friendly robber turned ${v === 'true' ? 'on' : 'off'}`,
  balancedSixEight: (v) => `Keep 6s and 8s apart turned ${v === 'true' ? 'on' : 'off'}`,
  tradeBetweenNonCurrent: (v) => `Trading off-turn turned ${v === 'true' ? 'on' : 'off'}`,
  gentleStart: (v) => `Gentle start turned ${v === 'true' ? 'on' : 'off'}`,
  bankRatio: (v) => `Bank trades now cost ${v} for 1`,
};

/** "the 6 fields", "the desert" */
export function tileName(h: { terrain: string; number: number | null } | undefined): string {
  if (!h) return '';
  const t = TERRAIN_WORD[h.terrain] ?? h.terrain;
  return h.number ? `the ${h.number} ${t}` : `the ${t}`;
}

/** Turn the engine's log line into friendlier wording. `tile` is where the robber went, when known. */
export function prettyLog(text: string, tile = ''): string {
  let t = text
    .replace(/ — robber!$/, ': the robber is coming!')
    .replace(' — no production', ': nobody got anything')
    .replace(/ has no more roads to place$/, ' had nothing left to do on that step, so it was skipped')
    .replace(/ moved the robber$/, tile ? ` moved the robber to ${tile}` : ' moved the robber')
    .replace('Admin cleared the waiting prompts', 'The host skipped the waiting steps')
    .replace(/^Admin changed house rules: (.+)$/, (_m, list: string) =>
      list.split(', ').map((kv) => {
        const [k, v = ''] = kv.split('=');
        return RULE_WORD[k]?.(v) ?? (k.includes(" ") ? `${k} changed to ${v}` : `Rule ${k} changed to ${v}`);
      }).join('. '));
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
            <ResIcon r={r} alt={LABEL[r]} />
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
