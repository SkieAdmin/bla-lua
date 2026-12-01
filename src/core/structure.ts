/**
 * Block-structure analysis on a token stream.
 *
 * BLA-Lua never parses expressions. It only needs to know, for a position
 * between two tokens, whether a new statement may start there and whether
 * code placed there runs at most once. That is answered by tracking a stack of
 * open blocks and brackets.
 */
import type { Token } from "./lexer.js";

type FrameKind =
  | "root"
  | "function"
  | "do"
  | "loopdo"
  | "if"
  | "repeat"
  | "header" // `while`/`for` header, closed by its `do`
  | "ifexpr" // Luau `if c then a else b` expression
  | "(" | "[" | "{";

interface Frame {
  readonly kind: FrameKind;
  readonly open: number;
  returned: boolean;
}

export interface DialectFeature {
  readonly feature: string;
  readonly dialects: string;
}

export interface Structure {
  /** True when every block and bracket balanced. Insertion points are only offered when true. */
  readonly ok: boolean;
  readonly problems: string[];
  /** Token index → index of its closing token (`end`, `until`, `)`, `]`, `}`), or -1. */
  readonly match: Int32Array;
  /** Token indices after which a `do ... end;` block may be inserted and runs at most once. */
  readonly boundaries: number[];
  /** Whether the main chunk ends with a top-level `return` (nothing may follow it). */
  readonly topLevelReturn: boolean;
  /** For each token, whether a statement could start right before it at block level. */
  readonly blockPosition: Uint8Array;
  readonly features: DialectFeature[];
}

const EXPR_PRECEDING_OPS = new Set([
  "=", "(", "[", "{", ",", "+", "-", "*", "/", "//", "%", "^", "..", "==", "~=",
  "<", "<=", ">", ">=", "&", "|", "~", "<<", ">>", "#", "+=", "-=", "*=", "/=",
  "//=", "%=", "^=", "..=",
]);
const EXPR_PRECEDING_KEYWORDS = new Set([
  "return", "and", "or", "not", "in", "if", "elseif", "while", "until",
]);
const STATEMENT_START_KEYWORDS = new Set([
  "local", "function", "if", "do", "while", "for", "repeat", "return", "break",
]);
const COMPOUND = new Set(["+=", "-=", "*=", "/=", "//=", "%=", "^=", "..="]);
const OPENERS: Record<string, FrameKind> = { "(": "(", "[": "[", "{": "{" };
const CLOSERS: Record<string, FrameKind> = { ")": "(", "]": "[", "}": "{" };

function isStatementStart(t: Token | undefined): boolean {
  if (!t) return true; // end of file
  if (t.kind === "name") return true;
  if (t.kind === "keyword") return STATEMENT_START_KEYWORDS.has(t.text);
  return t.kind === "op" && (t.text === "(" || t.text === "::" || t.text === "@");
}

interface ScanHooks {
  /** Called after token k was processed with the resulting stack. */
  after?(k: number, stack: readonly Frame[]): void;
  /** Called before token k is processed with the stack in effect. */
  before?(k: number, stack: readonly Frame[]): void;
}

interface ScanResult {
  ok: boolean;
  problems: string[];
  match: Int32Array;
  ifexpr: boolean;
}

