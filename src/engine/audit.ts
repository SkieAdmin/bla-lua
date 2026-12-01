/**
 * audit(): what does an LLM see first when someone pastes this file into it?
 *
 * Reports the things that make AI-assisted deobfuscation cheap: plaintext
 * URLs and keys, readable identifiers, comments and banners that name the
 * obfuscator, and whether the whole file fits in one context window.
 */
import { countLineBreaks, lex } from "../core/lexer.js";
import { analyzeStructure, type DialectFeature } from "../core/structure.js";
import { CONTEXT_WINDOWS, estimateTokens } from "../core/tokens.js";
import { RESERVED } from "../shields/names.js";
import { fingerprint, type Fingerprint } from "./fingerprint.js";

export type Exposure = "high" | "medium" | "low";

export interface Finding {
  readonly severity: Exposure;
  readonly title: string;
  readonly detail: string;
}

export interface PlaintextString {
  readonly category: "url" | "webhook" | "key-like" | "asset" | "ip";
  readonly sample: string;
}

export interface AuditReport {
  readonly bytes: number;
  readonly lines: number;
  readonly longestLine: number;
  readonly estimatedTokens: number;
  readonly fitsInContext: { readonly window: number; readonly fits: boolean }[];
  readonly tokens: number;
  readonly comments: { readonly count: number; readonly bytes: number };
  readonly obfuscators: Fingerprint[];
  readonly dialectFeatures: DialectFeature[];
  readonly structureOk: boolean;
  readonly runOnceBoundaries: number;
  readonly topLevelReturn: boolean;
  readonly identifiers: { readonly distinct: number; readonly readable: number; readonly samples: string[] };
  readonly plaintext: PlaintextString[];
  readonly exposure: Exposure;
  readonly findings: Finding[];
}

const WEBHOOK = /discord(?:app)?\.com\/api\/webhooks\//i;
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/i;
const ASSET = /rbxasset(?:id)?:\/\/\S+/i;
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const KEY_LIKE = /^[A-Za-z0-9_\-+/=]{24,}$/;

function looksReadable(name: string): boolean {
  if (name.length < 4 || RESERVED.has(name)) return false;
  const vowels = (name.match(/[aeiouAEIOU]/g) ?? []).length;
  if (vowels / name.length < 0.25) return false;
  return /^[a-z]+(?:[A-Z][a-z]+)*\d*$/.test(name) || /^[a-z]+(?:_[a-z]+)+$/.test(name) || /^[A-Z][a-z]+(?:[A-Z][a-z]+)*$/.test(name);
}

function truncate(s: string, n = 80): string {
  const clean = s.replace(/[^\x20-\x7e]/g, "?");
  return clean.length > n ? clean.slice(0, n - 1) + "…" : clean;
}

