/**
 * Opaque predicates that guard every injected decoy.
 *
 * Each guard is a closed arithmetic expression over integer literals and the
 * lengths of string literals, built on facts about squares and products
 * (squares mod 7 are never 3, 5 or 6; n(n+1) is always even; n^3 - n is always
 * divisible by 6, ...). So:
 *
 * - it is false in every Lua dialect: no globals, no calls, no metamethods
 *   (`#` on a string and arithmetic on numbers never consult metatables), and all
 *   intermediate values stay far below 2^53, so doubles and Lua 5.3+ integers
 *   agree;
 * - it costs a handful of VM instructions, once, and compilers that fold
 *   constants (Luau) may delete the guarded block from bytecode entirely;
 * - a reader has to do the number theory to know the branch is dead, and the
 *   forms and constants vary per block, so there is no single pattern to grep.
 *
 * `evaluateGuard` re-derives the value from the tokens, which is how `verify`
 * proves that injected code cannot run.
 */
import type { SeededPrng } from "../core/prng.js";
import { lex, type Token } from "../core/lexer.js";

const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_";

/** A positive integer expression: `#"..."`-based so it does not look constant at a glance. */
function integerTerm(prng: SeededPrng): string {
  const s1 = prng.chars(prng.int(2, 11), LETTERS);
  const a = prng.int(3, 97);
  const b = prng.int(1, 89);
  switch (prng.int(0, 3)) {
    case 0:
      return `(#"${s1}" * ${a} + ${b})`;
    case 1: {
      const s2 = prng.chars(prng.int(2, 9), LETTERS);
      return `((#"${s1}" + #"${s2}") * ${a} - ${b % 5})`;
    }
    case 2:
      return `(${a} * ${b} + #"${s1}")`;
    default:
      return `(#"${s1}" * #"${s1}" + ${a})`;
  }
}

type Form = (q: string, prng: SeededPrng) => string;

/** Every form evaluates to false for any integer q. */
const FALSE_FORMS: readonly Form[] = [
  (q, p) => `(${q} ^ 2) % 7 == ${p.pick([3, 5, 6])}`,
  (q, p) => `(${q} * ${q}) % 8 == ${p.pick([2, 3, 5, 6, 7])}`,
  (q) => `(${q} * (${q} + 1)) % 2 == 1`,
  (q) => `(${q} * ${q} * ${q} - ${q}) % 6 ~= 0`,
  (q) => `(${q} * ${q}) % 3 == 2`,
  (q, p) => `(${q} ^ 2) % 5 == ${p.pick([2, 3])}`,
  (q) => `(${q} * ${q}) % 4 > 1`,
  (q, p) => `(${q} * ${q}) % 16 == ${p.pick([2, 3, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15])}`,
  (q, p) => `not ((${q} * ${q}) % 7 ~= ${p.pick([3, 5, 6])})`,
  // q^2 mod 4 is 0 or 1, so q^2 + 2 mod 4 is 2 or 3. (+3 would NOT work: odd q gives 0.)
  (q) => `(${q} * ${q} + 2) % 4 == 0`,
];

/** A Lua expression that is always false. */
export function falseGuard(prng: SeededPrng): string {
  const form = prng.pick(FALSE_FORMS);
  const main = form(integerTerm(prng), prng);
  switch (prng.int(0, 4)) {
    case 0: {
      const other = prng.pick(FALSE_FORMS)(integerTerm(prng), prng);
      return `${main} or ${other}`;
    }
    case 1:
      return `${integerTerm(prng)} > ${prng.int(0, 2)} and ${main}`;
    default:
      return main;
  }
}

// ---------------------------------------------------------------------------
// Static evaluation of guard expressions (used by verify).

type Value = number | boolean | string;

class GuardEvaluator {
  i = 0;
  constructor(readonly toks: readonly Token[]) {}

  peek(): Token | undefined {
    return this.toks[this.i];
  }