function scan(tokens: readonly Token[], hooks: ScanHooks): ScanResult {
  const match = new Int32Array(tokens.length).fill(-1);
  const stack: Frame[] = [{ kind: "root", open: -1, returned: false }];
  const problems: string[] = [];
  const exprBranch = new Uint8Array(tokens.length);
  let sawIfExpr = false;

  const top = (): Frame => stack[stack.length - 1]!;
  const closeBlock = (k: number, allowed: readonly FrameKind[], what: string): boolean => {
    const f = top();
    if (!allowed.includes(f.kind)) {
      problems.push(`unexpected '${what}' at token ${k} (open: ${f.kind})`);
      return false;
    }
    stack.pop();
    if (f.open >= 0) match[f.open] = k;
    return true;
  };

  for (let k = 0; k < tokens.length; k++) {
    hooks.before?.(k, stack);
    const t = tokens[k]!;
    if (t.kind === "keyword") {
      switch (t.text) {
        case "function":
          stack.push({ kind: "function", open: k, returned: false });
          break;
        case "if": {
          const prev = tokens[k - 1];
          let expr = false;
          if (prev) {
            if (prev.kind === "op") expr = EXPR_PRECEDING_OPS.has(prev.text);
            else if (prev.kind === "keyword") {
              expr = EXPR_PRECEDING_KEYWORDS.has(prev.text) ||
                ((prev.text === "then" || prev.text === "else") && exprBranch[k - 1] === 1);
            }
          }
          if (expr) sawIfExpr = true;
          stack.push({ kind: expr ? "ifexpr" : "if", open: k, returned: false });
          break;
        }
        case "then":
          if (top().kind === "ifexpr") exprBranch[k] = 1;
          break;
        case "elseif":
          if (top().kind === "if") top().returned = false;
          break;
        case "else":
          if (top().kind === "ifexpr") {
            stack.pop();
            exprBranch[k] = 1;
          } else if (top().kind === "if") {
            top().returned = false;
          }
          break;
        case "while":
        case "for":
          stack.push({ kind: "header", open: k, returned: false });
          break;
        case "do":
          if (top().kind === "header") {
            stack.pop();
            stack.push({ kind: "loopdo", open: k, returned: false });
          } else {
            stack.push({ kind: "do", open: k, returned: false });
          }
          break;
        case "repeat":
          stack.push({ kind: "repeat", open: k, returned: false });
          break;
        case "until":
          if (!closeBlock(k, ["repeat"], "until")) return { ok: false, problems, match, ifexpr: sawIfExpr };
          break;
        case "end":
          if (!closeBlock(k, ["function", "do", "loopdo", "if"], "end")) {
            return { ok: false, problems, match, ifexpr: sawIfExpr };
          }
          break;
        case "return":
        case "break":
          for (let i = stack.length - 1; i >= 0; i--) {
            const f = stack[i]!;
            if (f.kind === "(" || f.kind === "[" || f.kind === "{" || f.kind === "ifexpr" || f.kind === "header") continue;
            f.returned = true;
            break;
          }
          break;
        default:
          break;
      }
    } else if (t.kind === "op") {
      const opener = OPENERS[t.text];
      const closer = CLOSERS[t.text];
      if (opener) {
        stack.push({ kind: opener, open: k, returned: false });
      } else if (closer) {
        if (!closeBlock(k, [closer], t.text)) return { ok: false, problems, match, ifexpr: sawIfExpr };
      }
    }
    hooks.after?.(k, stack);
  }
  if (stack.length !== 1) {
    problems.push(`unclosed '${top().kind}' opened at token ${top().open}`);
    return { ok: false, problems, match, ifexpr: sawIfExpr };
  }
  return { ok: true, problems, match, ifexpr: sawIfExpr };
}

function detectFeatures(tokens: readonly Token[], ifexpr: boolean): DialectFeature[] {
  const seen = new Map<string, string>();
  const add = (feature: string, dialects: string): void => {
    if (!seen.has(feature)) seen.set(feature, dialects);
  };
  if (ifexpr) add("if-then-else expressions", "Luau");
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind === "istring") add("interpolated strings (`...`)", "Luau");
    else if (t.kind === "op") {
      if (COMPOUND.has(t.text)) add("compound assignment (+=, ..=)", "Luau");
      else if (t.text === "->") add("function type annotations (->)", "Luau");
      else if (t.text === "//") add("floor division (//)", "Lua 5.3+, Luau");
      else if (t.text === "<<" || t.text === ">>") add("bitwise shifts", "Lua 5.3+");
      else if (t.text === "~" && tokens[k + 1]?.text !== "=") add("bitwise xor/not (~)", "Lua 5.3+");
      else if (t.text === "::") add("labels or type casts (::)", "Lua 5.2+, LuaJIT, Luau");
      else if (t.text === "<") {
        const a = tokens[k + 1];
        if (a && (a.text === "const" || a.text === "close") && tokens[k + 2]?.text === ">") {
          add("local attributes (<const>/<close>)", "Lua 5.4");
        }
      }
    } else if (t.kind === "number") {
      if (/^0[bB]/.test(t.text) || t.text.includes("_")) add("binary literals / digit separators", "Luau");
      else if (/(?:[uU]?[lL][lL]|[iI])$/.test(t.text)) {
        add("64-bit / imaginary number suffixes", "LuaJIT");
      }
    } else if (t.kind === "name") {
      const next = tokens[k + 1];
      if (t.text === "goto" && next?.kind === "name") add("goto", "Lua 5.2+, LuaJIT");
      if ((t.text === "type" || t.text === "export") && next?.kind === "name" &&
        (tokens[k + 2]?.text === "=" || tokens[k + 2]?.text === "<" || next.text === "type")) {
        add("type aliases", "Luau");
      }
      if (t.text === "continue" && (next === undefined || next.kind === "keyword" || next.kind === "name")) {
        const prev = tokens[k - 1];
        if (prev && (prev.text === "then" || prev.text === "do" || prev.text === ";" || prev.text === "end")) {
          add("continue", "Luau");
        }
      }
    }
  }
  return [...seen].map(([feature, dialects]) => ({ feature, dialects }));
}

