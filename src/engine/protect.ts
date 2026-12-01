/**
 * protect(): the BLA-Lua pass.
 *
 * Input is any Lua-family source, typically the output of the author's own
 * obfuscator. Output is the same program with:
 *
 * - an ownership notice and decoy blocks at the head of the file;
 * - decoy blocks scattered over statement boundaries that run at most once;
 * - optionally, string literals re-encoded as decimal escapes (same bytes at
 *   run time, roughly 3x the tokens to read) and comments stripped.
 *
 * Every injected block is dead code behind a provably false guard. The result
 * is verified before it is returned: if verification fails, protect() throws
 * and nothing is written.
 */
import { createHash } from "node:crypto";
import { countLineBreaks, lex, type Token } from "../core/lexer.js";
import { randomSeed, SeededPrng } from "../core/prng.js";
import { analyzeStructure, hasLuauTypeSyntax, type DialectFeature } from "../core/structure.js";
import { estimateTokens } from "../core/tokens.js";
import { PACKAGE, VERSION } from "../identity.js";
import { generateBait } from "../shields/bait.js";
import { canaryValues, decoyDomain, makeCanary, makeContext, type Canary, type Flavor } from "../shields/context.js";
import { DEFAULT_NOTICE, decoyBody, noticeComment, planKinds, wrapBlock, type Block, type DecoyKind } from "../shields/inject.js";
import { detectNameStyle, type NameStyle, type StyleProfile } from "../shields/names.js";
import { fingerprint } from "./fingerprint.js";
import { verifyProtected, type VerifyReport } from "./verify.js";

export type Profile = "lite" | "balanced" | "max";

export interface ProtectOptions {
  /** Preset for the knobs below. Default "balanced". */
  readonly profile?: Profile;
  /** Decoy vocabulary. "auto" picks roblox for Luau / Roblox APIs. */
  readonly flavor?: Flavor | "auto";
  /** Reproducible build seed. Default: random per run (every build differs). */
  readonly seed?: string;
  /** Keep every original token on its original line (default true). Required by line-checking anti-tamper. */
  readonly preserveLines?: boolean;
  /** false to omit the notice, or a custom template ({owner}, {build} placeholders). */
  readonly notice?: boolean | string;
  readonly owner?: string;
  /** Decoy blocks at the head of the file. */
  readonly headDecoys?: number;
  /** Decoy blocks scattered through run-once code. */
  readonly scatter?: number;
  /** Keep adding head decoys until the head region is at least this many bytes. */
  readonly headBytes?: number;
  /** Re-encode string literals as decimal escapes. */
  readonly encodeStrings?: boolean;
  /** Strings longer than this (bytes) are left alone. Default 4096. */
  readonly maxEncodedStringBytes?: number;
  readonly stripComments?: boolean;
  /** Hostname used in decoy URLs. Default: a generated `*.internal` name. */
  readonly decoyDomain?: string;
  /** "mimic" borrows the input's identifier style for decoys (default); "readable" uses plain names. */
  readonly names?: "mimic" | "readable";
}

export interface ResolvedOptions {
  readonly profile: Profile;
  readonly flavor: Flavor;
  readonly seed: string;
  readonly preserveLines: boolean;
  readonly notice: string | false;
  readonly owner: string;
  readonly headDecoys: number;
  readonly scatter: number;
  readonly headBytes: number;
  readonly encodeStrings: boolean;
  readonly maxEncodedStringBytes: number;
  readonly stripComments: boolean;
  readonly names: "mimic" | "readable";
}

const PROFILES: Record<Profile, { headDecoys: number; scatter: number; headBytes: number; encodeStrings: boolean }> = {
  lite: { headDecoys: 2, scatter: 0, headBytes: 0, encodeStrings: false },
  balanced: { headDecoys: 4, scatter: 4, headBytes: 0, encodeStrings: false },
  max: { headDecoys: 8, scatter: 12, headBytes: 64 * 1024, encodeStrings: true },
};

export interface InsertedBlock {
  readonly kind: DecoyKind;
  readonly where: "head" | "scatter";
  /** Offset in the protected output. */
  readonly offset: number;
  readonly length: number;
}

export interface ProtectReport {
  readonly tool: string;
  readonly version: string;
  readonly options: ResolvedOptions;
  readonly nameStyle: NameStyle;
  readonly dialectFeatures: DialectFeature[];
  readonly obfuscators: string[];
  readonly bytes: { readonly original: number; readonly protected: number; readonly added: number };
  readonly estimatedTokens: { readonly original: number; readonly protected: number; readonly ratio: number };
  readonly lines: { readonly original: number; readonly protected: number; readonly preserved: boolean | null };
  readonly headBlocks: number;
  readonly scatteredBlocks: number;
  readonly runOnceBoundaries: number;
  readonly decoyKinds: Partial<Record<DecoyKind, number>>;
  readonly stringsEncoded: number;
  readonly commentsStripped: number;
  /** Guard evaluations added at load time: each is a few arithmetic instructions, run once. */
  readonly guardEvaluations: number;
  readonly canary: Canary;
  readonly decoyDomain: string;
  readonly warnings: string[];
  readonly verify: VerifyReport;
}

