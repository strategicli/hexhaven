import type { GameEvent } from '../../engine/index.ts';
import type { RoomView } from './api.ts';
import { LABEL, tileName } from './util.tsx';

export interface Toast {
  id: number;
  text: string;
  tone: 'bad' | 'good' | 'info';
}

/**
 * Short pop-ups for what just happened. A stolen card is named only for the thief and the victim (the log
 * the server sends everyone else says "?"); the others just see that a card moved.
 */
export function toastsFor(evs: (GameEvent | undefined)[], view: RoomView, me: number | null): Omit<Toast, 'id'>[] {
  const state = view.state!;
  const name = (s: number) => (s === me ? 'You' : state.players[s]?.name ?? 'Someone');
  const out: Omit<Toast, 'id'>[] = [];
  for (const e of evs) {
    if (!e) continue;
    if (e.type === 'stolen') {
      const card = LABEL[e.card] ?? e.card;
      if (e.victim === me) out.push({ text: `${name(e.seat)} took your ${card}`, tone: 'bad' });
      else if (e.seat === me) out.push({ text: `You took a ${card} from ${name(e.victim)}`, tone: 'good' });
      else out.push({ text: `${name(e.seat)} took a card from ${name(e.victim)}`, tone: 'info' });
    } else if (e.type === 'robberMoved') {
      if (e.seat === me) continue; // I just moved it myself
      const tile = tileName(state.board.hexes.find((h) => h.id === e.hex));
      out.push({ text: `${name(e.seat)} moved the robber to ${tile}`, tone: e.victims.includes(me ?? -1) ? 'bad' : 'info' });
    } else if (e.type === 'turnEnded') {
      if (e.seat === me) continue; // I just pressed that button myself
      out.push({ text: e.next === me ? `${name(e.seat)} ended their turn. You're up!` : `${name(e.seat)} ended their turn`, tone: e.next === me ? 'good' : 'info' });
    }
  }
  return out;
}

export function Toasts({ toasts }: { toasts: Toast[] }) {
  if (!toasts.length) return null;
  return (
    <div class="toasts" role="status" aria-live="polite" data-testid="toasts">
      {toasts.map((t) => (
        <div key={t.id} class={`toast ${t.tone}`} data-testid="toast">{t.text}</div>
      ))}
    </div>
  );
}