/** Whether the output contains syntax that a string-encoding pass must not touch. */
export function hasLuauTypeSyntax(features: readonly DialectFeature[]): boolean {
  return features.some((f) => f.feature.startsWith("type aliases") || f.feature.startsWith("function type"));
}

export function analyzeStructure(tokens: readonly Token[]): Structure {
  const first = scan(tokens, {});
  const features = detectFeatures(tokens, first.ifexpr);
  const blockPosition = new Uint8Array(tokens.length);
  if (!first.ok) {
    return {
      ok: false, problems: first.problems, match: first.match, boundaries: [],
      topLevelReturn: false, blockPosition, features,
    };
  }
  const match = first.match;

  // A function runs at most once when it is an immediately invoked expression
  // `(function(...) ... end)(args)` that itself sits in run-once code.
  const isIife = (k: number): boolean => {
    const open = k - 1;
    if (open < 0 || tokens[open]!.text !== "(") return false;
    const fnEnd = match[k]!;
    const close = match[open]!;
    if (fnEnd < 0 || close !== fnEnd + 1) return false;
    const after = tokens[close + 1];
    if (!after) return false;
    return after.text === "(" || after.text === "{" || after.kind === "string" || after.kind === "longstring";
  };

  const runsOnce = (stack: readonly Frame[]): boolean => {
    for (const f of stack) {
      if (f.kind === "loopdo" || f.kind === "repeat" || f.kind === "header") return false;
      if (f.kind === "function" && !isIife(f.open)) return false;
    }
    return true;
  };
  const isBlockFrame = (f: Frame): boolean =>
    f.kind === "root" || f.kind === "function" || f.kind === "do" || f.kind === "if" ||
    f.kind === "loopdo" || f.kind === "repeat";

  const boundaries: number[] = [];
  let topLevelReturn = false;
  scan(tokens, {
    before(k, stack) {
      const top = stack[stack.length - 1]!;
      const prev = tokens[k - 1];
      if (isBlockFrame(top) && !top.returned &&
        (!prev || prev.text === ";" || (prev.text === "end" && isStatementStart(tokens[k])))) {
        blockPosition[k] = 1;
      }
    },
    after(k, stack) {
      const top = stack[stack.length - 1]!;
      if (stack.length === 1 && top.returned) topLevelReturn = true;
      const t = tokens[k]!;
      const isSemi = t.kind === "op" && t.text === ";";
      const isEnd = t.kind === "keyword" && t.text === "end";
      if (!isSemi && !isEnd) return;
      if (isEnd && !isStatementStart(tokens[k + 1])) return;
      if (tokens[k + 1]?.text === ";") return;
      if (!isBlockFrame(top) || top.returned) return;
      if (top.kind === "loopdo" || top.kind === "repeat") return;
      if (!runsOnce(stack)) return;
      boundaries.push(k);
    },
  });

  return { ok: true, problems: [], match, boundaries, topLevelReturn, blockPosition, features };
}
