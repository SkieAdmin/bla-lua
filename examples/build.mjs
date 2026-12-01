// Example build step: (optionally) obfuscate, then protect with BLA-Lua, then verify.
// Usage: node examples/build.mjs <input.lua> <output.lua>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { protect, verifyProtected } from "bla-lua";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node examples/build.mjs <input.lua> <output.lua>");
  process.exit(2);
}

// 1. Obfuscate with your own tool here (Prometheus, IronBrew, an API, ...).
//    This example skips that step and protects the input directly.
const obfuscated = readFileSync(input, "latin1");

// 2. Protect. Sources are binary strings: read and write with "latin1".
const { output: protectedSource, report, manifest } = protect(obfuscated, {
  profile: "balanced",
  flavor: "auto",
});

// 3. protect() already self-verifies; verifying again is how you would check a file later.
const check = verifyProtected(obfuscated, protectedSource);
if (!check.ok) throw new Error(check.problems.join("; "));

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, protectedSource, "latin1");
writeFileSync(output + ".bla-manifest.json", JSON.stringify(manifest, null, 2)); // private: do not ship

console.log(`${output}: +${report.bytes.added} bytes, ${report.verify.injectedBlocks} decoys, build ${report.canary.buildId}`);
