// UI for Helping Hands (helpers). API: web/src/modules/api.ts.
// Cards tab panel: my helper with its power, and the open display to swap with.
// Marlow's road move is board-based, so it is a Build tab item (tap the road, then the new spot).

import '../../../engine/index.ts'; // first, so the engine finishes loading before its module files
import type { Command, GameState, ModPending } from '../../../engine/index.ts';
import { HELPER_INFO, eligible, hs } from '../../../engine/modules/helpers/index.ts';
import type { ComponentChildren } from 'preact';
import { CardName, Err, useRun } from '../util.tsx';
import type { ViewProps, WebModule } from './api.ts';

const card = (k: unknown) => <CardName r={k as string} />;
const nameOf = (id: string | null | undefined) => (id ? HELPER_INFO[id]?.name ?? id : 'no helper');

function useLabel(cmd: Command): ComponentChildren {
  const c = cmd as Record<string, unknown>;
  if (c.give) return <>2 {card(c.give)} for 1 {card(c.resource)}</>;
  if (c.target !== undefined) return 'Take a card from a richer player';
  if (c.drop) return <>Drop {card(c.drop)} from the next build</>;
  if (c.resource) return <>Take {card(c.resource)}</>;
  return 'Use it';
}

function Panel(view: ViewProps) {
  const { state, me, legal, send } = view;
  const [run, err] = useRun();
  const h = state.ext.helpers ? hs(state) : null;
  if (!h?.dealt) return null;
  const mine = h.held[me];
  const ok = eligible(state, me);
  const uses = legal.filter((c) => c.type === 'helpers.use' && !(c as Record<string, unknown>).from && !(c as Record<string, unknown>).hex);
  const swaps = legal.filter((c) => c.type === 'helpers.swap');
  const give = legal.find((c) => c.type === 'helpers.give');
  const status = h.used[me] ? 'Used this round' : ok ? 'Ready' : 'Resting: you are too far ahead to use it';
  return (
    <section class="box helpers-panel" data-testid="helpers-panel">
      <h3>Helping Hands</h3>
      <p><strong>{nameOf(mine)}</strong>{mine ? ` (${status})` : ''}</p>
      {mine && <p class="small">{HELPER_INFO[mine].text}</p>}
      {mine === 'marlow' && !h.used[me] && ok && <p class="small">To move a road, open Build and pick Move a road.</p>}
      <div class="chips">
        {uses.map((c, i) => <button key={i} class="chip" data-testid={`helper-use-${i}`} onClick={() => run(() => send(c))}>{useLabel(c)}</button>)}
        {give && <button class="chip" data-testid="helper-give" onClick={() => run(() => send(give))}>Hand it back</button>}
      </div>
      <h4>In the display</h4>
      <ul class="helpers-display">
        {h.display.map((id) => {
          const take = swaps.find((c) => (c as Record<string, unknown>).take === id);
          return (
            <li key={id}>
              <strong>{nameOf(id)}</strong>: {HELPER_INFO[id].text}{' '}
              {take && <button class="chip" data-testid={`helper-take-${id}`} onClick={() => run(() => send(take))}>{mine ? 'Swap for this' : 'Take'}</button>}
            </li>
          );
        })}
      </ul>
      <Err text={err} />
      <style>{`.helpers-display{list-style:none;padding:0;margin:0}.helpers-display li{margin:.35rem 0}`}</style>
    </section>
  );
}

function Guard({ state, legal, send, pending }: ViewProps & { pending: ModPending }) {
  const [run, err] = useRun();
  const pass = legal.find((c) => c.type === 'helpers.pass');
  return (
    <div class="box" data-testid="prompt-helpers-guard">
      <h3>Juno the Guard</h3>
      <p class="small">The robber landed on your home. Tap another tile on the board to move it there, or let it stay.</p>
      {pass && <button class="chip" data-testid="helper-pass" onClick={() => run(() => send(pass))}>Let it stay</button>}
      <Err text={err} />
      <span hidden>{state.seq}{String(pending.seat)}</span>
    </div>
  );
}

function Badge({ state, seat }: { state: GameState; seat: number }) {
  const h = state.ext.helpers ? hs(state) : null;
  const id = h?.dealt ? h.held[seat] : null;
  if (!id) return null;
  const state_ = h!.used[seat] ? 'used' : eligible(state, seat) ? 'ready' : 'resting';
  return <span class="small" title={HELPER_INFO[id].text}> 🤝 {nameOf(id)} ({state_})</span>;
}

export const helpers: WebModule = {
  id: 'helpers',
  panel: Panel,
  prompt: Guard,
  promptText: (_p, mine, who) => (mine ? 'Juno the Guard: move the robber away, or let it stay' : `Waiting for ${who} to react with a helper`),
  playerBadges: Badge,
  buildItems: (state, me) => {
    const h = state.ext.helpers ? hs(state) : null;
    return h?.dealt && h.held[me] === 'marlow' && !h.used[me] && eligible(state, me)
      ? [{ key: 'helpers.marlow', label: 'Move a road (Marlow)', icon: 'road-horizon' as const, commands: ['helpers.use'] }]
      : [];
  },
};
