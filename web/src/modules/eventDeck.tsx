// UI for Fortune Deck (eventDeck). API: web/src/modules/api.ts. Also hosts the small
// "pick a resource" prompt box that Consolation Prize and Underdog Coin reuse.

import '../../../engine/index.ts'; // first, so the engine finishes loading before its module files
import type { Command, ModPending } from '../../../engine/index.ts';
import { EVENT_NAMES } from '../../../engine/modules/eventDeck/index.ts';
import type { ComponentChildren } from 'preact';
import { CardName, Err, useRun } from '../util.tsx';
import type { ViewProps, WebModule } from './api.ts';

const card = (k: unknown) => <CardName r={k as string} />;

function label(cmd: Command): ComponentChildren {
  const c = cmd as Record<string, unknown>;
  if (c.type === 'eventDeck.swap') return c.give ? <>Swap {card(c.give)} for {card(c.take)}</> : 'Keep my hand';
  if ('resource' in c) return c.resource ? card(c.resource) : 'No thanks';
  return card(c.card);
}

/** One button per legal answer to a prompt of mine. Shared by the three catch-up rule sets. */
export function PromptBox({ view, pending, title, hint }: { view: ViewProps; pending: ModPending; title: string; hint: string }) {
  const [run, err] = useRun();
  return (
    <div class="box" data-testid={`prompt-${pending.kind}`}>
      <h3>{title}</h3>
      <p class="small">{hint}</p>
      <div class="chips">
        {view.legal.filter((c) => c.type === pending.kind).map((c, i) => (
          <button key={i} class="chip" data-testid={`pick-${i}`} onClick={() => run(() => view.send(c))}>{label(c)}</button>
        ))}
      </div>
      <Err text={err} />
    </div>
  );
}

const TEXT: Record<string, [string, string]> = {
  'eventDeck.pick': ['Fortune card: take a resource', 'Take 1 resource from the bank, or pass.'],
  'eventDeck.discard': ['Lean Winter: give up a card', 'You have more than 5 cards. Pick 1 to discard.'],
  'eventDeck.swap': ['Wandering Peddler', 'Swap 1 of your cards for a resource of your choice, or keep your hand.'],
};

function Prompt(p: ViewProps & { pending: ModPending }) {
  const [title, hint] = TEXT[p.pending.kind] ?? ['Fortune card', ''];
  return <PromptBox view={p} pending={p.pending} title={title} hint={hint} />;
}

function Card({ state }: ViewProps) {
  const d = state.ext.eventDeck as { order: number[]; idx: number; last: { w: number; r: number; event?: string } | null; tremor: boolean; market: boolean } | undefined;
  if (!d) return null;
  return (
    <div class="eventDeck-card small" data-testid="fortune-card">
      <span>🎴 Fortune Deck: {d.order.length - d.idx} cards left</span>
      {d.last && <span> · This roll: {d.last.w} + {d.last.r}{d.last.event ? ` (${EVENT_NAMES[d.last.event]})` : ''}</span>}
      {d.tremor && <span> · No roads this turn</span>}
      {d.market && <span> · Bank trades cost 1 less this turn</span>}
    </div>
  );
}

export const eventDeck: WebModule = {
  id: 'eventDeck',
  handExtra: Card,
  panel: Card,
  prompt: Prompt,
  promptText: (p, mine, who) => (mine ? (TEXT[p.kind]?.[1] ?? 'Your move') : `Waiting for ${who} (Fortune card)`),
};
