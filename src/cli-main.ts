/**
 * bla-lua command line.
 *
 *   bla-lua protect <file|dir|-> [-o out] [options]
 *   bla-lua audit   <file>
 *   bla-lua verify  <original> <protected> [--run "<interpreter>"]
 *   bla-lua trace   <file> --manifest <manifest.json>
 *   bla-lua mcp
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { audit, traceCanaries, type AuditReport } from "./engine/audit.js";
import { protect, ProtectionError, type Manifest, type ProtectOptions, type ProtectReport, type Profile } from "./engine/protect.js";
import { compareRuntime } from "./engine/runtime.js";
import { verifyProtected, type VerifyReport } from "./engine/verify.js";
import { LuaSyntaxError } from "./core/lexer.js";
import { PRODUCT, VERSION } from "./identity.js";
import { runMcpServer } from "./mcp/server.js";

const HELP = `${PRODUCT} ${VERSION}: blind LLMs to your obfuscated Lua / Luau.

Usage
  bla-lua protect <input> [-o <output>] [options]   Add the BLA-Lua layer
  bla-lua audit <input> [--json]                    What would an LLM see first?
  bla-lua verify <original> <protected> [--run <cmd>] [--json]
  bla-lua trace <file> --manifest <manifest.json>   Find this build's canaries in a leak
  bla-lua mcp                                       Run as an MCP server (stdio)

<input> is a .lua/.luau file, a directory (needs -o <dir>), or - for stdin.

Protect options
  -p, --profile <lite|balanced|max>   Preset (default: balanced)
      --flavor <auto|roblox|generic>  Decoy vocabulary (default: auto)
      --seed <text>                   Reproducible build (default: random per run)
      --obfuscate "<cmd>"             Run your obfuscator first; {input} and {output}
                                      are replaced with file paths
      --decoys <n>                    Decoy blocks at the head of the file
      --scatter <n>                   Decoy blocks scattered through run-once code
      --head-kb <n>                   Grow the head region to at least n KB
      --encode-strings / --no-encode-strings
      --strip-comments                Remove comments (keeps --! directives, line numbers)
      --no-preserve-lines             Allow multi-line (more readable) decoys
      --no-notice                     Omit the ownership notice
      --notice-file <path>            Custom notice ({owner} and {build} placeholders)
      --owner <name>                  Name used in the notice
      --domain <host>                 Hostname for decoy URLs (default: *.internal)
      --names <mimic|readable>        Decoy identifier style (default: mimic)
      --manifest <path>               Write the private build manifest (do not ship it)
      --in-place                      Overwrite the input file
      --json                          Print the report as JSON

Verify options
      --run "<cmd>"                   Also run both files with this interpreter
                                      (e.g. "lua5.1", "luajit", "luau") and compare output
`;

type Flags = Map<string, string | true>;

const VALUE_FLAGS = new Set([
  "-o", "--output", "-p", "--profile", "--flavor", "--seed", "--obfuscate", "--decoys", "--scatter",
  "--head-kb", "--notice-file", "--owner", "--domain", "--names", "--manifest", "--run", "--timeout",
]);
const ALIASES: Record<string, string> = { "-o": "--output", "-p": "--profile" };

function parseArgs(argv: readonly string[]): { positional: string[]; flags: Flags } {
  const positional: string[] = [];
  const flags: Flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-" || !a.startsWith("-")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const raw = eq > 0 ? a.slice(0, eq) : a;
    const name = ALIASES[raw] ?? raw;
    if (VALUE_FLAGS.has(raw)) {
      const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (value === undefined) throw new UsageError(`${raw} needs a value`);
      flags.set(name, value);
    } else {
      flags.set(name, true);
    }
  }
  return { positional, flags };
}

class UsageError extends Error {}

function str(flags: Flags, name: string): string | undefined {
  const v = flags.get(name);
  return typeof v === "string" ? v : undefined;
}

function int(flags: Flags, name: string): number | undefined {
  const v = str(flags, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new UsageError(`${name} must be a non-negative integer`);
  return n;
}

function protectOptions(flags: Flags): ProtectOptions {
  const profile = str(flags, "--profile");
  if (profile && !["lite", "balanced", "max"].includes(profile)) throw new UsageError("--profile must be lite, balanced or max");
  const flavor = str(flags, "--flavor");
  if (flavor && !["auto", "roblox", "generic"].includes(flavor)) throw new UsageError("--flavor must be auto, roblox or generic");
  const names = str(flags, "--names");
  if (names && !["mimic", "readable"].includes(names)) throw new UsageError("--names must be mimic or readable");
  const noticeFile = str(flags, "--notice-file");
  const headKb = int(flags, "--head-kb");
  let encodeStrings: boolean | undefined;
  if (flags.has("--encode-strings")) encodeStrings = true;
  if (flags.has("--no-encode-strings")) encodeStrings = false;
  return {
    profile: profile as Profile | undefined,
    flavor: flavor as ProtectOptions["flavor"],
    seed: str(flags, "--seed"),
    preserveLines: !flags.has("--no-preserve-lines"),
    notice: flags.has("--no-notice") ? false : noticeFile ? readFileSync(noticeFile, "utf8") : undefined,
    owner: str(flags, "--owner"),
    headDecoys: int(flags, "--decoys"),
    scatter: int(flags, "--scatter"),
    headBytes: headKb !== undefined ? headKb * 1024 : undefined,
    encodeStrings,
    stripComments: flags.has("--strip-comments") ? true : undefined,
    decoyDomain: str(flags, "--domain"),
    names: names as ProtectOptions["names"],
  };
}

const LUA_EXT = new Set([".lua", ".luau"]);

function listLuaFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile() && LUA_EXT.has(extname(entry.name).toLowerCase())) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** Run the user's obfuscator command on `input`, returning the obfuscated source. */
function runObfuscator(template: string, input: string): string {
  const work = mkdtempSync(join(tmpdir(), "bla-lua-obf-"));
  try {
    const output = join(work, "obfuscated" + (extname(input) || ".lua"));
    const quote = (p: string): string => `"${p.replace(/"/g, '\\"')}"`;
    const command = template.replaceAll("{input}", quote(resolve(input))).replaceAll("{output}", quote(output));
    if (!template.includes("{output}")) throw new UsageError("--obfuscate command must contain {output}");
    const r = spawnSync(command, { shell: true, stdio: ["ignore", "inherit", "inherit"] });
    if (r.status !== 0) throw new Error(`obfuscator exited with status ${r.status ?? "unknown"}: ${command}`);
    if (!existsSync(output)) throw new Error(`obfuscator did not write ${output}`);
    return readFileSync(output, "latin1");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** script.lua -> script.protected.lua, script.luau -> script.protected.luau */
function defaultOutputPath(input: string): string {
  const ext = extname(input);
  return LUA_EXT.has(ext.toLowerCase()) ? input.slice(0, -ext.length) + ".protected" + ext : input + ".protected.lua";
}

function kb(n: number): string {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}

function printProtectReport(file: string, r: ProtectReport): void {
  const kinds = Object.entries(r.decoyKinds).map(([k, n]) => `${k} x${n}`).join(", ");
  const lines = [
    `${file}`,
    `  profile      ${r.options.profile} (${r.options.flavor} decoys, ${r.nameStyle} names, seed ${r.options.seed})`,
    `  size         ${kb(r.bytes.original)} -> ${kb(r.bytes.protected)} (+${kb(r.bytes.added)})`,
    `  LLM tokens   ~${r.estimatedTokens.original.toLocaleString("en-US")} -> ~${r.estimatedTokens.protected.toLocaleString("en-US")} (estimate)`,
    `  decoys       ${r.headBlocks} at head, ${r.scatteredBlocks} scattered (${r.runOnceBoundaries} run-once boundaries): ${kinds}`,
    `  strings      ${r.stringsEncoded} re-encoded${r.commentsStripped ? `, ${r.commentsStripped} comments stripped` : ""}`,
    `  runtime      +${r.guardEvaluations} one-time guard checks; no change inside loops or functions`,
    `  lines        ${r.lines.preserved ? "every original token on its original line" : "not preserved (--no-preserve-lines)"}`,
    `  verified     ${r.verify.injectedBlocks} injected blocks, all guards proven false; original token stream intact`,
    `  canary       build ${r.canary.buildId}`,
  ];
  if (r.obfuscators.length > 0) lines.push(`  input        looks like ${r.obfuscators.join(", ")}`);
  for (const w of r.warnings) lines.push(`  warning      ${w}`);
  console.log(lines.join("\n"));
}

function printAudit(file: string, a: AuditReport): void {
  const out = [
    `${file}: LLM exposure ${a.exposure.toUpperCase()}`,
    `  ${kb(a.bytes)}, ${a.lines} lines (longest ${a.longestLine.toLocaleString("en-US")} chars), ~${a.estimatedTokens.toLocaleString("en-US")} tokens (estimate)`,
    `  identifiers: ${a.identifiers.distinct} distinct, ${a.identifiers.readable} readable`,
    `  structure: ${a.structureOk ? `balanced, ${a.runOnceBoundaries} run-once boundaries` : "unbalanced"}${a.topLevelReturn ? ", ends with return" : ""}`,
  ];
  if (a.obfuscators.length > 0) out.push(`  obfuscator: ${a.obfuscators.map((o) => `${o.name} ("${o.evidence}")`).join("; ")}`);
  if (a.dialectFeatures.length > 0) out.push(`  dialect: ${a.dialectFeatures.map((f) => `${f.feature} [${f.dialects}]`).join(", ")}`);
  for (const f of a.findings) out.push(`  [${f.severity}] ${f.title}: ${f.detail}`);
  for (const p of a.plaintext.slice(0, 10)) out.push(`    ${p.category}: ${p.sample}`);
  console.log(out.join("\n"));
}

function printVerify(r: VerifyReport, runtime?: ReturnType<typeof compareRuntime>): void {
  const out = [
    `verify: ${r.ok ? "OK" : "FAILED"}`,
    `  tokens: ${r.originalTokens} original, ${r.protectedTokens} protected`,
    `  injected blocks: ${r.injectedBlocks} (guards proven false: ${r.guardsProvenFalse})`,
    `  line numbers: ${r.linesPreserved === null ? "not checked" : r.linesPreserved ? "preserved" : "changed"}`,
  ];
  for (const p of r.problems) out.push(`  problem: ${p}`);
  if (runtime) {
    out.push(`  run (${runtime.command}): ${runtime.equal ? "identical exit code and output" : "DIFFERENT"}`);
    if (!runtime.equal) {
      out.push(`    original: status ${runtime.original.status}, ${runtime.original.stdout.length} bytes stdout${runtime.original.timedOut ? ", timed out" : ""}`);
      out.push(`    protected: status ${runtime.protected.status}, ${runtime.protected.stdout.length} bytes stdout${runtime.protected.timedOut ? ", timed out" : ""}`);
    }
  }
  console.log(out.join("\n"));
}

function writeManifest(path: string, manifest: Manifest | Manifest[]): void {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.error(`manifest written to ${path} (private: it shows where the decoys are; do not ship it)`);
}

function cmdProtect(positional: string[], flags: Flags): number {
  const input = positional[0];
  if (!input) throw new UsageError("protect needs an input file, directory or -");
  const output = str(flags, "--output");
  const json = flags.has("--json");
  const obfuscate = str(flags, "--obfuscate");
  const manifestPath = str(flags, "--manifest");
  const options = protectOptions(flags);

  if (input === "-") {
    if (obfuscate) throw new UsageError("--obfuscate needs a file input");
    const source = readFileSync(0, "latin1");
    const r = protect(source, options);
    if (output) writeFileSync(output, r.output, "latin1");
    else process.stdout.write(Buffer.from(r.output, "latin1"));
    if (manifestPath) writeManifest(manifestPath, r.manifest);
    if (json) console.error(JSON.stringify(r.report, null, 2));
    return 0;
  }

  if (!existsSync(input)) throw new UsageError(`no such file or directory: ${input}`);
  if (statSync(input).isDirectory()) {
    if (!output) throw new UsageError("protecting a directory needs -o <output directory>");
    if (resolve(output) === resolve(input)) throw new UsageError("output directory must differ from the input directory");
    const files = listLuaFiles(input);
    if (files.length === 0) throw new UsageError(`no .lua or .luau files under ${input}`);
    const manifests: Manifest[] = [];
    const reports: (ProtectReport & { file: string })[] = [];
    for (const file of files) {
      const rel = relative(input, file);
      const source = obfuscate ? runObfuscator(obfuscate, file) : readFileSync(file, "latin1");
      // Each file gets its own seed derived from the run seed, so files differ from each other.
      const seed = options.seed ? `${options.seed}:${rel}` : undefined;
      const r = protect(source, { ...options, seed });
      const dest = join(output, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, r.output, "latin1");
      manifests.push(r.manifest);
      reports.push({ ...r.report, file: rel });
      if (!json) printProtectReport(dest, r.report);
    }
    if (manifestPath) writeManifest(manifestPath, manifests);
    if (json) console.log(JSON.stringify(reports, null, 2));
    else console.log(`\nprotected ${files.length} file(s) into ${output}`);
    return 0;
  }

  const source = obfuscate ? runObfuscator(obfuscate, input) : readFileSync(input, "latin1");
  const r = protect(source, options);
  const inPlace = flags.has("--in-place");
  const dest = output ?? (inPlace ? input : defaultOutputPath(input));
  if (resolve(dest) === resolve(input) && !inPlace) {
    throw new UsageError("refusing to overwrite the input; pass a different -o or --in-place");
  }
  writeFileSync(dest, r.output, "latin1");
  if (manifestPath) writeManifest(manifestPath, r.manifest);
  if (json) console.log(JSON.stringify(r.report, null, 2));
  else printProtectReport(dest, r.report);
  return 0;
}

function cmdAudit(positional: string[], flags: Flags): number {
  const input = positional[0];
  if (!input) throw new UsageError("audit needs an input file");
  const files = statSync(input).isDirectory() ? listLuaFiles(input) : [input];
  const reports = files.map((f) => ({ file: f, ...audit(readFileSync(f, "latin1")) }));
  if (flags.has("--json")) console.log(JSON.stringify(files.length === 1 ? reports[0] : reports, null, 2));
  else reports.forEach((r, i) => {
    if (i > 0) console.log("");
    printAudit(r.file, r);
  });
  return 0;
}

function cmdVerify(positional: string[], flags: Flags): number {
  const [original, protectedPath] = positional;
  if (!original || !protectedPath) throw new UsageError("verify needs <original> <protected>");
  const r = verifyProtected(readFileSync(original, "latin1"), readFileSync(protectedPath, "latin1"));
  const runCmd = str(flags, "--run");
  const timeout = int(flags, "--timeout");
  const runtime = runCmd ? compareRuntime(runCmd, original, protectedPath, timeout ?? 20000) : undefined;
  if (flags.has("--json")) console.log(JSON.stringify({ ...r, runtime }, null, 2));
  else printVerify(r, runtime);
  return r.ok && (runtime ? runtime.equal : true) ? 0 : 1;
}

function cmdTrace(positional: string[], flags: Flags): number {
  const file = positional[0];
  const manifestPath = str(flags, "--manifest");
  if (!file || !manifestPath) throw new UsageError("trace needs <file> --manifest <manifest.json>");
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest | Manifest[];
  const manifests = Array.isArray(raw) ? raw : [raw];
  const text = readFileSync(file, "latin1");
  let hits = 0;
  for (const m of manifests) {
    const found = traceCanaries(text, m.canaryValues);
    if (found.length > 0) {
      hits++;
      console.log(`build ${m.canary.buildId} (seed ${m.seed}): ${found.length}/${m.canaryValues.length} canary values found`);
      for (const v of found) console.log(`  ${v}`);
    }
  }
  if (hits === 0) console.log("no canary values from this manifest were found");
  return hits > 0 ? 0 : 1;
}

export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(HELP);
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(VERSION);
    return 0;
  }
  try {
    const { positional, flags } = parseArgs(rest);
    switch (command) {
      case "protect": return cmdProtect(positional, flags);
      case "audit": return cmdAudit(positional, flags);
      case "verify": return cmdVerify(positional, flags);
      case "trace": return cmdTrace(positional, flags);
      case "mcp":
        await runMcpServer();
        return 0;
      default:
        throw new UsageError(`unknown command "${command}"`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`bla-lua: ${err.message}\nRun "bla-lua help" for usage.`);
      return 2;
    }
    if (err instanceof LuaSyntaxError) {
      console.error(`bla-lua: input is not valid Lua: ${err.message}`);
      return 1;
    }
    if (err instanceof ProtectionError) {
      console.error(`bla-lua: refused to write output: ${err.message}`);
      return 1;
    }
    console.error(`bla-lua: ${(err as Error).message}`);
    return 1;
  }
}

