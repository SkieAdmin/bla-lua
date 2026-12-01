/**
 * A permissive lexer for the whole Lua family: Lua 5.1-5.4, LuaJIT and Luau
 * (Roblox). It accepts the union of their token grammars so it can read the
 * output of any obfuscator without knowing which dialect produced it.
 *
 * Sources are handled as "binary strings": every char code is one byte
 * (read files with `latin1`). That keeps arbitrary bytes inside string
 * literals, including invalid UTF-8, exactly as they were.
 */

export type TokenKind =
  | "name"
  | "keyword"
  | "number"
  | "string" // '...' or "..."
  | "longstring" // [[...]], [==[...]==]
  | "istring" // Luau interpolated string `...{expr}...`
  | "op";

export interface Token {
  readonly kind: TokenKind;
  /** Exact source text of the token. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** Decoded byte value for `string` / `longstring` tokens. */
  readonly value?: string;
}

export interface Comment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface LexResult {
  readonly tokens: Token[];
  readonly comments: Comment[];
  /** Offset just past a leading `#` line (shebang), or 0. */
  readonly shebangEnd: number;
}

export class LuaSyntaxError extends Error {
  readonly offset: number;
  readonly line: number;

  constructor(message: string, source: string, offset: number) {
    const line = lineAt(source, offset);
    super(`${message} (line ${line})`);
    this.name = "LuaSyntaxError";
    this.offset = offset;
    this.line = line;
  }
}

/**
 * Keywords shared by every dialect. `goto` (5.2+/LuaJIT) and the Luau
 * contextual words (`continue`, `type`, `export`) are lexed as names: they do
 * not open or close blocks, and they are valid identifiers in other dialects.
 */
export const KEYWORDS: ReadonlySet<string> = new Set([
  "and", "break", "do", "else", "elseif", "end", "false", "for", "function",
  "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true",
  "until", "while",
]);

const OPS3 = ["...", "..=", "//="];
const OPS2 = [
  "..", "==", "~=", "<=", ">=", "//", "::", "<<", ">>", "->",
  "+=", "-=", "*=", "/=", "%=", "^=",
];
const OPS1 = new Set("+-*/%^#&~|<>=(){}[];:,.?@");

/** Count line breaks the way Lua does: \n, \r, \r\n and \n\r each count once. */
export function countLineBreaks(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) {
      n++;
      const d = text.charCodeAt(i + 1);
      if ((d === 10 || d === 13) && d !== c) i++;
    }
  }
  return n;
}

export function lineAt(source: string, offset: number): number {
  return countLineBreaks(source.slice(0, Math.max(0, offset))) + 1;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isHexDigit(c: number): boolean {
  return isDigit(c) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70);
}

/** LuaJIT accepts bytes >= 0x80 in identifiers; accepting them here is harmless. */
function isNameStart(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c >= 128;
}

function isNameChar(c: number): boolean {
  return isNameStart(c) || isDigit(c);
}

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12;
}

/** Encode a code point as UTF-8 into a binary string (Lua's \u{...}). */
function utf8Bytes(cp: number): string {
  if (cp < 0x80) return String.fromCharCode(cp);
  if (cp < 0x800) return String.fromCharCode(0xc0 | (cp >> 6), 0x80 | (cp & 63));
  if (cp < 0x10000) {
    return String.fromCharCode(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  if (cp < 0x200000) {
    return String.fromCharCode(
      0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63),
    );
  }
  if (cp < 0x4000000) {
    return String.fromCharCode(
      0xf8 | (cp >> 24), 0x80 | ((cp >> 18) & 63), 0x80 | ((cp >> 12) & 63),
      0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63),
    );
  }
  return String.fromCharCode(
    0xfc | (cp >>> 30), 0x80 | ((cp >> 24) & 63), 0x80 | ((cp >> 18) & 63),
    0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63),
  );
}

class Lexer {
  readonly src: string;
  pos = 0;
  readonly tokens: Token[] = [];
  readonly comments: Comment[] = [];

  constructor(src: string) {
    this.src = src;
  }

  fail(message: string, at = this.pos): never {
    throw new LuaSyntaxError(message, this.src, at);
  }

  code(at = this.pos): number {
    return at < this.src.length ? this.src.charCodeAt(at) : -1;
  }

