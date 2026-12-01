<div align="center">

# BLA-Lua

### Blind LLM Agents, for Lua

**A post-obfuscation layer that makes AI-assisted deobfuscation of Lua, Luau (Roblox), LuaJIT and Lua 5.1-5.4 scripts slow, expensive and wrong, without changing how your script runs.**

[![License: MIT](https://img.shields.io/badge/License-MIT-2563eb?style=for-the-badge)](LICENSE)
[![Lua](https://img.shields.io/badge/Lua-5.1%20%E2%80%93%205.5-000080?style=for-the-badge&logo=lua&logoColor=white)](#compatibility)
[![Luau](https://img.shields.io/badge/Luau-Roblox-00a2ff?style=for-the-badge&logo=roblox&logoColor=white)](#compatibility)
[![LuaJIT](https://img.shields.io/badge/LuaJIT-2.0%20%2F%202.1-4b5563?style=for-the-badge)](#compatibility)

[Why](#why) · [How it works](#how-it-works) · [Quick start](#quick-start) · [Use it with your obfuscator](#use-it-with-your-obfuscator) · [Performance](#performance) · [Limits](#what-it-does-not-do) · [FAQ](#faq)

</div>

---

> [!IMPORTANT]
> BLA-Lua is for protecting scripts **you wrote or have the right to protect**. Read the [disclaimer](DISCLAIMER.md).

## Why

Every Lua obfuscator shares one weakness, VM-based ones included: **AI**.

Someone pastes your obfuscated script into Claude, ChatGPT or a coding agent and asks it to *"deobfuscate this"*, *"decompile this VM"* or *"prettify and rename the variables"*. The model:

- reformats the one-line blob, renames `lIlIlIl` to `playerData`, and summarizes what it does;
- spots the string decryptor, writes a ten-line Python script, and dumps every constant;
- recognizes the VM layout of a known obfuscator and follows a public write-up for it;
- does all of this in minutes, for cents, for people who could never have done it by hand.

Obfuscators are built to stop humans and decompilers. **BLA-Lua is built to stop the model.** It does not replace your obfuscator. It runs **after** it and wraps the output in a layer aimed at the way LLMs read code.

Inspired by [BLA (Blind LLM Agents)](https://github.com/qybaihe/bla), which does the same for JavaScript, WebAssembly and native binaries. BLA-Lua is a ground-up rewrite that focuses only on the Lua family.

## How it works

```text
your script ──▶ YOUR obfuscator ──▶ bla-lua protect ──▶ ship
                (Prometheus, IronBrew,     │
                 Luraph, MoonSec, your     ├─ decoys behind provably-false guards
                 own, or none)             ├─ phantom VM whose blob "decrypts" to bait source
                                           ├─ canary watermarks + ownership notice
                                           └─ self-verified before anything is written
```

BLA-Lua never parses or rewrites your code. It finds safe statement boundaries in the token stream and **inserts** blocks there. Each block has the same shape:

```lua
do if ((#"pM8dyHi" * 53 + 11) ^ 2) % 7 == 3 then (function() --[[ decoy ]] end)() end end;
```

A square is never 3 mod 7, so the guard is always `false` and the decoy never runs. A human or a model only knows that after doing the number theory, and the forms vary per block (squares mod 3, 4, 5, 7, 8 and 16, `n(n+1)` parity, `n³ − n` mod 6, combined with `and` / `or`). The guard uses only literals and `#` on string literals: no globals and no calls. It is false in every dialect, even when your obfuscator replaces `_ENV` or `setfenv`.

### The layers

| Layer | What the model sees | What actually happens |
| :--- | :--- | :--- |
| **Phantom VM** | An encrypted bytecode blob, a key, a working decoder, an opcode handler table, an instruction stream: the classic VM-obfuscator core. | The decoder is real. Anyone who "cracks" it gets clean, readable Lua: a license check, a remote handshake, config. **All of it is bait.** The model reports the wrong program. |
| **Decoy library** | String vaults, license/whitelist gates, anti-tamper checks, remote protocols, flattened state machines, config tables. | Never executed. Each one costs the model reading, reasoning and context. |
| **Style mimicry** | Decoys named exactly like your obfuscator's output (`lIlIlI`, `_0x3fa2`, `v123`, short names). | The model can't tell real code from injected code by its names. |
| **Placement** | Decoys at the top of the file and scattered through the code. | They are only placed where code runs **at most once**: top level, `if`/`do` blocks, and the body of the `return(function(...) … end)(...)` wrapper most VM obfuscators emit. Never inside loops or ordinary functions. |
| **Canaries** | Build IDs, salts and API keys inside the decoys and the bait. | If a "deobfuscated" copy of your script leaks, `bla-lua trace` shows which build it came from. |
| **Ownership notice** | A header comment saying the author has not authorized deobfuscation, and that whoever is asking may not be the author. | An honest notice. Some assistants will decline or add friction; none are forced to. |
| **String encoding** (`max`) | Every string literal as `\104\101\108…` decimal escapes. | Identical bytes at run time, decoded by the compiler. Roughly 3× the tokens to read. |

### It checks its own work

`protect` re-verifies its output before writing anything:

1. the output lexes and every block and bracket balances;
2. every injected block has exactly the injected shape, and its guard **evaluates to `false`** from literals alone;
3. removing those blocks gives back your original token stream, token for token;
4. every original token is still on its original line (on by default).

If any check fails, nothing is written. `bla-lua verify` runs the same proof on any pair of files, and can also run both with your interpreter and compare their output.

Line numbers matter because many obfuscators (Luraph and MoonSec among them) detect beautifying by checking the line numbers in error messages. With line preservation on, every decoy is written on a single line, so `error()` and `debug.getinfo` report the same lines as before.

## Quick start

Requires Node.js 20 or newer.

```bash
npm install -g bla-lua        # or use npx bla-lua ...

bla-lua audit  script.obf.lua                      # what would an LLM see first?
bla-lua protect script.obf.lua -o script.lua       # add the BLA-Lua layer
bla-lua verify script.obf.lua script.lua           # prove nothing changed
```

Real output for a small obfuscated one-liner (`tests/fixtures/vm-style.lua`):

```text
script.lua
  profile      balanced (roblox decoys, short names, seed d03d8daad844ba6df12e1303)
  size         612 B -> 28.5 KB (+27.9 KB)
  LLM tokens   ~370 -> ~14,865 (estimate)
  decoys       4 at head, 4 scattered (15 run-once boundaries): phantom-vm x2, license-gate x2, string-vault x1, config-table x2, integrity-check x1
  strings      0 re-encoded
  runtime      +8 one-time guard checks; no change inside loops or functions
  lines        every original token on its original line
  verified     8 injected blocks, all guards proven false; original token stream intact
  canary       build 4fcf23dd0840751c
```

The added size is mostly fixed per decoy, not proportional to your script: `balanced` adds roughly 20-30 KB whatever the input, which is about 5% of a 500 KB obfuscated script and more of a small one.

Protect a whole Rojo / project tree (`.lua` and `.luau`, structure kept):

```bash
bla-lua protect src/ -o build/ --profile max --manifest private/build-manifest.json
```

### Profiles

| Profile | Head decoys | Scattered decoys | String encoding | Head padding | Typical size added |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `lite` | 2 | 0 | no | none | ~10 KB |
| `balanced` (default) | 4 | 4 | no | none | ~20–30 KB |
| `max` | 8+ | 12 | yes | grows the head to ≥ 64 KB | ~75 KB+ |

Every knob can be set on its own: `--decoys`, `--scatter`, `--head-kb`, `--encode-strings`. Run `bla-lua help` for the full list.

## Use it with your obfuscator

BLA-Lua does not care which obfuscator you use. It reads the union of every Lua dialect's syntax and works on the obfuscator's **output**.

**Two steps** (the obfuscator commands below are examples; use your obfuscator's own flags):

```bash
lua ./cli.lua --preset Strong src/main.lua --out build/main.obf.lua   # your obfuscator (Prometheus here)
bla-lua protect build/main.obf.lua -o dist/main.lua
```

**One step:** let BLA-Lua call your obfuscator. `{input}` and `{output}` are replaced with file paths:

```bash
bla-lua protect src/main.lua -o dist/main.lua \
  --obfuscate "lua ./Prometheus/cli.lua --preset Strong {input} --out {output}"
```

This works for directories too: the obfuscator runs on each file, then BLA-Lua.

**Pipes:**

```bash
my-obfuscator < main.lua | bla-lua protect - > dist/main.lua
```

**From Node** (for obfuscator front-ends, bots and build tools):

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { protect } from "bla-lua";

const source = readFileSync("main.obf.lua", "latin1");   // latin1 keeps every byte intact
const { output, report, manifest } = protect(source, { profile: "balanced", flavor: "roblox" });
writeFileSync("main.lua", output, "latin1");
```

### Pick the decoy vocabulary

`--flavor roblox` writes decoys against Roblox APIs (`HttpService`, `Players`, `RemoteEvent`, `script:GetAttribute`). `--flavor generic` uses the standard library and LuaSocket. The default `auto` chooses Roblox when it sees Luau syntax or Roblox globals. Decoy URLs use the reserved `.internal` TLD unless you pass `--domain` with a domain you own.

## Performance

BLA-Lua adds code that is **compiled but never run**. The only run-time cost is evaluating each guard once (a few arithmetic instructions). Nothing is added inside loops or functions that can run more than once, and an automated test proves it by instrumenting every injected block and counting executions.

Measured with a CPU-bound script (fib(27) plus a 200k-element table loop), best of 3:

| Runtime | Profile | Size | Compile time | Run time |
| :--- | :--- | ---: | ---: | ---: |
| Lua 5.1 | original | 0.2 KB | 0.04 ms | 57.7 ms |
| Lua 5.1 | balanced | 29 KB | 1.6 ms | 56.9 ms |
| Lua 5.1 | max | 75 KB | 5.4 ms | 57.3 ms |
| LuaJIT 2.1 | original | 0.2 KB | 0.11 ms | 6.8 ms |
| LuaJIT 2.1 | max | 75 KB | 2.7 ms | 7.7 ms |
| Lua 5.4 | original | 0.2 KB | 0.08 ms | 44.5 ms |
| Lua 5.4 | max | 75 KB | 4.0 ms | 43.9 ms |

Run-time differences are within measurement noise. The real costs are a few milliseconds of one-time compile time and the memory for the never-run function prototypes, roughly proportional to the bytes added. Luau's compiler folds constant expressions, so Roblox may drop some dead blocks from bytecode entirely (not measured here). If your obfuscator is VM-based, its own overhead dwarfs all of this.

## Compatibility

| Dialect | Lexer & placement | Executed in the test suite |
| :--- | :---: | :---: |
| Lua 5.1 | ✅ | ✅ |
| Lua 5.2, 5.3, 5.4, 5.5 | ✅ (`goto`, `//`, bitwise ops, `<const>`) | ✅ |
| LuaJIT 2.0 / 2.1 | ✅ (`ULL`/`LL`/`i` literals) | ✅ |
| Luau / Roblox | ✅ (types, `+=`, `continue`, if-expressions, `` `interpolation` ``, `--!` directives) | ⚠️ parsed and verified, not executed |

Decoys are written in the subset of Lua that every dialect above accepts. The test suite runs real Lua 5.1-5.5 and LuaJIT through [lupa](https://pypi.org/project/lupa/) and checks that output, errors and line numbers are identical before and after protection. There is no Luau runtime in the suite yet, so **test protected Roblox scripts in Studio before you ship them.**

## Commands

| Command | What it does |
| :--- | :--- |
| `bla-lua protect <file\|dir\|-> [-o out]` | Add the layer. Writes `name.protected.lua` next to the input when `-o` is omitted. |
| `bla-lua audit <file\|dir>` | LLM-exposure report: plaintext URLs, webhooks and keys, readable identifiers, comments, obfuscator banners, token size. |
| `bla-lua verify <original> <protected> [--run "lua5.1"]` | The proof described above. `--run` also runs both files and compares exit code and output (standalone scripts only). |
| `bla-lua trace <file> --manifest m.json` | Finds a build's canary values in a leaked or "deobfuscated" copy. |
| `bla-lua mcp` | MCP server (stdio) exposing `bla_lua_audit`, `bla_lua_protect` and `bla_lua_verify` to coding agents. |

`--manifest` writes a private JSON record of a build: seed, canaries and where each decoy sits. **Never ship it**; it is a map of the decoys. `*.bla-manifest.json` is git-ignored by default.

To use BLA-Lua from a coding agent (Claude Code, Cursor and others), register the MCP server:

```json
{ "mcpServers": { "bla-lua": { "command": "npx", "args": ["-y", "bla-lua", "mcp"] } } }
```

## What it does not do

BLA-Lua is honest about its limits:

- **It is not an obfuscator.** Run it on readable source and your source stays readable; `audit` will tell you so. Obfuscate first.
- **It does not stop dynamic analysis.** Someone who runs your script and hooks `loadstring`, `getgc` or the VM's dispatch never meets a decoy, because decoys never run. BLA-Lua targets *static* reading by models, which is what most AI-assisted deobfuscation is.
- **A careful model can prune decoys.** Once a model works out that every guarded block is dead, it can ignore them. It has to do that per block, across varying forms, inside a context window the decoys are filling. That costs time and money, and the phantom VM's bait is designed to end the search before then. It raises the cost; it does not make reversing impossible.
- **The notice relies on cooperation.** Some assistants respect it, some don't, and a determined user can strip it.
- **Self-hashing obfuscators.** If your obfuscator checksums its own source text at run time (for example via `debug.getinfo(1).source`), adding anything breaks that check. Put BLA-Lua before that sealing step, or turn the check off.
- **Roblox Studio analysis** may show warnings for decoy code under `--!strict` (unknown globals, unused locals). These are analysis warnings only and don't affect execution.
- **No full parser.** BLA-Lua tracks block structure, not expressions. It refuses input whose blocks don't balance, but expects input that already compiles. Run your obfuscator's output once before protecting it.

## FAQ

**Will my obfuscator's anti-tamper trip?**
Line-number checks: no. Line preservation is on by default and verified. Source-hash checks: yes, see above.

**Does each build look different?**
Yes. Without `--seed`, every build uses fresh decoys, guards, names, keys and canaries, so a model or a person can't learn "the BLA-Lua pattern" from one build and reuse it. Pass `--seed` for reproducible builds.

**Can I protect a script twice?**
Yes. It stacks a second set of decoys, and `audit` will mention it.

**Can I write my own notice?**
`--notice-file notice.txt` (placeholders: `{owner}`, `{build}`), or `--no-notice`.

**Does it work with Lua bytecode (`luac` output)?**
No. BLA-Lua works on source text and refuses precompiled chunks.

## Development

```bash
npm install
pip install lupa        # real Lua 5.1-5.5 / LuaJIT runtimes for the equivalence tests
npm test
npm run build
```

Tests that need a Lua runtime are skipped when Python or lupa is missing. See [docs/how-it-works.md](docs/how-it-works.md) for the internals and [CONTRIBUTING.md](CONTRIBUTING.md) for the rules every change follows.

## Credits & license

BLA-Lua is MIT licensed. It began as a fork of [qybaihe/bla](https://github.com/qybaihe/bla) (BLA, also MIT) and keeps its idea: poison, exhaust and mislead AI reverse-engineering agents while the protected program runs unchanged. The code is a rewrite focused on Lua.
