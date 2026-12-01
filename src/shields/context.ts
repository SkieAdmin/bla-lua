import type { SeededPrng } from "../core/prng.js";
import { NameGen, type StyleProfile } from "./names.js";

export type Flavor = "roblox" | "generic";

/**
 * Per-build watermark values. They are planted in decoys and bait so a leaked
 * "deobfuscated" copy of the script can be traced back to this build.
 */
export interface Canary {
  /** Visible build id (also printed in the notice). */
  readonly buildId: string;
  /** Hidden values that only appear inside decoys and encoded bait. */
  readonly salt: string;
  readonly apiKey: string;
  readonly sessionTag: string;
}

export function makeCanary(prng: SeededPrng): Canary {
  return {
    buildId: prng.hex(8),
    salt: prng.hex(16),
    apiKey: prng.chars(28),
    sessionTag: prng.chars(4, "ABCDEFGHJKLMNPQRSTUVWXYZ") + "-" + prng.hex(3),
  };
}

export function canaryValues(c: Canary): string[] {
  return [c.buildId, c.salt, c.apiKey, c.sessionTag];
}

export interface DecoyContext {
  readonly prng: SeededPrng;
  readonly flavor: Flavor;
  readonly canary: Canary;
  readonly domain: string;
  /** Fresh mimic-style name generator for one decoy. */
  names(): NameGen;
}

export function makeContext(
  prng: SeededPrng,
  flavor: Flavor,
  canary: Canary,
  domain: string,
  style: StyleProfile,
): DecoyContext {
  let n = 0;
  return {
    prng,
    flavor,
    canary,
    domain,
    names: () => new NameGen(style, prng.derive(`names:${n++}`)),
  };
}

const DOMAIN_A = ["auth", "edge", "license", "session", "telemetry", "gateway", "sync", "keys", "relay", "api"];
const DOMAIN_B = ["core", "svc", "prod", "gw", "hub", "cluster", "node", "west", "main", "cdn"];

/**
 * Decoy hostnames use the reserved `.internal` TLD (never publicly resolvable),
 * unless the author passes a domain they own.
 */
export function decoyDomain(prng: SeededPrng, override?: string): string {
  if (override) return override;
  return `${prng.pick(DOMAIN_A)}-${prng.pick(DOMAIN_B)}.internal`;
}
