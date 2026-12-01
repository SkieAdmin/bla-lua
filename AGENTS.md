# AGENTS.md: repository guide for coding agents

BLA-Lua (`bla-lua`) adds an anti-LLM layer to Lua-family scripts (Lua 5.1-5.5, LuaJIT, Luau/Roblox), usually after the author's own obfuscator has run. It inserts dead-code decoys behind provably false guards and never rewrites the original code. The design is in `docs/how-it-works.md`.

## Layout

- `src/core/lexer.ts`: permissive lexer for every dialect; tokens carry decoded string values. Sources are binary strings (`latin1` I/O).
- `src/core/structure.ts`: block/bracket stack, run-once statement boundaries, dialect feature detection.
- `src/core/prng.ts`: deterministic `SeededPrng` with `derive(label)` sub-streams.
- `src/core/tokens.ts`: heuristic LLM token estimate.
- `src/shields/predicates.ts`: false guards and the static guard evaluator.
- `src/shields/names.ts`: input naming-style detection and the decoy `NameGen`.
- `src/shields/bait.ts`: readable fake source carrying canaries.
- `src/shields/decoys/vm.ts`: phantom VM (encrypted bait + real decoder). `decoys/library.ts`: the other decoys.
- `src/shields/inject.ts`: block wrapper, decoy plan, ownership notice.
- `src/engine/protect.ts`: the pass; `verify.ts`: the proof; `audit.ts`: exposure report and canary tracing; `fingerprint.ts`: obfuscator banners; `runtime.ts`: interpreter-based output comparison.
- `src/cli-main.ts` / `src/cli.ts`: CLI. `src/mcp/server.ts`: MCP stdio server.

## Commands

```bash
npm install
pip install lupa      # real Lua runtimes for the equivalence tests
npm test
npm run build
node dist/cli.js protect tests/fixtures/vm-style.lua -o /tmp/out.lua --seed demo
```

## Contracts

- **A protected script must behave exactly like the original.** Any change to placement, decoys or guards needs a test in `tests/runtime-equivalence.test.ts` that runs real Lua, not only a structural assertion.
- **Injected code must be provably dead.** New guard forms need a proof in `docs/how-it-works.md`, a brute-force test, and support in `evaluateGuard`.
- **Decoys must compile in every dialect.** Use the common subset of Lua 5.1 and Luau: no `goto`, `//`, bitwise operators, `continue` or type annotations. `tests/decoys.test.ts` compiles every kind on every runtime.
- **Only run-once positions.** Never place blocks in loops or in functions that can be called more than once.
- **Fail closed.** If verification fails, protect throws; it never writes partial or unverified output.
- **Line numbers are an interface.** With `preserveLines` (default), no original token may change line.
- **Decoys stay inert and local.** No real third-party endpoints (decoy URLs use `.internal` or the author's `--domain`), and no harmful payloads, even in code that never runs.
