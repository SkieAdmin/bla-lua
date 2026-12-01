/**
 * Verification: prove that a protected file is the original program plus
 * blocks that cannot run.
 *
 * 1. Both files lex, and the protected file's blocks and brackets balance.
 * 2. Every candidate injected block has the exact injected shape
 *    `do if G then (function() ... end)() end end;` at a statement position,
 *    and its guard G evaluates to false from literals alone.
 * 3. Removing those blocks leaves exactly the original token stream, comparing
 *    string literals by value (so re-encoded strings still match).
 * 4. When nothing needed backtracking, every original token is still on its
 *    original line (line-sensitive anti-tamper keeps working).
 */
import { countLineBreaks, lex, tokenKey, type Token } from "../core/lexer.js";
import { analyzeStructure, type Structure } from "../core/structure.js";
import { evaluateGuard } from "../shields/predicates.js";

export interface VerifyReport {
  readonly ok: boolean;
  readonly originalTokens: number;
  readonly protectedTokens: number;
  readonly injectedBlocks: number;
  readonly guardsProvenFalse: number;
  /** null when it could not be checked. */
  readonly linesPreserved: boolean | null;
  readonly problems: string[];
}

interface Candidate {
  /** Index of the closing `;`. */
  readonly last: number;
}

/** Recognise the injected block shape starting at output token j. */
function candidateAt(tokens: readonly Token[], s: Structure, j: number): Candidate | "bad-guard" | null {
  const T = (k: number): string | undefined => tokens[k]?.text;
  if (T(j) !== "do" || T(j + 1) !== "if" || s.blockPosition[j] !== 1) return null;
  const doEnd = s.match[j]!;
  const ifEnd = s.match[j + 1]!;
  if (ifEnd < 0 || doEnd !== ifEnd + 1 || T(doEnd + 1) !== ";") return null;
  let then = j + 2;
  while (then < ifEnd && T(then) !== "then") then++;
  if (then >= ifEnd) return null;
  const paren = then + 1;
  const fn = then + 2;
  if (T(paren) !== "(" || T(fn) !== "function" || T(fn + 1) !== "(" || T(fn + 2) !== ")") return null;
  const fnEnd = s.match[fn]!;
  if (fnEnd < 0 || s.match[paren] !== fnEnd + 1) return null;
  if (T(fnEnd + 2) !== "(" || T(fnEnd + 3) !== ")" || fnEnd + 4 !== ifEnd) return null;
  const guard = evaluateGuard(tokens.slice(j + 2, then));
  if (!guard.provable || guard.value !== false) return "bad-guard";
  return { last: doEnd + 1 };
}

export function verifyProtected(original: string, protectedSource: string): VerifyReport {
  const problems: string[] = [];
  const fail = (msg: string, extra: Partial<VerifyReport> = {}): VerifyReport => ({
    ok: false, originalTokens: 0, protectedTokens: 0, injectedBlocks: 0, guardsProvenFalse: 0,
    linesPreserved: null, problems: [...problems, msg], ...extra,
  });

  let orig: Token[];
  let out: Token[];
  try {
    orig = lex(original).tokens;
  } catch (err) {
    return fail(`original does not lex: ${(err as Error).message}`);
  }
  try {
    out = lex(protectedSource).tokens;
  } catch (err) {
    return fail(`protected file does not lex: ${(err as Error).message}`);
  }
  const counts = { originalTokens: orig.length, protectedTokens: out.length };
  const s = analyzeStructure(out);
  if (!s.ok) return fail(`protected file is unbalanced: ${s.problems.join("; ")}`, counts);

  const candidates = new Map<number, Candidate>();
  let badGuards = 0;
  for (let j = 0; j < out.length; j++) {
    const c = candidateAt(out, s, j);
    if (c === "bad-guard") badGuards++;
    else if (c) candidates.set(j, c);
  }

  const origKeys = orig.map(tokenKey);
  const outKeys = out.map(tokenKey);
  const N = origKeys.length;
  const M = outKeys.length;

  // Fast path: every candidate is an injected block.
  const mapping: number[] = [];
  for (let j = 0; j < M; j++) {
    const c = candidates.get(j);
    if (c) {
      j = c.last;
      continue;
    }
    mapping.push(j);
  }
  let aligned = mapping.length === N && mapping.every((j, i) => outKeys[j] === origKeys[i]);
  let injected = aligned ? candidates.size : 0;
  let linesPreserved: boolean | null = null;

  if (aligned) {
    linesPreserved = true;
    // Compare line numbers incrementally (offsets only grow, and a slice never
    // splits a \r\n pair because no token starts on a line break).
    let oLine = 1, oPos = 0, pLine = 1, pPos = 0;
    for (let i = 0; i < N; i++) {
      const a = orig[i]!;
      const b = out[mapping[i]!]!;
      oLine += countLineBreaks(original.slice(oPos, a.start));
      oPos = a.start;
      pLine += countLineBreaks(protectedSource.slice(pPos, b.start));
      pPos = b.start;
      // Start lines, and end lines (Lua's debug info uses the line a token ends on).
      if (oLine !== pLine || countLineBreaks(a.text) !== countLineBreaks(b.text)) {
        linesPreserved = false;
        break;
      }
    }
  } else {
    // Slow path: some candidate blocks are original code. Search over
    // (original index, output index) states, branching only at candidates.
    const W = M + 1;
    const visited = new Set<number>();
    const stack: [number, number, number][] = [[0, 0, 0]];
    search: while (stack.length > 0) {
      let [i, j, skips] = stack.pop()!;
      for (;;) {
        if (i === N && j === M) {
          aligned = true;
          injected = skips;
          break search;
        }
        const c = candidates.get(j);
        if (c) {
          const key = i * W + j;
          if (visited.has(key)) break;
          visited.add(key);
          if (i < N && origKeys[i] === outKeys[j]) stack.push([i + 1, j + 1, skips]);
          j = c.last + 1;
          skips++;
          continue;
        }
        if (i < N && j < M && origKeys[i] === outKeys[j]) {
          i++;
          j++;
          continue;
        }
        break;
      }
    }
  }

  if (!aligned) {
    problems.push(
      badGuards > 0
        ? `original token stream not found; ${badGuards} block(s) look injected but their guard is not provably false`
        : "original token stream not found in the protected file",
    );
  }
  return {
    ok: aligned,
    ...counts,
    injectedBlocks: injected,
    guardsProvenFalse: injected,
    linesPreserved,
    problems,
  };
}
