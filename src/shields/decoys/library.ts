/**
 * Supporting decoys. Each returns Lua statements that form the body of a
 * function which is never called (see inject.ts). They only need to be valid
 * in every dialect and convincing to read; they are written in the common
 * subset of Lua 5.1 and Luau (no goto, //, bitwise operators, continue or
 * type annotations).
 */
import type { Bait } from "../bait.js";
import type { DecoyContext } from "../context.js";
import { dedent, escaped, str, toBinary } from "../lua.js";

/** Encrypted string table with a position-dependent shift; decrypts to bait strings. */
export function stringVault(ctx: DecoyContext, bait: Bait): string {
  const p = ctx.prng;
  const N = ctx.names();
  const vault = N.next("vault");
  const reveal = N.next("reveal");
  const get = N.next("get");
  const s = N.next("text");
  const o = N.next("out");
  const i = N.next("index");
  const idx = N.next("slot");
  const shift = p.int(7, 211);
  const extra = ctx.flavor === "roblox"
    ? ["Players", "HttpService", "ReplicatedStorage", "RequestAsync", "JSONEncode", "Kick", "WaitForChild"]
    : ["socket.http", "ltn12", "io", "open", "getenv", "exit", "request"];
  const plain = p.shuffle([...bait.strings, ...extra]);
  const entries = plain.map((v) => {
    const bytes = toBinary(v);
    let enc = "";
    for (let j = 0; j < bytes.length; j++) enc += String.fromCharCode((bytes.charCodeAt(j) + shift + j + 1) % 256);
    return "\t" + escaped(enc) + ",";
  });
  const use = (value: string): number => plain.indexOf(value) + 1;
  const uses = ctx.flavor === "roblox"
    ? dedent(`
      local ${N.next("service")} = game:GetService(${get}(${use("HttpService")}))
      local ${N.next("players")} = game:GetService(${get}(${use("Players")}))
      local ${N.next("endpoint")} = ${get}(${use(bait.strings[0]!)}) .. ${get}(${use(bait.strings[1]!)})`)
    : dedent(`
      local ${N.next("client")} = require(${get}(${use("socket.http")}))
      local ${N.next("endpoint")} = ${get}(${use(bait.strings[0]!)}) .. ${get}(${use(bait.strings[1]!)})`);
  return [
    `local ${vault} = {\n${entries.join("\n")}\n}`,
    dedent(`
      local ${reveal} = function(${s})
      	local ${o} = {}
      	for ${i} = 1, #${s} do
      		${o}[${i}] = string.char((string.byte(${s}, ${i}) - ${shift} - ${i}) % 256)
      	end
      	return table.concat(${o})
      end
      local ${get} = function(${idx})
      	return ${reveal}(${vault}[${idx}])
      end`),
    uses,
  ].join("\n");
}

/** License / whitelist gate with a hash, a remote check and a kick path. */
export function licenseGate(ctx: DecoyContext): string {
  const p = ctx.prng;
  const N = ctx.names();
  const hash = N.next("hash");
  const t = N.next("text");
  const h = N.next("acc");
  const i = N.next("index");
  const key = N.next("key");
  const ok = N.next("ok");
  const res = N.next("response");
  const expect = N.next("expected");
  const basis = p.int(4000, 90000);
  const mult = p.pick([31, 33, 37, 131, 16777619]);
  const url = `https://${ctx.domain}/v${p.int(1, 4)}/${p.pick(["verify", "whitelist", "keys", "claim"])}`;
  const hashFn = dedent(`
    local ${hash} = function(${t})
    	local ${h} = ${basis}
    	for ${i} = 1, #${t} do
    		${h} = (${h} * ${mult} + string.byte(${t}, ${i})) % 4294967296
    	end
    	return ${h}
    end`);
  if (ctx.flavor === "roblox") {
    const http = N.next("http");
    const plr = N.next("player");
    return [
      hashFn,
      dedent(`
        local ${http} = game:GetService("HttpService")
        local ${plr} = game:GetService("Players").LocalPlayer
        local ${key} = script:GetAttribute(${str(p.pick(["Key", "LicenseKey", "Token"]))}) or ""
        local ${ok}, ${res} = pcall(function()
        	return ${http}:GetAsync(${str(url)} .. "?k=" .. ${http}:UrlEncode(${key}) .. "&u=" .. tostring(${plr}.UserId))
        end)
        local ${expect} = ${hash}(${key} .. ${str(ctx.canary.salt)})
        if not ${ok} or tonumber(${res}) ~= ${expect} then
        	${plr}:Kick(${str("Invalid key [" + ctx.canary.buildId.slice(0, 6) + "]")})
        	return
        end`),
    ].join("\n");
  }
  return [
    hashFn,
    dedent(`
      local ${key} = os.getenv(${str(p.pick(["APP_KEY", "LICENSE", "TOKEN"]))}) or ""
      local ${ok}, ${res} = pcall(function()
      	return require("socket.http").request(${str(url)} .. "?k=" .. ${key})
      end)
      local ${expect} = ${hash}(${key} .. ${str(ctx.canary.salt)})
      if not ${ok} or tonumber(${res}) ~= ${expect} then
      	error(${str("invalid license [" + ctx.canary.buildId.slice(0, 6) + "]")}, 0)
      end`),
  ].join("\n");
}

