import { useLayoutEffect, useRef } from 'preact/hooks';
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

/** Pop-ups sit just under the status line (over the top edge of the board), so the player names and the status stay readable. Tap one to dismiss it. */
export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const status = document.querySelector('[data-testid="status"]');
    if (ref.current && status) ref.current.style.top = `${Math.round(status.getBoundingClientRect().bottom) + 4}px`;
  }, [toasts]);
  if (!toasts.length) return null;
  return (
    <div class="toasts" role="status" aria-live="polite" data-testid="toasts" ref={ref}>
      {toasts.map((t) => (
        <button key={t.id} type="button" class={`toast ${t.tone}`} data-testid="toast" aria-label={`${t.text} (tap to dismiss)`} onClick={() => onDismiss(t.id)}>{t.text}</button>
      ))}
    </div>
  );
}
