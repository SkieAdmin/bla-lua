# How BLA-Lua works

This is the internal design, for contributors and for anyone who wants to check the safety claims in the README. Code paths are relative to `src/`.

## Pipeline

```text
source (binary string, one char per byte)
  │
  ├─ core/lexer.ts       tokens + comments for the union of Lua 5.1-5.4, LuaJIT and Luau
  ├─ core/structure.ts   block/bracket stack → run-once statement boundaries
  ├─ shields/names.ts    dominant identifier style of the input
  │
  ├─ shields/bait.ts     readable fake "original source" carrying the canaries
  ├─ shields/decoys/*    decoy bodies (phantom VM, vault, gates, …)
  ├─ shields/inject.ts   wraps each body in  do if <false guard> then (function() … end)() end end;
  │
  ├─ engine/protect.ts   plans edits, applies them, then
  └─ engine/verify.ts    proves the result (protect throws if this fails)
```

Sources stay binary strings end to end (`latin1` I/O), so bytes inside the obfuscator's string literals, including invalid UTF-8, are never re-encoded.

## Lexing

`lex()` accepts the union of every dialect's token grammar: long brackets of any level, all escape forms (`\ddd`, `\xXX`, `\z`, `\u{…}`, and Lua 5.1's unknown-escape-is-the-char rule), hex floats, LuaJIT `ULL`/`LL`/`i` suffixes, Luau `0b` literals and `_` separators, compound assignment, `->`, `::`, `` `interpolated {strings}` `` (nested expressions are lexed and swallowed), and a leading `#` line. String tokens carry their decoded byte value, so string literals can be compared by value after re-encoding.

`goto`, `continue`, `type` and `export` are lexed as names. They never open or close blocks, and they are valid identifiers in other dialects.

## Where a block may go

`analyzeStructure()` keeps a stack of open blocks (`function`, `do`, loop `do`, `if`, `repeat`), brackets, `while`/`for` headers (closed by their `do`) and Luau if-expressions (closed by their `else`, with no `end`). It tells a Luau `if` expression from an `if` statement by the previous token: after `=`, `(`, `,`, an operator, `return`, `then`/`else` of another if-expression, and so on, it is an expression.

A boundary after token *k* is offered only when all of these hold:

- token *k* is `;`, or an `end` followed by a token that can start a statement (a name, `local`, `function`, `if`, `do`, `while`, `for`, `repeat`, `return`, `break`, `(`, `::`, `@`) and not by `;`;
- the top of the stack is a block, not a bracket, header or if-expression, and that block has not already seen `return`/`break` (those must be its last statement);
- the block is not a loop body, and no enclosing frame is a loop or a function that might run more than once. The exception is a function that is immediately invoked, `(function(...) … end)(…)` with call arguments right after its closing paren, when it sits in run-once code itself. That is how most VM obfuscators wrap their output, so its body gets boundaries too.

Code at such a boundary runs at most once per load of the script. `tests/runtime-equivalence.test.ts` checks this by replacing every injected block with a counter and asserting each one ran exactly once.

If the stack does not balance, protect refuses the input instead of guessing.

## The injected block

```lua
do if G then (function() BODY end)() end end;
```

- A complete statement, so it is valid at any boundary. The trailing `;` keeps a following `(` from being read as a call, and `;;` never appears (Lua 5.1 rejects empty statements).
- No locals in the enclosing function. Lua 5.1 allows only 200 active locals per function, and obfuscator output often uses most of them (`tests/fixtures/many-locals.lua` has 190).
- The body is its own function prototype: no upvalues, its own register and constant budget, and the jump over it is a handful of instructions (Luau and Lua 5.1 both cap jump distance).
- `G` is false (below), so the closure is never even created.

With `preserveLines` (default) every block is minified onto one line. The minifier re-lexes each pair of adjacent tokens to decide whether they need a space, so it can never fuse `-` `-` into a comment or `[` `[` into a long string.

## Guards

