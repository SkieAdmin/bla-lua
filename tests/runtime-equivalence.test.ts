/**
 * The contract that matters most: a protected script behaves exactly like the
 * original. Every fixture is run under real Lua runtimes (via lupa) before and
 * after protection, and the printed output, errors included, must match.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { protect, type ProtectOptions } from "../src/engine/protect.js";
import { availableRuntimes, luaAvailable, runLua, type LuaRun, type Runtime } from "./helpers/lua.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const read = (f: string): string => readFileSync(join(FIXTURES, f), "latin1");

interface Fixture {
  readonly file: string;
  /** Prints line numbers or error positions: needs preserveLines. */
  readonly lineSensitive?: boolean;
  readonly skip?: readonly Runtime[];
}

const FIXTURE_LIST: readonly Fixture[] = [
  { file: "basic.lua", lineSensitive: true },
  { file: "vm-style.lua" },
  { file: "many-locals.lua" },
  { file: "line-check.lua", lineSensitive: true },
  { file: "strings.lua", lineSensitive: true },
  { file: "crlf.lua", lineSensitive: true },
  { file: "goto.lua", skip: ["lua51"] },
];

interface Config {
  readonly name: string;
  readonly options: ProtectOptions;
  readonly allRuntimes?: boolean;
  readonly changesLines?: boolean;
}

const CONFIGS: readonly Config[] = [
  { name: "lite", options: { profile: "lite" } },
  { name: "balanced", options: { profile: "balanced" } },
  { name: "max/roblox/strip", options: { profile: "max", flavor: "roblox", stripComments: true, scatter: 64 }, allRuntimes: true },
  { name: "max/generic/readable", options: { profile: "max", flavor: "generic", names: "readable" } },
  { name: "multi-line decoys", options: { profile: "balanced", preserveLines: false, encodeStrings: true }, changesLines: true },
];

const runtimes = availableRuntimes();
const quick = runtimes.filter((r) => r === "lua51" || r === "lua54" || r === "luajit21");
const originals = new Map<string, LuaRun>();

function original(rt: Runtime, file: string): LuaRun {
  const key = `${rt}:${file}`;
  if (!originals.has(key)) originals.set(key, runLua(rt, read(file)));
  return originals.get(key)!;
}

describe.skipIf(!luaAvailable())("runtime equivalence on real Lua", () => {
  it("has runtimes to test against", () => {
    expect(runtimes.length).toBeGreaterThanOrEqual(3);
  });

  for (const fx of FIXTURE_LIST) {
    for (const cfg of CONFIGS) {
      if (cfg.changesLines && fx.lineSensitive) continue;
      it(`${fx.file} / ${cfg.name}`, () => {
        const src = read(fx.file);
        const { output, report } = protect(src, { seed: `${fx.file}:${cfg.name}`, ...cfg.options });
        expect(report.verify.ok).toBe(true);
        for (const rt of (cfg.allRuntimes ? runtimes : quick).filter((r) => !fx.skip?.includes(r))) {
          const before = original(rt, fx.file);
          expect(before.ok, `${rt} original: ${before.error}`).toBe(true);
          const after = runLua(rt, output);
          expect(after, `${rt}`).toEqual(before);
        }
      });
    }
  }

  it("injected blocks only sit where code runs at most once", () => {
    const src = [
      "local log = {}",
      "local function work(n) local s = 0; for i = 1, n do s = s + i; end; return s; end",
      "for i = 1, 3 do log[#log + 1] = work(i); end",
      "local f = function() local x = 1; return x; end",
      "for i = 1, 4 do f(); end",
      "(function(...) local a = 1; local b = 2; if a < b then log[#log + 1] = a + b; end; end)(1)",
      "while #log < 6 do log[#log + 1] = 0; end",
      "repeat local z = 1; until true",
      'print(table.concat(log, ","));',
    ].join("\n");
    const { output, manifest } = protect(src, { seed: "run-once", headDecoys: 1, scatter: 512 });
    const scattered = manifest.blocks.filter((b) => b.where === "scatter");
    expect(scattered.length).toBeGreaterThanOrEqual(5);
    // Replace every injected block with a counter, then count executions.
    let instrumented = output;
    for (const b of [...manifest.blocks].sort((x, y) => y.offset - x.offset)) {
      const block = instrumented.slice(b.offset, b.offset + b.length);
      expect(block.startsWith("do") && block.endsWith("end;")).toBe(true);
      instrumented = instrumented.slice(0, b.offset) + "do BLA_HITS = (BLA_HITS or 0) + 1 end;" + instrumented.slice(b.offset + b.length);
    }
    instrumented += '\nprint("hits", BLA_HITS)';
    for (const rt of quick) {
      const r = runLua(rt, instrumented);
      expect(r.ok, r.error ?? "").toBe(true);
      expect(r.output[0]).toBe("1,3,6,3,0,0");
      const hits = Number(r.output[1]!.split("\t")[1]);
      expect(hits).toBe(manifest.blocks.length); // each position ran exactly once, none ran in a loop
    }
  });
});
