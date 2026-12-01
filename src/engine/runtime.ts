/**
 * Optional run-time equivalence check: run the original and the protected
 * file with the same interpreter and compare exit code, stdout and stderr.
 * Only meaningful for scripts that run standalone (not Roblox scripts).
 */
import { spawnSync } from "node:child_process";

export interface RunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface RuntimeComparison {
  readonly command: string;
  readonly equal: boolean;
  readonly original: RunResult;
  readonly protected: RunResult;
}

/** Split a command line into argv, honouring double and single quotes. */
export function splitCommand(command: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(command)) !== null) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

function run(argv: readonly string[], file: string, timeoutMs: number): RunResult {
  const [cmd, ...args] = argv;
  const r = spawnSync(cmd!, [...args, file], { encoding: "latin1", timeout: timeoutMs, windowsHide: true });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.error ? String(r.error.message) : (r.stderr ?? ""),
    timedOut: r.error !== undefined && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT",
  };
}

/** Error messages carry the chunk name; normalise it so both runs compare equal. */
function normalise(text: string, file: string): string {
  return text.split(file).join("<script>");
}

export function compareRuntime(command: string, originalPath: string, protectedPath: string, timeoutMs = 20000): RuntimeComparison {
  const argv = splitCommand(command);
  if (argv.length === 0) throw new Error("empty --run command");
  const a = run(argv, originalPath, timeoutMs);
  const b = run(argv, protectedPath, timeoutMs);
  const equal =
    a.status === b.status &&
    !a.timedOut && !b.timedOut &&
    normalise(a.stdout, originalPath) === normalise(b.stdout, protectedPath) &&
    normalise(a.stderr, originalPath) === normalise(b.stderr, protectedPath);
  return { command, equal, original: a, protected: b };
}
