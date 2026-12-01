import { createHash, createHmac, randomBytes } from "node:crypto";

/** A fresh random seed, used when the caller does not ask for a reproducible build. */
export function randomSeed(): string {
  return randomBytes(12).toString("hex");
}

/**
 * Deterministic PRNG (Mulberry32 keyed by SHA-256 of the seed) so a build is
 * fully reproducible from its seed, while different seeds give unrelated
 * output. Ported from upstream BLA.
 */
export class SeededPrng {
  #state: number;
  readonly seed: string;

  constructor(seed: string | number) {
    this.seed = String(seed);
    const digest = createHash("sha256").update(this.seed).digest();
    this.#state = (digest.readUInt32LE(0) ^ digest.readUInt32LE(4) ^ 0x9e3779b9) >>> 0;
    if (this.#state === 0) this.#state = 0x6d2b79f5;
  }

  /** Independent substream keyed by `label`; drawing from it does not advance this one. */
  derive(label: string): SeededPrng {
    return new SeededPrng(createHmac("sha256", this.seed).update(label, "utf8").digest("hex"));
  }

  nextUint32(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }

  /** Uniform integer in [min, max]. */
  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + (this.nextUint32() % (max - min + 1));
  }

  chance(p: number): boolean {
    return this.nextUint32() / 0x1_0000_0000 < p;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error("pick from empty list");
    return items[this.int(0, items.length - 1)]!;
  }

  shuffle<T>(items: readonly T[]): T[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  }

  hex(bytes: number): string {
    let s = "";
    for (let i = 0; i < bytes; i++) s += this.int(0, 255).toString(16).padStart(2, "0");
    return s;
  }

  /** Random string over `alphabet`. */
  chars(length: number, alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"): string {
    let s = "";
    for (let i = 0; i < length; i++) s += alphabet[this.int(0, alphabet.length - 1)];
    return s;
  }
}