  /** Length of an opening long bracket `[`, `=`*, `[` at `at`, or -1. Returns the level. */
  longBracketLevel(at: number): number {
    if (this.code(at) !== 91) return -1;
    let p = at + 1;
    let level = 0;
    while (this.code(p) === 61) {
      level++;
      p++;
    }
    return this.code(p) === 91 ? level : -1;
  }

  /** Reads a long bracket starting at `this.pos`; returns [rawEnd, value]. */
  readLongBracket(level: number): [number, string] {
    const open = this.pos;
    let p = open + level + 2;
    // Skip the first line break directly after the opening bracket.
    const c0 = this.code(p);
    if (c0 === 10 || c0 === 13) {
      const c1 = this.code(p + 1);
      p += (c1 === 10 || c1 === 13) && c1 !== c0 ? 2 : 1;
    }
    const close = "]" + "=".repeat(level) + "]";
    const endIdx = this.src.indexOf(close, p);
    if (endIdx < 0) this.fail("unfinished long string/comment", open);
    // Lua normalises every line-break sequence inside long brackets to "\n".
    const body = this.src.slice(p, endIdx).replace(/\r\n|\n\r|\r|\n/g, "\n");
    return [endIdx + close.length, body];
  }

  skipTrivia(): void {
    for (;;) {
      const c = this.code();
      if (c < 0) return;
      if (isSpace(c)) {
        this.pos++;
        continue;
      }
      if (c === 45 && this.code(this.pos + 1) === 45) {
        const start = this.pos;
        this.pos += 2;
        const level = this.longBracketLevel(this.pos);
        if (level >= 0) {
          const [end] = this.readLongBracket(level);
          this.pos = end;
        } else {
          while (this.pos < this.src.length) {
            const d = this.code();
            if (d === 10 || d === 13) break;
            this.pos++;
          }
        }
        this.comments.push({ start, end: this.pos, text: this.src.slice(start, this.pos) });
        continue;
      }
      return;
    }
  }

  readQuoted(quote: number): Token {
    const start = this.pos;
    let p = start + 1;
    let value = "";
    for (;;) {
      const c = this.code(p);
      if (c < 0 || c === 10 || c === 13) this.fail("unfinished string", start);
      if (c === quote) {
        p++;
        break;
      }
      if (c !== 92) {
        value += this.src[p];
        p++;
        continue;
      }
      // Escape sequence.
      p++;
      const e = this.code(p);
      switch (e) {
        case 97: value += "\x07"; p++; break; // \a
        case 98: value += "\b"; p++; break;
        case 102: value += "\f"; p++; break;
        case 110: value += "\n"; p++; break;
        case 114: value += "\r"; p++; break;
        case 116: value += "\t"; p++; break;
        case 118: value += "\v"; p++; break;
        case 10:
        case 13: {
          value += "\n";
          const f = this.code(p + 1);
          p += (f === 10 || f === 13) && f !== e ? 2 : 1;
          break;
        }
        case 120: { // \xXX
          const h1 = this.code(p + 1);
          const h2 = this.code(p + 2);
          if (!isHexDigit(h1) || !isHexDigit(h2)) this.fail("invalid \\x escape", p - 1);
          value += String.fromCharCode(parseInt(this.src.slice(p + 1, p + 3), 16));
          p += 3;
          break;
        }
        case 122: { // \z skips following whitespace
          p++;
          while (isSpace(this.code(p))) p++;
          break;
        }
        case 117: { // \u{XXXX}
          if (this.code(p + 1) !== 123) this.fail("invalid \\u escape", p - 1);
          let q = p + 2;
          while (isHexDigit(this.code(q))) q++;
          if (q === p + 2 || this.code(q) !== 125) this.fail("invalid \\u escape", p - 1);
          value += utf8Bytes(parseInt(this.src.slice(p + 2, q), 16));
          p = q + 1;
          break;
        }
        case -1:
          this.fail("unfinished string", start);
        default: {
          if (isDigit(e)) {
            let q = p;
            while (q < p + 3 && isDigit(this.code(q))) q++;
            const n = parseInt(this.src.slice(p, q), 10);
            if (n > 255) this.fail("decimal escape too large", p - 1);
            value += String.fromCharCode(n);
            p = q;
          } else {
            // \\ \" \' and, in Lua 5.1, any other character stands for itself.
            value += this.src[p];
            p++;
          }
        }
      }
    }
    this.pos = p;
    return { kind: "string", text: this.src.slice(start, p), start, end: p, value };
  }

