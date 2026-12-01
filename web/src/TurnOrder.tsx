// The roll for turn order: every player's dice, then the order they will play in.

import type { Command, GameState } from '../../engine/index.ts';
import { Dice } from './Dice.tsx';
import { Icon } from './icons.tsx';
import { Err, useRun } from './util.tsx';

export function TurnOrder({ state, me, admin, nameOf, send }: { state: GameState; me: number | null; admin: boolean; nameOf: (s: number) => string; send: (c: Command) => Promise<void> }) {
  const r = state.orderRoll;
  const [run, err] = useRun();
  if (!r) return null;
  const started = state.setup === null || state.setup.step > 0 || !!state.setup.vertex;
  if (r.fin && started) return null; // the first piece is down: the order now lives in the players strip
  const myRoll = !r.fin && me !== null && r.todo[0] === me;
  const canAgain = r.fin && admin && !!state.rules.orderReroll;
  const seats = r.fin ? r.done : state.players.map((p) => p.seat);
  const total = (s: number) => (r.rolls[s] ? r.rolls[s][0] + r.rolls[s][1] : 0);
  const tied = !r.fin && r.round > 1;
  return (
    <div class="box turn-order" data-testid="turn-order">
      <h3><Icon name="dice-five" /> {r.fin ? 'Turn order' : 'Roll for turn order'}</h3>
      <ol class="order-list">
        {seats.map((s, i) => {
          const rolled = !!r.rolls[s];
          const waiting = !r.fin && r.todo.includes(s);
          return (
            <li key={s} class={`${r.fin ? 'done' : ''} ${!r.fin && r.todo[0] === s ? 'now' : ''}`} data-testid={`order-${s}`}>
              {r.fin && <b class="ord">{i + 1}</b>}
              <span class="swatch" style={{ background: state.players[s].color }} />
              <span class="grow">{nameOf(s)}</span>
              {rolled && !waiting ? (
                <span class="roll"><Dice dice={r.rolls[s]} rollKey={`o${s}:${r.round}:${r.rolls[s]}`} size={24} total={total(s)} /></span>
              ) : (
                <span class="muted small">{waiting ? (r.todo[0] === s ? 'rolling…' : 'waiting') : ''}</span>
              )}
            </li>
          );
        })}
      </ol>
      {tied && <p class="small muted" data-testid="order-tie">A tie! Tied players roll again.</p>}
      {r.fin && <p class="small">{nameOf(r.done[0])} goes first. Order of play is set.</p>}
      {r.fin && r.tb && new Set(r.done.map(total)).size < r.done.length && <p class="small muted" data-testid="order-tie-settled">Equal rolls were settled by a coin toss.</p>}
      {myRoll && (
        <button class="primary big" data-testid="order-roll" onClick={() => run(() => send({ type: 'rollOrder' }))}>
          <Icon name="dice-five" size={24} /> Roll for turn order
        </button>
      )}
      {canAgain && (
        <button data-testid="order-reroll" onClick={() => run(() => send({ type: 'rerollOrder' }))}>
          <Icon name="swap" /> Roll again for everyone
        </button>
      )}
      <Err text={err} />
    </div>
  );
}
