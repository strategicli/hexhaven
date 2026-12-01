// Lobby board preview with shuffle buttons. The board is built from the room's board seeds, exactly as it
// will be when the game starts; a shuffle just draws new seeds on the server (host, or anyone if allowed).

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { apply, createGameEvent, type GameState } from '../../engine/index.ts';
import { api, type RoomView } from './api.ts';
import { Board } from './Board.tsx';
import { Icon } from './icons.tsx';
import { Err, useRun } from './util.tsx';

const BUTTONS = [
  ['tiles', 'Shuffle tiles'],
  ['numbers', 'Shuffle numbers'],
  ['ports', 'Shuffle harbors'],
  ['all', 'Shuffle all'],
] as const;

export function BoardPreview({ room, code, isAdmin, onChanged }: { room: RoomView; code: string; isAdmin: boolean; onChanged?: () => Promise<void> | void }) {
  const [run, err] = useRun();
  const seeds = room.rules.boardSeeds;
  const key = JSON.stringify([seeds, room.rules.modules, room.rules.scenario, room.rules.balancedSixEight, room.rules.classicHarbors56, Math.max(3, room.seats.length)]);
  const state = useMemo<GameState | null>(() => {
    if (!seeds && !room.rules.scenario) return null;
    try {
      const ev = createGameEvent({ players: Array.from({ length: Math.max(3, room.seats.length) }, (_, i) => ({ name: `P${i + 1}` })), rules: room.rules });
      return apply(null, ev);
    } catch {
      return null;
    }
  }, [key]);
  // A short shake whenever the board changes after it is first shown.
  const first = useRef(key);
  const [shaking, setShaking] = useState(false);
  useEffect(() => {
    if (first.current === key) return;
    first.current = key;
    setShaking(true);
    const t = window.setTimeout(() => setShaking(false), 700);
    return () => clearTimeout(t);
  }, [key]);
  const canShuffle = (isAdmin || !!room.rules.anyoneShuffle) && !room.rules.scenario;
  if (!state && !canShuffle) return null;
  return (
    <div class="box board-preview" data-testid="board-preview">
      <h3><Icon name="path" /> The board</h3>
      {state && (
        <div class={`preview-frame ${shaking ? 'shuffling' : ''}`} data-testid="preview-board" data-shuffling={shaking ? '1' : '0'}>
          <Board state={state} />
        </div>
      )}
      {canShuffle && (
        <div class="chips">
          {BUTTONS.map(([what, label]) => (
            <button key={what} class="chip" data-testid={`shuffle-${what}`} onClick={() => run(async () => { await api.shuffle(code, what); await onChanged?.(); })}>
              <Icon name="swap" size={18} /> {label}
            </button>
          ))}
        </div>
      )}
      {!canShuffle && !room.rules.scenario && <p class="muted small">Only the host can shuffle the board.</p>}
      <Err text={err} />
    </div>
  );
}
