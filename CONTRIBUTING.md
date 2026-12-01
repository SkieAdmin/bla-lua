# Contributing to BLA-Lua

Thanks for helping Lua developers keep their work out of one-click AI deobfuscation.

## Setup

```bash
npm install
pip install lupa   # Lua 5.1-5.5 and LuaJIT runtimes used by the equivalence tests
npm test
```

Without Python and lupa, the runtime tests are skipped, so run them before opening a pull request.

## Rules for every change

1. **Same behaviour, proven by running it.** A protected script must print, return, error and report line numbers exactly like the original. Add or extend a fixture in `tests/fixtures/` and the matrix in `tests/runtime-equivalence.test.ts`.
2. **Dead code must be provably dead.** Guards are checked by `evaluateGuard` and brute-force tests. Don't add a guard form you can't prove.
3. **Every dialect.** Decoys use the common subset of Lua 5.1 and Luau. If you add Luau- or 5.4-only syntax to the lexer or structure scanner, add a structure test for it.
4. **Deterministic.** Draw randomness from `SeededPrng`, through a `derive(label)` sub-stream for new concerns, so `--seed` builds stay reproducible.
5. **Honest reports.** If a pass skips something (strings it could not re-encode, no scatter points), say so in `warnings` or the report.

## Good first contributions

- Fixtures from real obfuscators (Prometheus, IronBrew 2 and others) for code you are allowed to share.
- A Luau runtime in CI, so Roblox-flavored output is executed and not only verified.
- New decoy kinds that read like real obfuscator internals.
