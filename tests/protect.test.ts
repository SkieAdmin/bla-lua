import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lex, LuaSyntaxError } from "../src/core/lexer.js";
import { protect, ProtectionError } from "../src/engine/protect.js";
import { verifyProtected } from "../src/engine/verify.js";
import { traceCanaries } from "../src/engine/audit.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const read = (f: string): string => readFileSync(join(FIXTURES, f), "latin1");

describe("protect", () => {
  it("is reproducible from a seed and different without one", () => {
    const src = read("basic.lua");
    const a = protect(src, { seed: "same" }).output;
    const b = protect(src, { seed: "same" }).output;
    const c = protect(src, { seed: "other" }).output;
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(protect(src).output).not.toBe(protect(src).output);
  });

  it("self-verifies and reports every injected block", () => {
    const { output, report, manifest } = protect(read("vm-style.lua"), { seed: "v", profile: "max" });
    expect(report.verify.ok).toBe(true);
    expect(report.verify.injectedBlocks).toBe(report.headBlocks + report.scatteredBlocks);
    expect(report.scatteredBlocks).toBeGreaterThan(0); // the IIFE body is run-once code
    expect(report.lines.preserved).toBe(true);
    expect(report.lines.protected).toBe(report.lines.original);
    for (const b of manifest.blocks) {
      const text = output.slice(b.offset, b.offset + b.length);
      expect(text.startsWith("do if")).toBe(true);
      expect(text.endsWith("end;")).toBe(true);
    }
    expect(verifyProtected(read("vm-style.lua"), output).ok).toBe(true);
  });

  it("keeps a shebang and Luau --! directives first", () => {
    const shebang = protect("#!/usr/bin/env lua\nprint(1)\n", { seed: "s" }).output;
    expect(shebang.startsWith("#!/usr/bin/env lua\n--[[ This file is protected by BLA-Lua.")).toBe(true);
    const luau = protect(read("luau-syntax.luau"), { seed: "s" }).output;
    expect(luau.startsWith("--!strict\n--!optimize 2\n--[[")).toBe(true);
  });

  it("handles Luau syntax and refuses to re-encode strings next to type annotations", () => {
    const r = protect(read("luau-syntax.luau"), { seed: "luau", profile: "max" });
    expect(r.report.options.flavor).toBe("roblox");
    expect(r.report.stringsEncoded).toBe(0);
    expect(r.report.warnings.join(" ")).toMatch(/type annotations/);
    expect(r.report.verify.ok).toBe(true);
    expect(r.report.verify.linesPreserved).toBe(true);
    expect(r.report.dialectFeatures.map((f) => f.dialects)).toContain("Luau");
  });

  it("re-encodes strings to the same bytes", () => {
    const src = read("strings.lua");
    const r = protect(src, { seed: "enc", encodeStrings: true });
    expect(r.report.stringsEncoded).toBeGreaterThan(5);
    const before = lex(src).tokens.filter((t) => t.value !== undefined).map((t) => t.value);
    const after = lex(r.output).tokens.filter((t) => t.value !== undefined).map((t) => t.value);
    for (const v of before) expect(after).toContain(v);
    expect(r.output).toContain("\\104\\097\\115"); // "has" from the [==[ ]==] literal
  });

  it("strips comments but keeps directives and line numbers", () => {
    const r = protect(read("crlf.lua"), { seed: "c", stripComments: true, notice: false });
    expect(r.report.commentsStripped).toBe(2);
    expect(r.output).not.toContain("a comment");
    expect(r.report.verify.linesPreserved).toBe(true);
  });

  it("supports a custom notice or none", () => {
    const custom = protect("print(1)", { seed: "n", notice: "Owned by {owner}; build {build}", owner: "Studio X" });
    expect(custom.output).toMatch(/^--\[\[ Owned by Studio X; build [0-9a-f]{16} \]\]/);
    const none = protect("print(1)", { seed: "n", notice: false });
    expect(none.output).not.toContain("BLA-Lua");
  });

  it("borrows the identifier style of the input", () => {
    const src = "local lIlIlIl,IlIllII,llIIlIl,IIlIlIl=1,2,3,4;print(lIlIlIl+IlIllII+llIIlIl+IIlIlIl);";
    const r = protect(src, { seed: "mimic" });
    expect(r.report.nameStyle).toBe("confusable");
    const names = lex(r.output).tokens.filter((t) => t.kind === "name").map((t) => t.text);
    expect(names.filter((n) => /^[lI][lI1]{6,}$/.test(n)).length).toBeGreaterThan(20);
  });

  it("grows the head region for the max profile", () => {
    const r = protect("print(1)", { seed: "h", profile: "max" });
    expect(r.report.bytes.added).toBeGreaterThan(64 * 1024);
  });

  it("plants canaries that survive decoding", () => {
    const r = protect("print(1)", { seed: "canary", headDecoys: 6 });
    expect(traceCanaries(r.output, r.manifest.canaryValues).length).toBeGreaterThanOrEqual(2);
    expect(r.output).toContain(r.report.canary.buildId);
  });

  it("refuses invalid Lua and bytecode", () => {
    expect(() => protect('print("x)')).toThrow(LuaSyntaxError);
    expect(() => protect("\x1bLuaQ\x00")).toThrow(LuaSyntaxError);
    expect(() => protect("if x then print(1)")).toThrow(ProtectionError);
    expect(() => protect("if x then print(1)")).toThrow(/do not balance/);
  });

  it("works on an empty file and on a file that is only comments", () => {
    expect(protect("", { seed: "e" }).report.verify.ok).toBe(true);
    expect(protect("-- nothing here\n", { seed: "e" }).report.verify.ok).toBe(true);
  });

  it("never scatters after a top-level return", () => {
    const r = protect("local a = 1; local b = 2; return a + b;", { seed: "r", scatter: 50 });
    expect(r.output.trimEnd().endsWith("return a + b;")).toBe(true);
  });
});

describe("verify", () => {
  it("rejects a protected file whose original code was changed", () => {
    const src = read("basic.lua");
    const { output } = protect(src, { seed: "t" });
    expect(verifyProtected(src, output.replace("hi ", "HI ")).ok).toBe(false);
  });

  it("rejects an injected block whose guard is not provably false", () => {
    const src = "print(1)";
    const { output } = protect(src, { seed: "g", headDecoys: 1, notice: false });
    const tampered = output.replace(/^do if.*?then\(function/, "do if true then(function");
    expect(tampered).not.toBe(output);
    const r = verifyProtected(src, tampered);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/not provably false/);
  });

  it("detects moved lines", () => {
    const src = "local a = 1\nprint(a)\n";
    const { output } = protect(src, { seed: "l", preserveLines: false });
    const r = verifyProtected(src, output);
    expect(r.ok).toBe(true);
    expect(r.linesPreserved).toBe(false);
  });

  it("accepts original code that happens to look like an injected block", () => {
    const src = 'do if (#"ab" ^ 2) % 7 == 6 then (function() print("never") end)() end end; print(1)';
    const { output } = protect(src, { seed: "x" });
    const r = verifyProtected(src, output);
    expect(r.ok).toBe(true);
  });
});