  /** Luau interpolated string. Nested `{expr}` sections are lexed and swallowed. */
  readInterpolated(): Token {
    const start = this.pos;
    this.pos++;
    for (;;) {
      const c = this.code();
      if (c < 0) this.fail("unfinished interpolated string", start);
      if (c === 96) {
        this.pos++;
        break;
      }
      if (c === 92) {
        this.pos += 2;
        continue;
      }
      if (c === 123) {
        this.pos++;
        let depth = 0;
        for (;;) {
          this.skipTrivia();
          if (this.pos >= this.src.length) this.fail("unfinished interpolated string", start);
          const d = this.code();
          if (d === 125 && depth === 0) {
            this.pos++;
            break;
          }
          const tok = this.readToken();
          if (tok.text === "{") depth++;
          else if (tok.text === "}") depth--;
        }
        continue;
      }
      this.pos++;
    }
    return { kind: "istring", text: this.src.slice(start, this.pos), start, end: this.pos };
  }

  readNumber(): Token {
    const start = this.pos;
    let p = start;
    const hex = this.code(p) === 48 && (this.code(p + 1) === 120 || this.code(p + 1) === 88);
    if (hex) p += 2;
    for (;;) {
      const c = this.code(p);
      const isExp = hex ? c === 112 || c === 80 : c === 101 || c === 69;
      if (isExp && (this.code(p + 1) === 43 || this.code(p + 1) === 45)) {
        p += 2;
        continue;
      }
      if (isNameChar(c) || c === 46) {
        p++;
        continue;
      }
      break;
    }
    this.pos = p;
    return { kind: "number", text: this.src.slice(start, p), start, end: p };
  }

  readToken(): Token {
    const start = this.pos;
    const c = this.code();
    if (isNameStart(c)) {
      let p = start + 1;
      while (isNameChar(this.code(p))) p++;
      this.pos = p;
      const text = this.src.slice(start, p);
      return { kind: KEYWORDS.has(text) ? "keyword" : "name", text, start, end: p };
    }
    if (isDigit(c) || (c === 46 && isDigit(this.code(start + 1)))) return this.readNumber();
    if (c === 34 || c === 39) return this.readQuoted(c);
    if (c === 96) return this.readInterpolated();
    if (c === 91) {
      const level = this.longBracketLevel(start);
      if (level >= 0) {
        const [end, value] = this.readLongBracket(level);
        this.pos = end;
        return { kind: "longstring", text: this.src.slice(start, end), start, end, value };
      }
    }
    for (const op of OPS3) {
      if (this.src.startsWith(op, start)) return this.op(op);
    }
    for (const op of OPS2) {
      if (this.src.startsWith(op, start)) return this.op(op);
    }
    if (OPS1.has(this.src[start]!)) return this.op(this.src[start]!);
    this.fail(`unexpected character ${JSON.stringify(this.src[start])}`);
  }

  op(text: string): Token {
    const start = this.pos;
    this.pos += text.length;
    return { kind: "op", text, start, end: this.pos };
  }

  run(): LexResult {
    let shebangEnd = 0;
    if (this.code(0) === 35) {
      while (this.pos < this.src.length && this.code() !== 10 && this.code() !== 13) this.pos++;
      shebangEnd = this.pos;
    }
    for (;;) {
      this.skipTrivia();
      if (this.pos >= this.src.length) break;
      this.tokens.push(this.readToken());
    }
    return { tokens: this.tokens, comments: this.comments, shebangEnd };
  }
}

/** Precompiled Lua bytecode: \27Lua (PUC/LuaJIT \27LJ). Luau bytecode has no magic. */
export function isBinaryChunk(source: string): boolean {
  return source.charCodeAt(0) === 27;
}

export function lex(source: string): LexResult {
  if (isBinaryChunk(source)) {
    throw new LuaSyntaxError("input is precompiled bytecode; BLA-Lua works on source text", source, 0);
  }
  return new Lexer(source).run();
}

/** Tokens that compare equal when their run-time value is equal. */
export function tokenKey(t: Token): string {
  if (t.kind === "string" || t.kind === "longstring") return "s:" + t.value;
  return t.kind + ":" + t.text;
}
