/**
 * Minimal MCP server over stdio (newline-delimited JSON-RPC 2.0).
 *
 * Lets a coding agent run BLA-Lua as a build step on the author's own files:
 * bla_lua_audit, bla_lua_protect, bla_lua_verify.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { audit } from "../engine/audit.js";
import { protect, type ProtectOptions } from "../engine/protect.js";
import { compareRuntime } from "../engine/runtime.js";
import { verifyProtected } from "../engine/verify.js";
import { PACKAGE, VERSION } from "../identity.js";

const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `BLA-Lua adds an anti-LLM layer to Lua / Luau files the user owns, usually after their own obfuscator has run.
Typical flow: bla_lua_audit the obfuscated file, bla_lua_protect it to a new path, then bla_lua_verify original vs protected.
Never protect files the user does not own. The manifest (if written) reveals where decoys are: keep it out of releases.`;

const TOOLS = [
  {
    name: "bla_lua_audit",
    description: "Report what an LLM would see first in a Lua/Luau file: plaintext URLs and keys, readable names, obfuscator banners, token size.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Lua or Luau file to audit" } },
      required: ["path"],
    },
  },
  {
    name: "bla_lua_protect",
    description: "Add the BLA-Lua layer (dead-code decoys behind provably false guards, canaries, notice) to a Lua/Luau file and write the result. The output is self-verified before it is written.",
    inputSchema: {
      type: "object",
      properties: {
        input_path: { type: "string" },
        output_path: { type: "string" },
        profile: { type: "string", enum: ["lite", "balanced", "max"] },
        flavor: { type: "string", enum: ["auto", "roblox", "generic"] },
        seed: { type: "string" },
        preserve_lines: { type: "boolean" },
        encode_strings: { type: "boolean" },
        strip_comments: { type: "boolean" },
        notice: { type: "boolean" },
        owner: { type: "string" },
        manifest_path: { type: "string", description: "Optional private manifest path. Never ship it." },
      },
      required: ["input_path", "output_path"],
    },
  },
  {
    name: "bla_lua_verify",
    description: "Prove a protected file is the original program plus injected blocks that cannot run. Optionally run both with an interpreter and compare output.",
    inputSchema: {
      type: "object",
      properties: {
        original_path: { type: "string" },
        protected_path: { type: "string" },
        run: { type: "string", description: 'Interpreter command, e.g. "lua5.1" or "luajit"' },
      },
      required: ["original_path", "protected_path"],
    },
  },
];

type Json = Record<string, unknown>;

function callTool(name: string, args: Json): { text: string; isError: boolean } {
  const s = (k: string): string | undefined => (typeof args[k] === "string" ? (args[k] as string) : undefined);
  const b = (k: string): boolean | undefined => (typeof args[k] === "boolean" ? (args[k] as boolean) : undefined);
  switch (name) {
    case "bla_lua_audit": {
      const path = s("path");
      if (!path) throw new Error("path is required");
      return { text: JSON.stringify(audit(readFileSync(path, "latin1")), null, 2), isError: false };
    }
    case "bla_lua_protect": {
      const input = s("input_path");
      const output = s("output_path");
      if (!input || !output) throw new Error("input_path and output_path are required");
      const options: ProtectOptions = {
        profile: s("profile") as ProtectOptions["profile"],
        flavor: s("flavor") as ProtectOptions["flavor"],
        seed: s("seed"),
        preserveLines: b("preserve_lines"),
        encodeStrings: b("encode_strings"),
        stripComments: b("strip_comments"),
        notice: b("notice") === false ? false : undefined,
        owner: s("owner"),
      };
      const r = protect(readFileSync(input, "latin1"), options);
      writeFileSync(output, r.output, "latin1");
      const manifestPath = s("manifest_path");
      if (manifestPath) writeFileSync(manifestPath, JSON.stringify(r.manifest, null, 2) + "\n", "utf8");
      const nextSteps = [
        `Run bla_lua_verify with original_path=${input} and protected_path=${output}.`,
        "Test the protected file in its real runtime (Roblox Studio, your game, your interpreter) before shipping.",
        ...(manifestPath ? [`Keep ${manifestPath} private; it shows where the decoys are.`] : []),
      ];
      return { text: JSON.stringify({ written: output, report: r.report, nextSteps }, null, 2), isError: false };
    }
    case "bla_lua_verify": {
      const original = s("original_path");
      const prot = s("protected_path");
      if (!original || !prot) throw new Error("original_path and protected_path are required");
      const report = verifyProtected(readFileSync(original, "latin1"), readFileSync(prot, "latin1"));
      const run = s("run");
      const runtime = run ? compareRuntime(run, original, prot) : undefined;
      const ok = report.ok && (runtime ? runtime.equal : true);
      return { text: JSON.stringify({ ...report, runtime }, null, 2), isError: !ok };
    }
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

/** Handle one JSON-RPC message; returns the response, or null for notifications. */
export function handleMcpMessage(msg: Json): Json | null {
  const id = msg.id as string | number | undefined;
  const method = msg.method as string | undefined;
  const reply = (result: unknown): Json => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, message: string): Json => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (id === undefined) return null; // notification
  switch (method) {
    case "initialize": {
      const requested = (msg.params as Json | undefined)?.protocolVersion;
      const protocolVersion = typeof requested === "string" && SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
      return reply({
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: PACKAGE, version: VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const params = (msg.params ?? {}) as Json;
      try {
        const r = callTool(String(params.name), (params.arguments ?? {}) as Json);
        return reply({ content: [{ type: "text", text: r.text }], isError: r.isError });
      } catch (err) {
        return reply({ content: [{ type: "text", text: `Error: ${(err as Error).message}` }], isError: true });
      }
    }
    default:
      return error(-32601, `method not found: ${method}`);
  }
}

export function runMcpServer(): Promise<void> {
  return new Promise((resolveDone) => {
    const rl = createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let msg: Json;
      try {
        msg = JSON.parse(line) as Json;
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n");
        return;
      }
      const out = handleMcpMessage(msg);
      if (out) process.stdout.write(JSON.stringify(out) + "\n");
    });
    rl.on("close", () => resolveDone());
  });
}
