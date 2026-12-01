// Sound and vibration alerts. Tones are made with Web Audio (no files); the dice sound is one small file.
// A mute switch (saved in localStorage) silences both. Phones only allow sound after a first tap, so the
// audio context is unlocked on the first pointer press.

const MUTE_KEY = 'hh:mute';
let ctx: AudioContext | null = null;

export const isMuted = () => localStorage.getItem(MUTE_KEY) === '1';
export const setMuted = (m: boolean) => localStorage.setItem(MUTE_KEY, m ? '1' : '0');

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

if (typeof window !== 'undefined') window.addEventListener('pointerdown', () => audio(), { once: true, capture: true });

export type AlertKind = 'turn' | 'offer' | 'accepted' | 'robber' | 'stolen';

// [frequency Hz, length s] steps, and a vibration pattern in ms.
const TONES: Record<AlertKind, { notes: [number, number][]; vibrate: number[] }> = {
  turn: { notes: [[660, 0.12], [880, 0.2]], vibrate: [120, 60, 220] },
  offer: { notes: [[740, 0.1], [740, 0.1]], vibrate: [80, 60, 80] },
  accepted: { notes: [[523, 0.1], [659, 0.1], [784, 0.18]], vibrate: [60, 40, 60, 40, 160] },
  robber: { notes: [[220, 0.25], [165, 0.3]], vibrate: [300, 100, 300] },
  stolen: { notes: [[196, 0.2], [147, 0.35]], vibrate: [400] },
};

export function alertMe(kind: AlertKind): void {
  if (isMuted()) return;
  const t = TONES[kind];
  try {
    navigator.vibrate?.(t.vibrate);
  } catch {}
  const a = audio();
  if (!a) return;
  let at = a.currentTime + 0.02;
  for (const [freq, len] of t.notes) {
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.25, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + len);
    osc.connect(gain).connect(a.destination);
    osc.start(at);
    osc.stop(at + len + 0.02);
    at += len + 0.03;
  }
}

let diceSound: HTMLAudioElement | null = null;
/** The dice rattle (Kenney, CC0; see THIRD_PARTY_NOTICES.md). */
export function playDice(): void {
  if (isMuted()) return;
  try {
    diceSound ??= new Audio('/sounds/dice-roll.ogg');
    diceSound.currentTime = 0;
    void diceSound.play().catch(() => {});
  } catch {}
}
