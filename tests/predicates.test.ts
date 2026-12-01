import { describe, expect, it } from "vitest";
import { SeededPrng } from "../src/core/prng.js";
import { evaluateGuardSource, falseGuard } from "../src/shields/predicates.js";
import { availableRuntimes, luaAvailable, runLua } from "./helpers/lua.js";

describe("opaque predicates", () => {
  it("every generated guard is provably false (5000 seeds)", () => {
    for (let i = 0; i < 5000; i++) {
      const g = falseGuard(new SeededPrng(`guard-${i}`));
      const r = evaluateGuardSource(g);
      expect(r, g).toEqual({ provable: true, value: false });
    }
  });

  it("the number theory holds for every integer in range, not just sampled ones", () => {
    const forms: ((q: number) => boolean)[] = [
      (q) => [3, 5, 6].includes((q * q) % 7),
      (q) => [2, 3, 5, 6, 7].includes((q * q) % 8),
      (q) => (q * (q + 1)) % 2 === 1,
      (q) => (q * q * q - q) % 6 !== 0,
      (q) => (q * q) % 3 === 2,
      (q) => [2, 3].includes((q * q) % 5),
      (q) => (q * q) % 4 > 1,
      (q) => [2, 3, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15].includes((q * q) % 16),
      (q) => (q * q + 2) % 4 === 0,
    ];
    for (let q = 0; q <= 20000; q++) {
      for (const f of forms) expect(f(q)).toBe(false);
    }
  });

  it("evaluates with Lua precedence and floor modulo", () => {
    expect(evaluateGuardSource("-2 ^ 2").value).toBe(-4);
    expect(evaluateGuardSource("(-7) % 3").value).toBe(2);
    expect(evaluateGuardSource('#"abc" * 2 + 1').value).toBe(7);
    expect(evaluateGuardSource("1 == 1 and 2 or 3").value).toBe(2);
    expect(evaluateGuardSource("not (1 < 2)").value).toBe(false);
  });

  it("refuses anything that is not a closed literal expression", () => {
    for (const g of ["x == 1", "f() == 1", "#t == 0", "1.5 > 1", '"a" .. "b" == "ab"', "2 ^ 60 == 0"]) {
      expect(evaluateGuardSource(g).provable, g).toBe(false);
    }
  });

  it.skipIf(!luaAvailable())("real Lua agrees: guards are false in every runtime", () => {
    const guards = Array.from({ length: 300 }, (_, i) => falseGuard(new SeededPrng(`rt-${i}`)));
    const src = guards.map((g, i) => `if ${g} then print("TRUE ${i}") end`).join("\n") + '\nprint("checked")';
    for (const rt of availableRuntimes()) {
      const r = runLua(rt, src);
      expect(r, rt).toMatchObject({ ok: true, output: ["checked"] });
    }
  });
});
