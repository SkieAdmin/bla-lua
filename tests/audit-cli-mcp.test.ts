import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { audit } from "../src/engine/audit.js";
import { main } from "../src/cli-main.js";
import { handleMcpMessage } from "../src/mcp/server.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

describe("audit", () => {
  it("flags plaintext endpoints, webhooks, readable names and banners", () => {
    const src = [
      "-- Obfuscated with MoonSec V3",
      'local webhookUrl = "https://discord.com/api/webhooks/123/abc"',
      'local endpoint = "https://api.example.com/v1/check"',
      'local secretToken = "Zx9kQ2mP7vL4wR8tY1nB6cD3fG5hJ0aS"',
      "local function validatePlayer(playerName) return playerName ~= nil end",
      "local function grantReward(amount) return amount end",
      "local function updateLeaderboard(score) return score end",
      "local function sendAnalytics(payload) return payload end",
      "print(validatePlayer, grantReward, updateLeaderboard, sendAnalytics, webhookUrl, endpoint, secretToken)",
    ].join("\n");
    const r = audit(src);
    expect(r.exposure).toBe("high");
    expect(r.obfuscators.map((o) => o.name)).toContain("MoonSec");
    expect(r.plaintext.map((p) => p.category)).toEqual(expect.arrayContaining(["webhook", "url", "key-like"]));
    expect(r.findings.map((f) => f.title)).toEqual(expect.arrayContaining(["Plaintext webhook URLs", "Readable identifiers", "Obfuscator is identifiable"]));
  });

  it("is quiet about an obfuscated one-liner and spots the IIFE scatter points", () => {
    const r = audit(readFileSync(join(FIXTURES, "vm-style.lua"), "latin1"));
    expect(r.plaintext).toEqual([]);
    expect(r.runOnceBoundaries).toBeGreaterThan(5);
    expect(r.topLevelReturn).toBe(true);
  });
});

describe("cli", () => {
  let dir: string;
  let out: string[];
  let err: string[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bla-lua-cli-"));
    out = [];
    err = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(a.join(" ")));
  });
  afterEach(() => vi.restoreAllMocks());

  it("protects a file, writes a manifest, verifies and traces", async () => {
    const input = join(dir, "script.lua");
    writeFileSync(input, readFileSync(join(FIXTURES, "basic.lua")));
    expect(await main(["protect", input, "--seed", "cli", "--manifest", join(dir, "m.json")])).toBe(0);
    const prot = join(dir, "script.protected.lua");
    expect(existsSync(prot)).toBe(true);
    expect(out.join("\n")).toMatch(/verified\s+\d+ injected blocks/);
    expect(err.join("\n")).toMatch(/do not ship it/);

    out.length = 0;
    expect(await main(["verify", input, prot])).toBe(0);
    expect(out.join("\n")).toMatch(/verify: OK/);

    out.length = 0;
    expect(await main(["trace", prot, "--manifest", join(dir, "m.json")])).toBe(0);
    expect(out.join("\n")).toMatch(/canary values found/);
  });

  it("protects a directory tree and keeps .luau extensions", async () => {
    const src = join(dir, "src");
    mkdirSync(join(src, "nested"), { recursive: true });
    writeFileSync(join(src, "a.lua"), "print(1)\n");
    writeFileSync(join(src, "nested", "b.luau"), readFileSync(join(FIXTURES, "luau-syntax.luau")));
    writeFileSync(join(src, "readme.txt"), "ignored");
    expect(await main(["protect", src, "-o", join(dir, "dist"), "--profile", "lite", "--seed", "d"])).toBe(0);
    expect(existsSync(join(dir, "dist", "a.lua"))).toBe(true);
    expect(existsSync(join(dir, "dist", "nested", "b.luau"))).toBe(true);
    expect(existsSync(join(dir, "dist", "readme.txt"))).toBe(false);
  });

  it("runs the user's obfuscator first with --obfuscate", async () => {
    const input = join(dir, "plain.lua");
    writeFileSync(input, "print('plain')\n");
    // A stand-in "obfuscator": copies input to output with node.
    const fake = `node -e "require('fs').copyFileSync(process.argv[1], process.argv[2])" {input} {output}`;
    expect(await main(["protect", input, "-o", join(dir, "out.lua"), "--obfuscate", fake, "--seed", "o"])).toBe(0);
    expect(readFileSync(join(dir, "out.lua"), "latin1")).toContain("print('plain')");
  });

  it("refuses to overwrite its input and explains bad usage", async () => {
    const input = join(dir, "x.lua");
    writeFileSync(input, "print(1)");
    expect(await main(["protect", input, "-o", input])).toBe(2);
    expect(await main(["protect", input, "--profile", "extreme"])).toBe(2);
    expect(await main(["nope"])).toBe(2);
    expect(err.join("\n")).toMatch(/refusing to overwrite/);
  });

  it("reports invalid Lua without writing output", async () => {
    const input = join(dir, "bad.lua");
    writeFileSync(input, 'print("unterminated)');
    expect(await main(["protect", input])).toBe(1);
    expect(existsSync(join(dir, "bad.protected.lua"))).toBe(false);
    expect(err.join("\n")).toMatch(/not valid Lua/);
  });
});

describe("mcp", () => {
  it("negotiates, lists tools and protects through tools/call", () => {
    const init = handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    expect((init!.result as { protocolVersion: string }).protocolVersion).toBe("2025-03-26");
    const list = handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((list!.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(["bla_lua_audit", "bla_lua_protect", "bla_lua_verify"]);
    expect(handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();

    const dir = mkdtempSync(join(tmpdir(), "bla-lua-mcp-"));
    const input = join(dir, "in.lua");
    writeFileSync(input, "local a = 1; print(a);");
    const call = (name: string, args: Record<string, unknown>) =>
      handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } })!.result as { isError: boolean; content: { text: string }[] };
    expect(call("bla_lua_protect", { input_path: input, output_path: join(dir, "out.lua"), seed: "m" }).isError).toBe(false);
    const v = call("bla_lua_verify", { original_path: input, protected_path: join(dir, "out.lua") });
    expect(v.isError).toBe(false);
    expect(JSON.parse(v.content[0]!.text).ok).toBe(true);
    expect(call("bla_lua_audit", { path: join(dir, "missing.lua") }).isError).toBe(true);
  });
});
