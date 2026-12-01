import { describe, expect, it } from "vitest";
import { lex, LuaSyntaxError, countLineBreaks } from "../src/core/lexer.js";

const kinds = (src: string): string[] => lex(src).tokens.map((t) => `${t.kind}:${t.text}`);
const values = (src: string): (string | undefined)[] => lex(src).tokens.map((t) => t.value);

describe("lexer", () => {
  it("splits names, keywords, numbers and longest-match operators", () => {
    expect(kinds("local x=a..b...c//d~=e::f::")).toEqual([
      "keyword:local", "name:x", "op:=", "name:a", "op:..", "name:b", "op:...", "name:c",
      "op://", "name:d", "op:~=", "name:e", "op:::", "name:f", "op:::",
    ]);
  });

  it("reads every number form across dialects", () => {
    const nums = lex("1 1.5 .5 1e10 1E-3 0xFF 0x1p4 0xA.8P-1 1ULL 0x10LL 2i 0b1010 1_000_000 3.").tokens;
    expect(nums.every((t) => t.kind === "number")).toBe(true);
    expect(nums.map((t) => t.text)).toEqual([
      "1", "1.5", ".5", "1e10", "1E-3", "0xFF", "0x1p4", "0xA.8P-1", "1ULL", "0x10LL", "2i", "0b1010", "1_000_000", "3.",
    ]);
    // In hex literals `e` is a digit, so `+` is a separate operator.
    expect(kinds("0x1e+1")).toEqual(["number:0x1e", "op:+", "number:1"]);
  });

  it("decodes escapes to the exact bytes Lua produces", () => {
    expect(values(String.raw`"\65\066\0067\255\0"`)).toEqual(["AB\x067\xff\x00"]);
    expect(values(String.raw`"\x41\u{48}\u{20AC}"`)).toEqual(["AH\xe2\x82\xac"]);
    expect(values(String.raw`"a\z   ` + "\n   b\"")).toEqual(["ab"]);
    expect(values('"a\\\nb"')).toEqual(["a\nb"]);
    expect(values(String.raw`'\'' "\"" "\\"`)).toEqual(["'", '"', "\\"]);
    expect(values(String.raw`"\a\b\f\n\r\t\v"`)).toEqual(["\x07\b\f\n\r\t\v"]);
    // Lua 5.1 reads an unknown escape as the character itself (5.2+ reject it).
    expect(values(String.raw`"\slash"`)).toEqual(["slash"]);
  });

  it("handles long strings, levels and the skipped first newline", () => {
    expect(values("[[\nabc]]")).toEqual(["abc"]);
    expect(values("[[\r\nabc]]")).toEqual(["abc"]);
    expect(values("[==[ a ]] ]=] b ]==]")).toEqual([" a ]] ]=] b "]);
    expect(values("[[a\r\nb\rc]]")).toEqual(["a\nb\nc"]);
    expect(kinds("t[ [[x]] ]")).toEqual(["name:t", "op:[", "longstring:[[x]]", "op:]"]);
  });

  it("collects comments without turning them into tokens", () => {
    const r = lex("a --[==[ long ]] ]==] b -- line\nc --[ not long\nd");
    expect(r.tokens.map((t) => t.text)).toEqual(["a", "b", "c", "d"]);
    expect(r.comments.map((c) => c.text)).toEqual(["--[==[ long ]] ]==]", "-- line", "--[ not long"]);
  });

  it("swallows Luau interpolated strings including nested braces and strings", () => {
    const r = lex("local s = `a {x} {`in {y}`} { {1}[1] } \\{lit}` .. z");
    expect(r.tokens.map((t) => t.kind)).toEqual(["keyword", "name", "op", "istring", "op", "name"]);
  });

  it("reads Luau compound assignment and type arrows", () => {
    expect(kinds("x += 1 y ..= s z //= 2 f: (number) -> number")).toContain("op:->");
    expect(kinds("x += 1")).toEqual(["name:x", "op:+=", "number:1"]);
    expect(kinds("x ..= s")).toEqual(["name:x", "op:..=", "name:s"]);
  });

  it("skips a shebang line", () => {
    const r = lex("#!/usr/bin/lua\nprint(1)");
    expect(r.shebangEnd).toBe(14);
    expect(r.tokens[0]!.text).toBe("print");
  });

  it("rejects bytecode and malformed input with a line number", () => {
    expect(() => lex("\x1bLuaQ\0")).toThrow(LuaSyntaxError);
    expect(() => lex('local a = "open\nb')).toThrow(/unfinished string \(line 1\)/);
    expect(() => lex("x = [[never closed")).toThrow(/unfinished long string/);
    expect(() => lex("a = 1\nb = $")).toThrow(/line 2/);
  });

  it("counts line breaks like Lua", () => {
    expect(countLineBreaks("a\nb\r\nc\n\rd\re")).toBe(4);
    expect(countLineBreaks("\n\n")).toBe(2);
  });
});