`shields/predicates.ts` builds `G` from an integer term `q` and a form that is false for every integer:

| Form | Why it is false |
| :--- | :--- |
| `q² mod 7 ∈ {3,5,6}` | squares mod 7 are 0, 1, 2, 4 |
| `q² mod 8 ∈ {2,3,5,6,7}` | squares mod 8 are 0, 1, 4 |
| `q² mod 16 ∉ {0,1,4,9}` | squares mod 16 are 0, 1, 4, 9 |
| `q² mod 3 = 2`, `q² mod 5 ∈ {2,3}`, `q² mod 4 > 1` | quadratic residues |
| `q(q+1) mod 2 = 1` | product of consecutive integers is even |
| `(q³ − q) mod 6 ≠ 0` | product of three consecutive integers |
| `(q² + 2) mod 4 = 0` | q² mod 4 ∈ {0, 1} |

`q` is built from integer literals and `#"string literal"`, e.g. `(#"pM8dyHi" * 53 + 11)`. Forms are sometimes combined (`F1 or F2`, `q > 0 and F`).

Why this is safe in every dialect:

- no global lookups or calls, so a replaced `_ENV`, `setfenv` sandbox or hooked `string` library cannot change it;
- `#` on a string and arithmetic on numbers never consult metatables;
- every intermediate value stays below 2^53, so doubles (5.1, LuaJIT, Luau) and 64-bit integers (5.3+) agree;
- `%` is floor modulo in every dialect, and the evaluator implements it the same way.

`evaluateGuard()` is a small Pratt evaluator over the guard's tokens with Lua precedence. It only accepts literals, `#`, arithmetic, comparison and logic, and it rejects anything that leaves the exact integer range. Tests check 5000 generated guards with the evaluator, brute-force every form for q ≤ 20000, and run 300 guards in every real runtime.

## Verification

`verifyProtected(original, protected)`:

1. lexes both, and requires the protected file to balance;
2. finds every candidate block: `do if … then ( function ( ) … end ) ( ) end end ;` at a block position, using the bracket/block match table, with a guard the evaluator proves `false`;
3. fast path: skip every candidate and compare the remaining token keys with the original. String literals compare by decoded value, everything else by text;
4. if the original itself contains a block of that exact shape, a depth-first search over (original index, output index) states branches at each candidate between "injected" and "original";
5. when the fast path succeeds, compares each original token's start line and line-break count with its counterpart.

`protect()` runs this on its own output and throws `ProtectionError` if the proof fails, lines moved while `preserveLines` is on, or the number of blocks found differs from the number inserted.

## String encoding

With `encodeStrings`, each quoted or long string of at most `maxEncodedStringBytes` bytes is rewritten as `"\ddd\ddd…"`, which every dialect decodes to the same bytes at compile time. With `preserveLines`, a byte 10 that came from a source line break is written as `\` followed by a newline, so line counts match. Literals whose line breaks carry no byte (the skipped first newline of a long string, `\z`) are left alone. String encoding is skipped entirely when Luau type annotations are present, because singleton string types live in the same token stream.

## Bait and the phantom VM

`generateBait()` writes a readable, valid Lua program (Roblox or generic flavor): a config table carrying the build canaries, a hash function, an HTTP license check against the decoy domain, a remote handshake and a heartbeat. It uses only `.internal` hostnames (or `--domain`) and never runs.

`phantomVm()` encrypts the bait with a random key (XOR or additive, per block) and emits the blob, the key, a correct arithmetic-only decoder, an opcode handler table built from real VM-style operations, a random instruction stream, and a `(loadstring or load)(decode(blob, key))` call. `tests/decoys.test.ts` runs the decoder in real Lua and checks it returns the bait byte for byte.

## Determinism

Everything random comes from `SeededPrng` (Mulberry32 keyed by SHA-256), with independent sub-streams per concern (`canary`, `domain`, `decoys`, `guards`, `plan`, per-decoy names). Same seed and options give the same output. Without `--seed`, a random seed is drawn per run.