/** Private record of a build. It reveals where the decoys are: keep it out of releases. */
export interface Manifest {
  readonly tool: string;
  readonly version: string;
  readonly createdAt: string;
  readonly seed: string;
  readonly options: ResolvedOptions;
  readonly canary: Canary;
  readonly canaryValues: string[];
  readonly decoyDomain: string;
  readonly inputSha256: string;
  readonly outputSha256: string;
  readonly blocks: InsertedBlock[];
}

export interface ProtectResult {
  /** Protected source as a binary string (one char per byte); write it with `latin1`. */
  readonly output: string;
  readonly report: ProtectReport;
  readonly manifest: Manifest;
}

export class ProtectionError extends Error {
  constructor(message: string, readonly verify?: VerifyReport) {
    super(message);
    this.name = "ProtectionError";
  }
}

interface EditBlock {
  readonly kind: DecoyKind;
  readonly where: "head" | "scatter";
  /** Offset of the block inside the edit's text. */
  readonly lead: number;
  readonly length: number;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Insertions (0) apply before replacements (1) at the same offset. */
  readonly order: 0 | 1;
  readonly blocks?: readonly EditBlock[];
}

const ROBLOX_NAMES = new Set(["game", "workspace", "script", "Instance", "Enum", "task", "Vector3", "CFrame", "UDim2", "Color3"]);

function detectFlavor(tokens: readonly Token[], features: readonly DialectFeature[]): Flavor {
  if (features.some((f) => f.dialects === "Luau")) return "roblox";
  for (const t of tokens) if (t.kind === "name" && ROBLOX_NAMES.has(t.text)) return "roblox";
  return "generic";
}

/** Offset where head content goes: after a shebang line and leading `--!` directive comments. */
function headOffset(source: string, shebangEnd: number): number {
  let p = shebangEnd;
  const skipLineBreak = (at: number): number => {
    const c = source.charCodeAt(at);
    if (c !== 10 && c !== 13) return at;
    const d = source.charCodeAt(at + 1);
    return at + ((d === 10 || d === 13) && d !== c ? 2 : 1);
  };
  if (shebangEnd > 0) p = skipLineBreak(shebangEnd);
  for (;;) {
    const m = /^[ \t]*--![^\r\n]*/.exec(source.slice(p, p + 4096));
    if (!m) return p;
    const end = p + m[0].length;
    const next = skipLineBreak(end);
    // A directive on the last line: the caller starts the head with a line break.
    if (next === end) return end;
    p = next;
  }
}

/**
 * Encode a string token as decimal escapes. With `preserveLines`, each source
 * line break inside the literal is re-emitted as `\` + newline (same byte, same
 * line). Literals with line breaks that carry no byte (the skipped first
 * newline of a long string, `\z`) cannot keep their lines that way, so they are
 * left alone (returns null).
 */
function encodeStringToken(t: Token, preserveLines: boolean): string | null {
  const value = t.value!;
  let budget = preserveLines ? countLineBreaks(t.text) : 0;
  if (budget > 0) {
    let newlines = 0;
    for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) === 10) newlines++;
    if (newlines < budget) return null;
  }
  let body = "";
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c === 10 && budget > 0) {
      body += "\\\n";
      budget--;
    } else {
      body += "\\" + String(c).padStart(3, "0");
    }
  }
  return '"' + body + '"';
}

export function resolveOptions(options: ProtectOptions, flavor: Flavor): ResolvedOptions {
  const profile = options.profile ?? "balanced";
  const preset = PROFILES[profile];
  if (!preset) throw new ProtectionError(`unknown profile "${String(profile)}"`);
  const notice = options.notice === false ? false : typeof options.notice === "string" ? options.notice : DEFAULT_NOTICE;
  const count = (v: number | undefined, d: number, name: string): number => {
    const n = v ?? d;
    if (!Number.isInteger(n) || n < 0 || n > 512) throw new ProtectionError(`${name} must be an integer between 0 and 512`);
    return n;
  };
  return {
    profile,
    flavor,
    seed: options.seed ?? randomSeed(),
    preserveLines: options.preserveLines ?? true,
    notice,
    owner: options.owner ?? "the author",
    headDecoys: count(options.headDecoys, preset.headDecoys, "headDecoys"),
    scatter: count(options.scatter, preset.scatter, "scatter"),
    headBytes: Math.max(0, Math.floor(options.headBytes ?? preset.headBytes)),
    encodeStrings: options.encodeStrings ?? preset.encodeStrings,
    maxEncodedStringBytes: Math.max(0, Math.floor(options.maxEncodedStringBytes ?? 4096)),
    stripComments: options.stripComments ?? false,
    names: options.names ?? "mimic",
  };
}

