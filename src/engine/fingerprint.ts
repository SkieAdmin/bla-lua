/**
 * Heuristic obfuscator fingerprints.
 *
 * A banner naming the obfuscator tells an LLM which public deobfuscation
 * write-ups and tools to reach for, so `audit` points it out. Matching is by
 * name in comments and the first few KB, plus a structural guess for VM output.
 */
import type { LexResult } from "../core/lexer.js";

interface Signature {
  readonly name: string;
  readonly pattern: RegExp;
}

const SIGNATURES: readonly Signature[] = [
  { name: "Luraph", pattern: /luraph|\bLPH_[A-Z_]+\b/i },
  { name: "MoonSec", pattern: /moon\s*sec/i },
  { name: "IronBrew", pattern: /iron\s*brew/i },
  { name: "Prometheus", pattern: /prometheus/i },
  { name: "WeAreDevs", pattern: /wearedevs/i },
  { name: "PSU (Perth's Script Utility)", pattern: /\bPSU\b|perth'?s/i },
  { name: "Synapse Xen", pattern: /synapse\s*xen/i },
  { name: "luaobfuscator.com", pattern: /luaobfuscator/i },
  { name: "Hercules", pattern: /hercules/i },
  { name: "BLA-Lua (already protected)", pattern: /protected by BLA-Lua/i },
];

export interface Fingerprint {
  readonly name: string;
  readonly evidence: string;
}

export function fingerprint(source: string, lexed: LexResult): Fingerprint[] {
  const found: Fingerprint[] = [];
  const haystacks = [...lexed.comments.map((c) => c.text), source.slice(0, 4096)];
  for (const sig of SIGNATURES) {
    for (const h of haystacks) {
      const m = sig.pattern.exec(h);
      if (m) {
        const at = Math.max(0, m.index - 20);
        found.push({ name: sig.name, evidence: h.slice(at, m.index + m[0].length + 30).replace(/\s+/g, " ").trim() });
        break;
      }
    }
  }
  if (found.length === 0) {
    const longBlobs = lexed.tokens.filter((t) => (t.kind === "string" || t.kind === "longstring") && (t.value?.length ?? 0) > 2000).length;
    const byteCalls = lexed.tokens.filter((t, k) => t.text === "byte" && lexed.tokens[k - 1]?.text === ".").length;
    const whiles = lexed.tokens.filter((t) => t.text === "while").length;
    if (longBlobs > 0 && byteCalls > 0 && whiles > 0) {
      found.push({ name: "VM-based obfuscator (unidentified)", evidence: `${longBlobs} large encoded blob(s), byte decoding and a dispatch loop` });
    }
  }
  return found;
}
