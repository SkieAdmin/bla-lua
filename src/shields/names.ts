/**
 * Identifier generation for decoys.
 *
 * Decoys borrow the naming style of the code they are injected into, so an LLM
 * cannot separate injected code from real code by how its names look.
 */
import type { Token } from "../core/lexer.js";
import { KEYWORDS } from "../core/lexer.js";
import type { SeededPrng } from "../core/prng.js";

export type NameStyle = "confusable" | "hex" | "short" | "numbered" | "readable";

/** Names a decoy must never shadow or declare (standard library, Roblox globals, contextual keywords). */
export const RESERVED: ReadonlySet<string> = new Set([
  ...KEYWORDS, "goto", "continue", "type", "export", "self",
  "_G", "_ENV", "_VERSION", "assert", "collectgarbage", "dofile", "error", "getfenv",
  "getmetatable", "ipairs", "load", "loadfile", "loadstring", "module", "next", "pairs",
  "pcall", "print", "rawequal", "rawget", "rawlen", "rawset", "require", "select",
  "setfenv", "setmetatable", "tonumber", "tostring", "unpack", "xpcall", "bit", "bit32",
  "coroutine", "debug", "io", "math", "os", "package", "string", "table", "utf8", "jit",
  "game", "workspace", "Workspace", "script", "plugin", "shared", "Instance", "Enum",
  "Vector3", "Vector2", "CFrame", "Color3", "UDim2", "UDim", "task", "wait", "spawn",
  "delay", "tick", "time", "typeof", "warn", "Ray", "Region3", "BrickColor", "TweenInfo",
  "NumberRange", "NumberSequence", "ColorSequence", "Rect", "Random", "DateTime", "buffer",
  "elapsedTime", "settings", "UserSettings", "newproxy", "gcinfo", "stats",
]);

function classify(name: string): NameStyle | null {
  if (/^[lI1_]{4,}$/.test(name) && /[lI]/.test(name)) return "confusable";
  if (/^[O0_]{4,}$/.test(name) && /O/.test(name)) return "confusable";
  if (/^_?0x[0-9a-fA-F]+$/.test(name) || /^_0x/.test(name)) return "hex";
  if (/^[A-Za-z_]{1,3}\d{1,6}_?$/.test(name)) return "numbered";
  if (name.length <= 2) return "short";
  if (/^[a-z]+(?:[A-Z][a-z]*)*$/.test(name) || /^[a-z]+(?:_[a-z]+)+$/.test(name)) return "readable";
  return null;
}

export interface StyleProfile {
  readonly style: NameStyle;
  /** Common prefix for the `numbered` style (`v`, `L_`, ...). */
  readonly prefix: string;
  readonly confusableAlphabet: string;
  readonly sampleSize: number;
}

/** Detect the dominant naming style among local identifiers of the input. */
export function detectNameStyle(tokens: readonly Token[]): StyleProfile {
  const counts = new Map<NameStyle, number>();
  const prefixes = new Map<string, number>();
  const seen = new Set<string>();
  let usesO = false;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "name" || RESERVED.has(t.text) || seen.has(t.text)) continue;
    const prev = tokens[k - 1];
    if (prev && (prev.text === "." || prev.text === ":")) continue; // field names
    seen.add(t.text);
    const style = classify(t.text);
    if (!style) continue;
    counts.set(style, (counts.get(style) ?? 0) + 1);
    if (style === "numbered") {
      const p = /^([A-Za-z_]+?)_?\d/.exec(t.text)?.[1] ?? "v";
      prefixes.set(p, (prefixes.get(p) ?? 0) + 1);
    }
    if (style === "confusable" && /O/.test(t.text)) usesO = true;
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  let style: NameStyle = "readable";
  let best = 0;
  for (const [s, n] of counts) {
    if (n > best) {
      best = n;
      style = s;
    }
  }
  if (total < 4) style = "readable";
  const prefix = [...prefixes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "v";
  return { style, prefix, confusableAlphabet: usesO ? "O0" : "lI", sampleSize: seen.size };
}

const WORDS_A = [
  "session", "payload", "cursor", "buffer", "state", "handler", "digest", "nonce", "token",
  "slot", "frame", "chunk", "stream", "cache", "index", "queue", "entry", "node", "packet",
  "signal", "bucket", "seed", "mask", "offset", "cipher", "ledger", "proto", "upvalue",
  "register", "opcode", "const", "pool", "vault", "lease", "ticket", "ward", "anchor",
];
const WORDS_B = [
  "Map", "List", "Key", "Ptr", "Ref", "Count", "Size", "Mask", "Table", "Store", "Bits",
  "Block", "Id", "Hash", "Salt", "Flags", "Cache", "Index", "Tag", "Seq", "Base", "Step",
];

export class NameGen {
  readonly #used = new Set<string>();

  constructor(
    readonly profile: StyleProfile,
    readonly prng: SeededPrng,
    reserved: Iterable<string> = [],
  ) {
    for (const r of reserved) this.#used.add(r);
  }

  /** A fresh identifier. `hint` shapes readable names (`decode` → `decodeBlock`). */
  next(hint?: string): string {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const name = this.#candidate(hint, attempt);
      if (!RESERVED.has(name) && !this.#used.has(name)) {
        this.#used.add(name);
        return name;
      }
    }
    throw new Error("name generator exhausted");
  }

  #candidate(hint: string | undefined, attempt: number): string {
    const p = this.prng;
    switch (this.profile.style) {
      case "confusable": {
        const [a, b] = this.profile.confusableAlphabet === "O0" ? ["O", "0"] : ["l", "I"];
        let s = p.pick([a, b]);
        const len = p.int(7, 14) + Math.floor(attempt / 50);
        while (s.length < len) s += p.pick([a, b, a, b, a === "l" ? "1" : "0"]);
        return s;
      }
      case "hex":
        return "_0x" + p.hex(2 + Math.floor(attempt / 100) + p.int(0, 1)).slice(0, 4 + p.int(0, 2));
      case "numbered":
        return this.profile.prefix + p.int(1, 9999 + attempt * 100);
      case "short": {
        const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
        const len = attempt < 20 ? p.int(1, 2) : 3;
        let s = alpha[p.int(0, alpha.length - 1)]!;
        while (s.length < len) s += (alpha + "_0123456789")[p.int(0, alpha.length + 10)];
        return s;
      }
      default: {
        const base = hint ?? p.pick(WORDS_A);
        const name = base + p.pick(WORDS_B);
        return attempt < 5 ? name : name + attempt;
      }
    }
  }
}

/** Readable names, for bait payloads that should look like recovered original source. */
export function readableNames(prng: SeededPrng): NameGen {
  return new NameGen({ style: "readable", prefix: "v", confusableAlphabet: "lI", sampleSize: 0 }, prng);
}
