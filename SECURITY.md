# Security policy

## Scope

BLA-Lua is a defensive tool. Please report:

1. **Behaviour changes:** a valid script that behaves differently after `bla-lua protect` (output, errors, line numbers, performance inside loops).
2. **Verification gaps:** a protected file that `bla-lua verify` accepts although the original code was altered, or an injected block whose guard could be true.
3. **Lexer or structure bugs** that make BLA-Lua misplace a block or reject valid Lua.

## How to report

Open a GitHub issue or a private security advisory with a minimal script that reproduces the problem, the runtime (Lua 5.x, LuaJIT, Luau/Roblox) and the exact `bla-lua` command, including `--seed`.

Reports of the form "an LLM still recovered my script" are welcome as issues, ideally with the prompt that worked. They help improve the decoys, but they are not vulnerabilities: see "What it does not do" in the README.