  take(text?: string): Token {
    const t = this.toks[this.i];
    if (!t || (text !== undefined && t.text !== text)) throw new Error("unexpected token in guard");
    this.i++;
    return t;
  }

  /** Lua binary precedence (left, right). */
  static readonly BIN: Record<string, [number, number]> = {
    or: [1, 1], and: [2, 2],
    "<": [3, 3], ">": [3, 3], "<=": [3, 3], ">=": [3, 3], "~=": [3, 3], "==": [3, 3],
    "+": [10, 10], "-": [10, 10], "*": [11, 11], "/": [11, 11], "%": [11, 11],
    "^": [14, 13],
  };

  expr(limit = 0): Value {
    let left: Value;
    const t = this.peek();
    if (t && (t.text === "not" || t.text === "-" || t.text === "#")) {
      this.i++;
      const v = this.expr(12);
      if (t.text === "not") left = v === false;
      else if (t.text === "-") left = -num(v);
      else {
        if (typeof v !== "string") throw new Error("# on non-string");
        left = v.length;
      }
    } else {
      left = this.simple();
    }
    for (;;) {
      const op = this.peek();
      const prec = op ? GuardEvaluator.BIN[op.text] : undefined;
      if (!op || !prec || prec[0] <= limit) return left;
      this.i++;
      if (op.text === "and") {
        const r = this.expr(prec[1]);
        left = left === false ? left : r;
        continue;
      }
      if (op.text === "or") {
        const r = this.expr(prec[1]);
        left = left !== false ? left : r;
        continue;
      }
      left = binary(op.text, left, this.expr(prec[1]));
    }
  }

  simple(): Value {
    const t = this.take();
    if (t.kind === "number") {
      if (!/^\d+$/.test(t.text)) throw new Error("non-integer literal in guard");
      return Number(t.text);
    }
    if (t.kind === "string") return t.value!;
    if (t.text === "true") return true;
    if (t.text === "false") return false;
    if (t.text === "(") {
      const v = this.expr();
      this.take(")");
      return v;
    }
    throw new Error(`'${t.text}' is not allowed in a guard`);
  }
}

function num(v: Value): number {
  if (typeof v !== "number") throw new Error("arithmetic on non-number");
  return v;
}

function binary(op: string, a: Value, b: Value): Value {
  switch (op) {
    case "+": return checked(num(a) + num(b));
    case "-": return checked(num(a) - num(b));
    case "*": return checked(num(a) * num(b));
    case "^": return checked(num(a) ** num(b));
    case "%": {
      const x = num(a);
      const y = num(b);
      if (y === 0) throw new Error("modulo by zero");
      return x - Math.floor(x / y) * y; // Lua floor modulo
    }
    case "==": return a === b;
    case "~=": return a !== b;
    case "<": return num(a) < num(b);
    case ">": return num(a) > num(b);
    case "<=": return num(a) <= num(b);
    case ">=": return num(a) >= num(b);
    default: throw new Error(`operator ${op} not allowed in a guard`);
  }
}

/** Keep every intermediate exact in both doubles and 64-bit integers. */
function checked(n: number): number {
  if (!Number.isSafeInteger(n)) throw new Error("guard arithmetic leaves the exact integer range");
  return n;
}

export interface GuardEvaluation {
  readonly provable: boolean;
  readonly value?: Value;
  readonly reason?: string;
}

/** Evaluate a guard given as tokens. Only literals, `#`, arithmetic, comparison and logic are allowed. */
export function evaluateGuard(tokens: readonly Token[]): GuardEvaluation {
  try {
    const ev = new GuardEvaluator(tokens);
    const value = ev.expr();
    if (ev.i !== tokens.length) return { provable: false, reason: "trailing tokens" };
    return { provable: true, value };
  } catch (err) {
    return { provable: false, reason: (err as Error).message };
  }
}

export function evaluateGuardSource(source: string): GuardEvaluation {
  // Leading space: an expression starting with `#` must not be read as a shebang line.
  return evaluateGuard(lex(" " + source).tokens);
}