export function audit(source: string): AuditReport {
  const lexed = lex(source);
  const { tokens, comments } = lexed;
  const structure = analyzeStructure(tokens);
  const est = estimateTokens(source);
  const lines = source.split(/\r\n|\n\r|\r|\n/);
  const findings: Finding[] = [];

  // Plaintext strings.
  const plaintext: PlaintextString[] = [];
  const seen = new Set<string>();
  for (const t of tokens) {
    if (t.kind !== "string" && t.kind !== "longstring") continue;
    const v = t.value ?? "";
    if (seen.has(v)) continue;
    seen.add(v);
    let category: PlaintextString["category"] | null = null;
    if (WEBHOOK.test(v)) category = "webhook";
    else if (URL_RE.test(v)) category = "url";
    else if (ASSET.test(v)) category = "asset";
    else if (IP.test(v)) category = "ip";
    else if (KEY_LIKE.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v) && v.length <= 128) category = "key-like";
    if (category) plaintext.push({ category, sample: truncate(v) });
  }

  // Identifiers.
  const distinct = new Set<string>();
  const readable = new Set<string>();
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "name") continue;
    distinct.add(t.text);
    const prev = tokens[k - 1];
    if (prev && (prev.text === "." || prev.text === ":")) continue;
    if (looksReadable(t.text)) readable.add(t.text);
  }

  const obfuscators = fingerprint(source, lexed);
  const commentBytes = comments.reduce((a, c) => a + c.text.length, 0);

  // Findings.
  const webhooks = plaintext.filter((p) => p.category === "webhook");
  if (webhooks.length > 0) {
    findings.push({ severity: "high", title: "Plaintext webhook URLs", detail: `${webhooks.length} webhook URL(s) are readable as-is. Anyone, human or LLM, can lift and abuse them. Move them server-side.` });
  }
  const urls = plaintext.filter((p) => p.category === "url" || p.category === "ip");
  if (urls.length > 0) {
    findings.push({ severity: "high", title: "Plaintext endpoints", detail: `${urls.length} URL(s)/IP(s) are readable without any deobfuscation. They tell an LLM what the script talks to.` });
  }
  const keys = plaintext.filter((p) => p.category === "key-like");
  if (keys.length > 0) {
    findings.push({ severity: "medium", title: "Key-like strings", detail: `${keys.length} long random-looking string(s). If any is a secret, it is not protected by obfuscation.` });
  }
  const readableShare = distinct.size > 0 ? readable.size / distinct.size : 0;
  if (readable.size >= 8 && readableShare > 0.3) {
    findings.push({ severity: "high", title: "Readable identifiers", detail: `${readable.size} of ${distinct.size} names are readable words. An LLM can summarize this file without deobfuscating it. Run your obfuscator first.` });
  } else if (readable.size >= 8) {
    findings.push({ severity: "medium", title: "Some readable identifiers", detail: `${readable.size} readable names survive (e.g. ${[...readable].slice(0, 5).join(", ")}).` });
  }
  if (obfuscators.length > 0 && !obfuscators.every((o) => o.name.startsWith("BLA-Lua"))) {
    findings.push({ severity: "medium", title: "Obfuscator is identifiable", detail: `${obfuscators.map((o) => o.name).join(", ")}. A named obfuscator points an LLM to public deobfuscation write-ups and tools. Remove the banner if its license allows.` });
  }
  if (commentBytes > 200) {
    findings.push({ severity: "medium", title: "Comments", detail: `${comments.length} comment(s), ${commentBytes} bytes. Comments are free context for an LLM; consider --strip-comments.` });
  }
  const fits = CONTEXT_WINDOWS.map((w) => ({ window: w, fits: est < w * 0.8 }));
  if (est < 50_000) {
    findings.push({ severity: "medium", title: "Small enough to read in one pass", detail: `About ${est.toLocaleString("en-US")} tokens: the whole file fits comfortably in a single LLM context window.` });
  }
  if (!structure.ok) {
    findings.push({ severity: "low", title: "Unbalanced structure", detail: `BLA-Lua could not balance blocks (${structure.problems[0]}). protect will only add decoys at the head.` });
  } else if (structure.boundaries.length === 0) {
    findings.push({ severity: "low", title: "No scatter points", detail: "No run-once statement boundaries found; protect will place all decoys at the head." });
  }
  if (obfuscators.some((o) => o.name.startsWith("BLA-Lua"))) {
    findings.push({ severity: "low", title: "Already protected", detail: "This file already carries a BLA-Lua notice." });
  }

  const exposure: Exposure = findings.some((f) => f.severity === "high")
    ? "high"
    : findings.some((f) => f.severity === "medium") ? "medium" : "low";

  return {
    bytes: source.length,
    lines: countLineBreaks(source) + 1,
    longestLine: lines.reduce((m, l) => Math.max(m, l.length), 0),
    estimatedTokens: est,
    fitsInContext: fits,
    tokens: tokens.length,
    comments: { count: comments.length, bytes: commentBytes },
    obfuscators,
    dialectFeatures: structure.features,
    structureOk: structure.ok,
    runOnceBoundaries: structure.boundaries.length,
    topLevelReturn: structure.topLevelReturn,
    identifiers: { distinct: distinct.size, readable: readable.size, samples: [...readable].slice(0, 15) },
    plaintext,
    exposure,
    findings,
  };
}

/**
 * Which of a build's canary values appear in a file, e.g. a leaked
 * "deobfuscated" copy. Looks at the raw text and, when the file is Lua, at
 * decoded string values (canaries are sometimes stored as escapes).
 */
export function traceCanaries(text: string, canaryValues: readonly string[]): string[] {
  let decoded = "";
  try {
    decoded = lex(text).tokens.filter((t) => t.value !== undefined).map((t) => t.value).join("\n");
  } catch {
    // Not Lua (a paste, a write-up): raw text only.
  }
  return canaryValues.filter((v) => v.length >= 6 && (text.includes(v) || decoded.includes(v)));
}
