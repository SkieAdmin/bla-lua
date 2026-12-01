/** Helpers for emitting Lua source that is valid in every dialect. */
import { lex, type Token } from "../core/lexer.js";

/** A quoted Lua string literal for a binary string; printable ASCII stays readable. */
export function str(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c === 34) out += '\\"';
    else if (c === 92) out += "\\\\";
    else if (c >= 32 && c < 127) out += value[i];
    else out += "\\" + String(c).padStart(3, "0");
  }
  return out + '"';
}

/** A string literal where every byte is a decimal escape (`\104\105`). */
export function escaped(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) out += "\\" + String(value.charCodeAt(i)).padStart(3, "0");
  return out + '"';
}

/** UTF-8 text → binary string (one char per byte). */
export function toBinary(text: string): string {
  return Buffer.from(text, "utf8").toString("latin1");
}

/**
 * Whether two adjacent tokens can be printed with no space between them and
 * still lex back to exactly the same two tokens.
 */
function canJoin(a: Token, b: Token): boolean {
  // Leading space: a joined text starting with `#` must not be read as a shebang line.
  const joined = " " + a.text + b.text;
  try {
    const toks = lex(joined).tokens;
    return toks.length === 2 && toks[0]!.text === a.text && toks[1]!.text === b.text;
  } catch {
    return false;
  }
}

/** Re-print Lua source on one line with minimal spacing. Comments are dropped. */
export function minify(source: string): string {
  const tokens = lex(source).tokens;
  let out = "";
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (k > 0 && !canJoin(tokens[k - 1]!, t)) out += " ";
    out += t.text;
  }
  return out;
}

/** Strip the common leading indentation of a template literal and trim blank edges. */
export function dedent(text: string): string {
  const lines = text.replace(/^\n+|\s+$/g, "").split("\n");
  const indent = Math.min(
    ...lines.filter((l) => l.trim().length > 0).map((l) => /^[ \t]*/.exec(l)![0].length),
  );
  return lines.map((l) => l.slice(indent)).join("\n");
}

export function indent(text: string, prefix = "\t"): string {
  return text.split("\n").map((l) => (l.length > 0 ? prefix + l : l)).join("\n");
}
