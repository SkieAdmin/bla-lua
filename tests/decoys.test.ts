import { describe, expect, it } from "vitest";
import { SeededPrng } from "../src/core/prng.js";
import { generateBait } from "../src/shields/bait.js";
import { makeCanary, makeContext, type Flavor } from "../src/shields/context.js";
import { decoderSource, encodeBlob } from "../src/shields/decoys/vm.js";
import { DECOY_KINDS, decoyBody, wrapBlock } from "../src/shields/inject.js";
import { escaped, minify, str } from "../src/shields/lua.js";
import { NameGen, type NameStyle } from "../src/shields/names.js";
import { availableRuntimes, luaAvailable, runLua } from "./helpers/lua.js";

const STYLES: NameStyle[] = ["confusable", "hex", "short", "numbered", "readable"];

function ctxFor(flavor: Flavor, seed: string, style: NameStyle = "readable") {
  const prng = new SeededPrng(seed);
  return makeContext(prng, flavor, makeCanary(prng.derive("c")), "auth-core.internal", {
    style, prefix: "v", confusableAlphabet: "lI", sampleSize: 10,
  });
}

describe("decoys", () => {
  it("every decoy kind, flavor and name style compiles on every runtime, pretty and minified", () => {
    if (!luaAvailable()) return;
    const chunks: string[] = [];
    for (const flavor of ["roblox", "generic"] as const) {
      for (const style of STYLES) {
        const ctx = ctxFor(flavor, `compile-${flavor}-${style}`, style);
        const bait = generateBait(ctx);
        for (const kind of DECOY_KINDS) {
          for (const oneLine of [false, true]) {
            chunks.push(wrapBlock(kind, decoyBody(kind, ctx, bait), new SeededPrng(kind), oneLine).text);
          }
        }
      }
    }
    const src = chunks.join("\n") + '\nprint("all inert")';
    for (const rt of availableRuntimes()) {
      expect(runLua(rt, src), rt).toMatchObject({ ok: true, output: ["all inert"] });
    }
  });

  it("bait is valid Lua for both flavors", () => {
    if (!luaAvailable()) return;
    for (const flavor of ["roblox", "generic"] as const) {
      for (let i = 0; i < 5; i++) {
        const bait = generateBait(ctxFor(flavor, `bait-${i}`));
        expect(runLua("lua51", bait.source, "check"), bait.source).toMatchObject({ ok: true });
      }
    }
  });

  it("the phantom VM decoder really recovers the bait", () => {
    if (!luaAvailable()) return;
    for (const cipher of ["xor", "add"] as const) {
      const ctx = ctxFor("roblox", `vm-${cipher}`, "confusable");
      const bait = generateBait(ctx);
      const enc = encodeBlob(new SeededPrng(cipher), bait.source, cipher);
      const names = new NameGen({ style: "confusable", prefix: "v", confusableAlphabet: "lI", sampleSize: 0 }, new SeededPrng("n"));
      const src = `${decoderSource(names, cipher, "decode")}\nprint(decode(${escaped(enc.blob)}, ${str(enc.key)}))`;
      for (const rt of ["lua51", "lua54", "luajit21"] as const) {
        const r = runLua(rt, minify(src));
        expect(r.ok, r.error ?? "").toBe(true);
        expect(r.output[0]).toBe(bait.source);
      }
    }
  });

  it("bait carries the build canaries", () => {
    const ctx = ctxFor("generic", "canary-bait");
    const bait = generateBait(ctx);
    expect(bait.source).toContain(ctx.canary.buildId);
    expect(bait.source).toContain(ctx.canary.salt);
    expect(bait.source).toContain(ctx.canary.apiKey);
  });

  it("decoy URLs stay on the decoy domain", () => {
    for (const flavor of ["roblox", "generic"] as const) {
      const ctx = ctxFor(flavor, `urls-${flavor}`);
      const bait = generateBait(ctx);
      const all = bait.source + DECOY_KINDS.map((k) => decoyBody(k, ctx, bait)).join("\n");
      for (const url of all.match(/https?:\/\/[^"'\s]+/g) ?? []) {
        expect(new URL(url).hostname).toBe("auth-core.internal");
      }
    }
  });

  it("name generators never produce keywords or reserved globals and never repeat", () => {
    for (const style of STYLES) {
      const gen = new NameGen({ style, prefix: "v", confusableAlphabet: "lI", sampleSize: 0 }, new SeededPrng(style));
      const seen = new Set<string>();
      for (let i = 0; i < 400; i++) {
        const n = gen.next();
        expect(/^[A-Za-z_][A-Za-z0-9_]*$/.test(n), n).toBe(true);
        expect(["end", "do", "if", "or", "in", "game", "string"]).not.toContain(n);
        expect(seen.has(n)).toBe(false);
        seen.add(n);
      }
    }
  });
});