/** Anti-tamper / environment checks that look like they must be bypassed. */
export function integrityCheck(ctx: DecoyContext): string {
  const p = ctx.prng;
  const N = ctx.names();
  const panic = N.next("panic");
  const probe = N.next("probe");
  const info = N.next("info");
  const ok = N.next("ok");
  const seen = N.next("seen");
  const reason = N.next("reason");
  const marks = [
    `tostring(print):find("builtin") == nil and tostring(print):find("function") == nil`,
    `debug and debug.getinfo and debug.getinfo(1, "S").what ~= "main"`,
    `pcall(string.dump, print)`,
    `select("#", pcall(error)) ~= 2`,
    `getmetatable("") == nil`,
    `rawequal(string, nil)`,
    `type(tostring) ~= "function"`,
  ];
  const checks = p.shuffle(marks).slice(0, p.int(3, marks.length))
    .map((m, k) => `if ${m} then ${seen}[#${seen} + 1] = ${k + 1} end`)
    .join("\n");
  const onFail = ctx.flavor === "roblox"
    ? `game:GetService("Players").LocalPlayer:Kick(${str("Integrity violation 0x" + p.hex(2))})`
    : `error(${str("integrity violation 0x" + p.hex(2))}, 0)`;
  return [
    dedent(`
      local ${seen} = {}
      local ${panic} = function(${reason})
      	for k in pairs(${seen}) do ${seen}[k] = nil end
      	${onFail}
      end
      local ${probe} = function()
      	local ${info} = debug and debug.traceback and debug.traceback() or ""
      	return #${info} > ${p.int(400, 1200)}
      end`),
    checks,
    dedent(`
      local ${ok} = #${seen} == 0 and not ${probe}()
      if not ${ok} then ${panic}(${seen}[1]) end`),
  ].join("\n");
}

/** Fake network protocol: remote names, handshake, message schema. */
export function remoteProtocol(ctx: DecoyContext): string {
  const p = ctx.prng;
  const N = ctx.names();
  const remote = N.next("remote");
  const nonce = N.next("nonce");
  const seq = N.next("seq");
  const send = N.next("send");
  const sign = N.next("sign");
  const m = N.next("message");
  const acc = N.next("acc");
  const i = N.next("index");
  const verbs = p.shuffle(["hello", "auth", "sync", "beat", "claim", "commit", "ack"]).slice(0, 4);
  const signFn = dedent(`
    local ${sign} = function(${m})
    	local ${acc} = ${p.int(100, 999)}
    	for ${i} = 1, #${m} do ${acc} = (${acc} * 31 + string.byte(${m}, ${i})) % 2147483647 end
    	return ${acc}
    end`);
  if (ctx.flavor === "roblox") {
    const name = p.pick(["NetBridge", "Relay", "Sync", "Pipe", "Gate"]) +
      (p.chance(0.5) ? "_" + p.hex(2) : String(p.int(1, 9)));
    return [
      `local ${remote} = game:GetService("ReplicatedStorage"):WaitForChild(${str(name)})`,
      `local ${nonce}, ${seq} = game:GetService("HttpService"):GenerateGUID(false), 0`,
      signFn,
      dedent(`
        local ${send} = function(...)
        	${seq} = ${seq} + 1
        	${remote}:FireServer(${seq}, ${nonce}, ${sign}(${nonce} .. ${seq} .. ${str(ctx.canary.sessionTag)}), ...)
        end
        ${remote}.OnClientEvent:Connect(function(kind, payload)
        	if kind == ${str(verbs[1]!)} then ${send}(${str(verbs[2]!)}, payload) end
        end)
        ${send}(${str(verbs[0]!)}, ${str(ctx.canary.buildId)})`),
    ].join("\n");
  }
  return [
    `local ${remote} = require("socket").tcp()`,
    `local ${nonce}, ${seq} = tostring(os.time()) .. ${str(ctx.canary.sessionTag)}, 0`,
    signFn,
    dedent(`
      local ${send} = function(kind, payload)
      	${seq} = ${seq} + 1
      	return ${remote}:send(kind .. "|" .. ${seq} .. "|" .. ${sign}(${nonce} .. ${seq}) .. "|" .. tostring(payload) .. "\\n")
      end
      ${remote}:connect(${str(ctx.domain)}, ${p.pick([443, 7777, 8443, 9001])})
      ${send}(${str(verbs[0]!)}, ${str(ctx.canary.buildId)})`),
  ].join("\n");
}