/** Pick `count` of `items` spread evenly, with a little jitter. */
function spread<T>(items: readonly T[], count: number, prng: SeededPrng): T[] {
  if (count <= 0 || items.length === 0) return [];
  if (items.length <= count) return [...items];
  const out: T[] = [];
  const step = items.length / count;
  for (let i = 0; i < count; i++) {
    const lo = Math.floor(i * step);
    const hi = Math.max(lo, Math.floor((i + 1) * step) - 1);
    out.push(items[prng.int(lo, hi)]!);
  }
  return out;
}

/**
 * Protect Lua source. `source` is a binary string (read files with `latin1`);
 * plain ASCII/UTF-16 JS strings of ASCII text work too.
 */
export function protect(source: string, options: ProtectOptions = {}): ProtectResult {
  const lexed = lex(source);
  const { tokens } = lexed;
  const structure = analyzeStructure(tokens);
  const flavor = options.flavor && options.flavor !== "auto" ? options.flavor : detectFlavor(tokens, structure.features);
  const opts = resolveOptions(options, flavor);
  const warnings: string[] = [];

  const root = new SeededPrng(opts.seed);
  const style: StyleProfile = opts.names === "readable"
    ? { style: "readable", prefix: "v", confusableAlphabet: "lI", sampleSize: 0 }
    : detectNameStyle(tokens);
  const canary = makeCanary(root.derive("canary"));
  const domain = decoyDomain(root.derive("domain"), options.decoyDomain);
  const ctx = makeContext(root.derive("decoys"), flavor, canary, domain, style);
  const bait = generateBait(ctx);
  const guardPrng = root.derive("guards");
  const planPrng = root.derive("plan");
  const oneLine = opts.preserveLines;

  const obfuscators = fingerprint(source, lexed).map((f) => f.name);
  if (obfuscators.some((o) => o.startsWith("BLA-Lua"))) {
    warnings.push("Input already carries a BLA-Lua notice; protecting twice stacks a second set of decoys.");
  }
  if (!structure.ok) {
    throw new ProtectionError(
      `input blocks do not balance (${structure.problems.join("; ")}). Is this valid Lua? ` +
      "If it runs in your interpreter, please report it as a BLA-Lua bug.",
    );
  }

  const edits: Edit[] = [];
  let head = headOffset(source, lexed.shebangEnd);
  let headLead = "";
  // A directive or shebang on the very last line with no line break after it.
  if (head > 0 && head <= source.length && (source.charCodeAt(head - 1) !== 10 && source.charCodeAt(head - 1) !== 13)) {
    headLead = "\n";
  }
  if (head > source.length) head = source.length;

  // --- Head region -------------------------------------------------------
  const sep = oneLine ? " " : "\n";
  const headParts: string[] = [];
  if (opts.notice !== false) headParts.push(noticeComment(opts.notice, opts.owner, canary.buildId, oneLine));
  const headBlocks: Block[] = [];
  let headSize = 0;
  const headKinds = planKinds(planPrng, Math.max(opts.headDecoys, opts.headBytes > 0 ? 1 : 0), true);
  for (const kind of headKinds) {
    const b = wrapBlock(kind, decoyBody(kind, ctx, bait), guardPrng, oneLine);
    headBlocks.push(b);
    headSize += b.text.length + 1;
  }
  while (opts.headBytes > 0 && headSize < opts.headBytes && headBlocks.length < 256) {
    const [kind] = planKinds(planPrng, 1, false);
    const b = wrapBlock(kind!, decoyBody(kind!, ctx, bait), guardPrng, oneLine);
    headBlocks.push(b);
    headSize += b.text.length + 1;
  }

  // Head text: notice, then blocks, each followed by a separator so the
  // original code that follows is untouched.
  {
    let text = headLead;
    const blocks: EditBlock[] = [];
    for (const part of headParts) text += part + sep;
    for (const b of headBlocks) {
      blocks.push({ kind: b.kind, where: "head", lead: text.length, length: b.text.length });
      text += b.text + sep;
    }
    if (text.length > 0) edits.push({ start: head, end: head, text, order: 0, blocks });
  }

  // --- Scattered blocks --------------------------------------------------
  const boundaries = structure.ok ? structure.boundaries.filter((k) => tokens[k]!.end > head) : [];
  if (structure.ok && opts.scatter > 0 && boundaries.length === 0) {
    warnings.push("No run-once statement boundaries were found, so all decoys went to the head of the file.");
  }
  const chosen = spread(boundaries, opts.scatter, planPrng);
  const scatterKinds = planKinds(planPrng, chosen.length, false);
  chosen.forEach((k, idx) => {
    const kind = scatterKinds[idx]!;
    const b = wrapBlock(kind, decoyBody(kind, ctx, bait), guardPrng, oneLine);
    const at = tokens[k]!.end;
    const text = oneLine ? " " + b.text + " " : "\n" + b.text + "\n";
    edits.push({ start: at, end: at, text, order: 0, blocks: [{ kind, where: "scatter", lead: 1, length: b.text.length }] });
  });

  // --- String encoding ---------------------------------------------------
  let stringsEncoded = 0;
  if (opts.encodeStrings) {
    if (hasLuauTypeSyntax(structure.features)) {
      warnings.push("Luau type annotations detected; string encoding was skipped so singleton types stay intact.");
    } else {
      for (const t of tokens) {
        if ((t.kind !== "string" && t.kind !== "longstring") || t.value === undefined) continue;
        if (t.value.length > opts.maxEncodedStringBytes) continue;
        const text = encodeStringToken(t, opts.preserveLines);
        if (text === null) continue;
        edits.push({ start: t.start, end: t.end, text, order: 1 });
        stringsEncoded++;
      }
    }
  }

  // --- Comment stripping -------------------------------------------------
  let commentsStripped = 0;
  if (opts.stripComments) {
    for (const c of lexed.comments) {
      if (c.start < head || c.text.startsWith("--!")) continue;
      const breaks = countLineBreaks(c.text);
      edits.push({ start: c.start, end: c.end, text: breaks > 0 ? "\n".repeat(breaks) : " ", order: 1 });
      commentsStripped++;
    }
  }

  // --- Apply -------------------------------------------------------------
  edits.sort((a, b) => a.start - b.start || a.order - b.order);
  let output = "";
  let pos = 0;
  const inserted: InsertedBlock[] = [];
  for (const e of edits) {
    if (e.start < pos) throw new ProtectionError("internal error: overlapping edits");
    output += source.slice(pos, e.start);
    for (const b of e.blocks ?? []) {
      inserted.push({ kind: b.kind, where: b.where, offset: output.length + b.lead, length: b.length });
    }
    output += e.text;
    pos = e.end;
  }
  output += source.slice(pos);

  // --- Verify (fail closed) ---------------------------------------------
  const verify = verifyProtected(source, output);
  if (!verify.ok) {
    throw new ProtectionError(`self-verification failed: ${verify.problems.join("; ")}`, verify);
  }
  if (opts.preserveLines && verify.linesPreserved === false) {
    throw new ProtectionError("self-verification failed: original tokens moved to different lines", verify);
  }
  const expectedBlocks = headBlocks.length + chosen.length;
  if (verify.injectedBlocks !== expectedBlocks) {
    throw new ProtectionError(`self-verification failed: expected ${expectedBlocks} injected blocks, found ${verify.injectedBlocks}`, verify);
  }

  const kinds: Partial<Record<DecoyKind, number>> = {};
  for (const b of [...headBlocks.map((b) => b.kind), ...scatterKinds]) kinds[b] = (kinds[b] ?? 0) + 1;
  const origTokens = estimateTokens(source);
  const protTokens = estimateTokens(output);
  const report: ProtectReport = {
    tool: PACKAGE,
    version: VERSION,
    options: opts,
    nameStyle: style.style,
    dialectFeatures: structure.features,
    obfuscators,
    bytes: { original: source.length, protected: output.length, added: output.length - source.length },
    estimatedTokens: {
      original: origTokens,
      protected: protTokens,
      ratio: origTokens > 0 ? Math.round((protTokens / origTokens) * 100) / 100 : 0,
    },
    lines: {
      original: countLineBreaks(source) + 1,
      protected: countLineBreaks(output) + 1,
      preserved: verify.linesPreserved,
    },
    headBlocks: headBlocks.length,
    scatteredBlocks: chosen.length,
    runOnceBoundaries: boundaries.length,
    decoyKinds: kinds,
    stringsEncoded,
    commentsStripped,
    guardEvaluations: expectedBlocks,
    canary,
    decoyDomain: domain,
    warnings,
    verify,
  };
  const sha = (s: string): string => createHash("sha256").update(Buffer.from(s, "latin1")).digest("hex");
  const manifest: Manifest = {
    tool: PACKAGE,
    version: VERSION,
    createdAt: new Date().toISOString(),
    seed: opts.seed,
    options: opts,
    canary,
    canaryValues: canaryValues(canary),
    decoyDomain: domain,
    inputSha256: sha(source),
    outputSha256: sha(output),
    blocks: inserted,
  };
  return { output, report, manifest };
}
