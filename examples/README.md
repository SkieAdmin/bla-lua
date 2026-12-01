# Examples

## Protect the sample

```bash
npx bla-lua audit examples/hello.lua
npx bla-lua protect examples/hello.lua -o hello.protected.lua --flavor roblox
npx bla-lua verify examples/hello.lua hello.protected.lua
```

`hello.lua` is readable on purpose, and `audit` will tell you an LLM can read it as-is. In real use, run your obfuscator first and protect its output.

## Obfuscator, then BLA-Lua, in one command

```bash
npx bla-lua protect src/ -o dist/ --profile balanced \
  --obfuscate "lua ./Prometheus/cli.lua --preset Strong {input} --out {output}" \
  --manifest private/manifest.json
```

`{input}` and `{output}` are replaced with file paths for every `.lua` / `.luau` file under `src/`. Keep `private/manifest.json` out of your releases.

## Build script (Node)

`build.mjs` shows the API: obfuscate with any tool, protect, then verify.

```bash
node examples/build.mjs examples/hello.lua dist/hello.lua
```