/** Control-flow-flattened state machine, the shape most obfuscators emit. */
export function stateMachine(ctx: DecoyContext): string {
  const p = ctx.prng;
  const N = ctx.names();
  const st = N.next("state");
  const acc = N.next("acc");
  const buf = N.next("buffer");
  const states = Array.from({ length: p.int(8, 18) }, () => p.int(1000, 99999));
  const unique = [...new Set(states)];
  const order = p.shuffle(unique);
  const branches = order.map((s, k) => {
    const next = k + 1 < order.length ? order[k + 1] : 0;
    const op = p.pick([
      `${acc} = (${acc} * ${p.int(3, 97)} + ${p.int(1, 999)}) % ${p.int(10007, 999983)}`,
      `${buf}[#${buf} + 1] = ${acc} % 256`,
      `${acc} = ${acc} + #${buf} * ${p.int(2, 19)}`,
      `if ${acc} % 2 == 0 then ${acc} = ${acc} / 2 else ${acc} = ${acc} * 3 + 1 end`,
      `${buf}[(${acc} % 8) + 1] = string.char(${acc} % 94 + 33)`,
    ]);
    return `\t${k === 0 ? "if" : "elseif"} ${st} == ${s} then\n\t\t${op}\n\t\t${st} = ${next}`;
  });
  return [
    `local ${st}, ${acc}, ${buf} = ${order[0]}, ${p.int(1, 9999)}, {}`,
    `while ${st} ~= 0 do\n${branches.join("\n")}\n\telse\n\t\t${st} = 0\n\tend\nend`,
    `return ${acc}, table.concat(${buf})`,
  ].join("\n");
}

/** Configuration table with feature flags and canary values. */
export function configTable(ctx: DecoyContext): string {
  const p = ctx.prng;
  const N = ctx.names();
  const cfg = N.next("config");
  const flags = p.shuffle([
    "enableTelemetry", "strictMode", "allowLegacy", "verifyRemote", "useCompression",
    "lockToPlace", "debugOverlay", "rotateKeys", "sandboxed", "requireHwid",
  ]).slice(0, p.int(4, 8)).map((f) => `\t${f} = ${p.chance(0.5)},`);
  return dedent(`
    local ${cfg} = {
    	build = ${str(ctx.canary.buildId)},
    	signature = ${escaped(ctx.canary.salt)},
    	channel = ${str(p.pick(["stable", "beta", "canary", "release"]))},
    	region = ${str(p.pick(["us-east", "eu-west", "ap-south", "global"]))},
    	endpoint = ${str("https://" + ctx.domain)},
    	version = ${str(`${p.int(1, 6)}.${p.int(0, 19)}.${p.int(0, 40)}`)},
    	limits = { rate = ${p.int(5, 60)}, burst = ${p.int(2, 20)}, window = ${p.int(10, 120)} },
    }`) + "\n" + `${cfg}.flags = {\n${flags.join("\n")}\n}\nreturn ${cfg}`;
}
