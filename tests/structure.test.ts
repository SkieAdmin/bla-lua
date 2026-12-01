import { describe, expect, it } from "vitest";
import { lex } from "../src/core/lexer.js";
import { analyzeStructure } from "../src/core/structure.js";

/** Source text of the token after which each boundary sits, with its index. */
function boundaryContext(src: string): string[] {
  const tokens = lex(src).tokens;
  const s = analyzeStructure(tokens);
  expect(s.ok).toBe(true);
  return s.boundaries.map((k) => `${tokens[k]!.text}@${tokens[k + 1]?.text ?? "EOF"}`);
}

describe("structure", () => {
  it("offers boundaries after ; and statement-closing end at top level", () => {
    expect(boundaryContext("local a = 1; local b = 2 do end print(a)")).toEqual([";@local", "end@print"]);
  });

  it("never offers boundaries inside loops or ordinary functions", () => {
    const src = "for i=1,2 do a(); end while x do b(); end repeat c(); until y local function f() d(); end g();";
    expect(boundaryContext(src)).toEqual(["end@while", "end@repeat", "end@g", ";@EOF"]);
  });

  it("offers boundaries inside immediately invoked functions (run once)", () => {
    const src = "return(function(...) local a=1; local b=2; if a then c(); end d() end)(...)";
    expect(boundaryContext(src)).toEqual([";@local", ";@if", ";@end", "end@d"]);
  });

  it("treats functions passed somewhere else as possibly hot", () => {
    expect(boundaryContext("connect(function() a(); b(); end)")).toEqual([]);
    expect(boundaryContext("local f = (function() a(); end) f()")).toEqual([]);
  });

  it("does not offer a boundary after a return", () => {
    const s = analyzeStructure(lex("local a = 1; return a;").tokens);
    expect(s.topLevelReturn).toBe(true);
    expect(s.boundaries.length).toBe(1);
  });

  it("does not split a loop header that contains a function", () => {
    expect(boundaryContext("while x == function() end do y() end z()")).toEqual(["end@z"]);
  });

  it("does not break before an operator after a function expression", () => {
    expect(boundaryContext("local s = function() end .. x; y()")).toEqual([";@y"]);
  });

  it("ignores ; inside table constructors", () => {
    expect(boundaryContext("local t = {1; 2; 3}; x()")).toEqual([";@x"]);
  });

  it("balances Luau if-expressions, which have no end", () => {
    const src = "local a = if x then 1 else 2; local b = if p then if q then 1 else 2 else 3; f(if c then d else e); do end g()";
    expect(boundaryContext(src)).toEqual([";@local", ";@f", ";@do", "end@g"]);
  });

  it("reports unbalanced input instead of guessing", () => {
    const s = analyzeStructure(lex("if x then print(1)").tokens);
    expect(s.ok).toBe(false);
    expect(s.boundaries).toEqual([]);
  });

  it("detects dialect features", () => {
    const f = analyzeStructure(lex("x += 1 local y = `a` type T = number goto skip ::skip:: local z <const> = 1").tokens).features;
    const names = f.map((x) => x.feature);
    expect(names).toEqual(expect.arrayContaining([
      "compound assignment (+=, ..=)", "interpolated strings (`...`)", "type aliases", "goto", "local attributes (<const>/<close>)",
    ]));
  });
});
