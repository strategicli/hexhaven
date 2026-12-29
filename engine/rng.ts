// Small seeded PRNG (mulberry32). Deterministic across machines.

export type Rng = () => number;

export function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

export function shuffle<T>(rng: Rng, items: readonly T[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Numbers straight from the system's secure random source (Web Crypto: every browser and Node).
 * No seed, so nothing a player sees lets them work out another draw. Never falls back to
 * Math.random: a guessable stream gives away every hidden card.
 */
export function secureRng(): Rng {
  const c = (globalThis as { crypto?: { getRandomValues(a: Uint32Array): Uint32Array } }).crypto;
  if (!c || typeof c.getRandomValues !== 'function') throw new Error('No secure random source on this system');
  const buf = new Uint32Array(16);
  let used = buf.length;
  return () => {
    if (used === buf.length) {
      c.getRandomValues(buf);
      used = 0;
    }
    return buf[used++] / 4294967296;
  };
}

/**
 * Shuffle something players must not see (a deck, a bag). The board stream `rng` is public
 * (it follows from the board seeds), so it is always drawn from, to keep the visible layout
 * of later rule sets in step, and when `secret` is given the result is shuffled again from it.
 */
export function hiddenShuffle<T>(ctx: { rng: Rng; secret?: Rng }, items: readonly T[]): T[] {
  const laid = shuffle(ctx.rng, items);
  return ctx.secret ? shuffle(ctx.secret, laid) : laid;
}

/** A fresh 32-bit number from the secure source (board seeds, which are public once chosen). */
export function randomSeed(): number {
  return Math.floor(secureRng()() * 4294967296);
}
