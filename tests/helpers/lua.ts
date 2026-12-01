/**
 * Runs Lua through real interpreters bundled with the Python package `lupa`
 * (Lua 5.1-5.5, LuaJIT 2.0/2.1). Tests that need it are skipped when Python or
 * lupa is not installed (`pip install lupa`).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "run_lua.py");
const WORK = mkdtempSync(join(tmpdir(), "bla-lua-test-"));
let counter = 0;

export const ALL_RUNTIMES = ["lua51", "lua52", "lua53", "lua54", "lua55", "luajit20", "luajit21"] as const;
export type Runtime = (typeof ALL_RUNTIMES)[number];

export interface LuaRun {
  readonly ok: boolean;
  readonly output: string[];
  readonly error: string | null;
  readonly unavailable?: boolean;
}

function pythonCandidates(): string[] {
  const env = process.env.BLA_LUA_PYTHON;
  return env ? [env] : process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];
}

let python: string | null | undefined;
function findPython(): string | null {
  if (python !== undefined) return python;
  python = null;
  for (const cmd of pythonCandidates()) {
    const r = spawnSync(cmd, ["-c", "import lupa.lua51"], { encoding: "utf8" });
    if (r.status === 0) {
      python = cmd;
      break;
    }
  }
  return python;
}

export function luaAvailable(): boolean {
  return findPython() !== null;
}

/** Write `source` (binary string) to a temp file and run or compile-check it. */
export function runLua(runtime: Runtime, source: string, mode: "run" | "check" = "run"): LuaRun {
  const py = findPython();
  if (!py) throw new Error("python with lupa is not available");
  const file = join(WORK, `chunk-${process.pid}-${counter++}.lua`);
  writeFileSync(file, source, "latin1");
  const r = spawnSync(py, ["-P", RUNNER, runtime, mode, file], { encoding: "latin1", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`runner failed: ${r.stderr}`);
  return JSON.parse(r.stdout) as LuaRun;
}

let available: Runtime[] | undefined;
/** Runtimes lupa provides on this machine. */
export function availableRuntimes(): Runtime[] {
  if (available) return available;
  available = luaAvailable() ? ALL_RUNTIMES.filter((rt) => !runLua(rt, "return 1", "check").unavailable) : [];
  return available;
}
