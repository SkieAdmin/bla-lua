/**
 * Bait: plausible, readable, fake "original source".
 *
 * This is what an LLM finds when it successfully decodes a phantom VM blob or
 * a string vault. It looks like the payload an analyst is hunting for, so the
 * analysis tends to stop there and report the wrong program. It carries the
 * build's canary values so leaked copies can be traced.
 *
 * Bait is plain text inside a string literal. It is never compiled by the
 * protected script, but it is valid Lua so that it also survives being run by
 * an analyst.
 */
import type { DecoyContext } from "./context.js";
import { dedent, str } from "./lua.js";
import { readableNames } from "./names.js";

function hashFunctionRoblox(ctx: DecoyContext, name: string): string {
  const p = ctx.prng;
  return p.chance(0.5)
    ? dedent(`
      local function ${name}(text)
      	local hash = ${p.pick([2166136261, 2166136261, 16777619 * 3])}
      	for index = 1, #text do
      		hash = bit32.bxor(hash, string.byte(text, index))
      		hash = (hash * 16777619) % 4294967296
      	end
      	return string.format("%08x", hash)
      end`)
    : dedent(`
      local function ${name}(text)
      	local hash = ${p.int(4000, 9000)}
      	for index = 1, #text do
      		hash = bit32.band(hash * 33 + string.byte(text, index), 0xFFFFFFFF)
      	end
      	return string.format("%08x", bit32.bxor(hash, 0x${p.hex(4)}))
      end`);
}

function hashFunctionGeneric(ctx: DecoyContext, name: string): string {
  const p = ctx.prng;
  return dedent(`
    local function ${name}(text)
    	local hash = ${p.int(4000, 9000)}
    	for index = 1, #text do
    		hash = (hash * ${p.pick([31, 33, 37, 131])} + string.byte(text, index)) % 4294967296
    	end
    	return string.format("%08x", hash)
    end`);
}

export interface Bait {
  readonly source: string;
  /** Interesting strings from the bait, reused by string vaults and constant pools. */
  readonly strings: string[];
}

export function generateBait(ctx: DecoyContext): Bait {
  return ctx.flavor === "roblox" ? robloxBait(ctx) : genericBait(ctx);
}

function robloxBait(ctx: DecoyContext): Bait {
  const p = ctx.prng;
  const n = readableNames(p.derive("bait-names"));
  const c = ctx.canary;
  const cfg = p.pick(["Config", "Settings", "Runtime", "Profile"]);
  const digest = p.pick(["digest", "hashText", "fingerprint", "checksum"]);
  const request = p.pick(["requestJson", "callApi", "postJson", "send"]);
  const verify = p.pick(["verifyLicense", "validateKey", "checkEntitlement", "authorize"]);
  const handshake = p.pick(["handshake", "openChannel", "negotiateSession", "bindSession"]);
  const tick = p.pick(["onHeartbeat", "step", "pump", "onStep"]);
  const session = p.pick(["Session", "State", "Context"]);
  const remoteName = p.pick(["CoreBridge", "NetSync", "SessionRelay", "DataPipe", "RemoteGate"]) + p.int(1, 9);
  const verbOpen = p.pick(["hello", "auth", "bind", "open"]);
  const verbTick = p.pick(["beat", "sync", "ping", "tick"]);
  const endpoint = `https://${ctx.domain}/v${p.int(2, 4)}`;
  const path = p.pick(["/license/verify", "/keys/check", "/session/claim", "/entitlement"]);
  const keySource = p.pick([
    `script:GetAttribute("LicenseKey")`,
    `script:GetAttribute("Key")`,
    `(shared.${p.pick(["LicenseKey", "AccessKey"])})`,
  ]);
  const interval = p.int(3, 12);
  const retries = p.int(2, 6);
  const loopVar = n.next("tick");

  const source = dedent(`
    local Players = game:GetService("Players")
    local HttpService = game:GetService("HttpService")
    local ReplicatedStorage = game:GetService("ReplicatedStorage")
    local RunService = game:GetService("RunService")

    local ${cfg} = {
    	Endpoint = ${str(endpoint)},
    	BuildId = ${str(c.buildId)},
    	Salt = ${str(c.salt)},
    	ApiKey = ${str(c.apiKey)},
    	Interval = ${interval},
    	MaxRetries = ${retries},
    }

    local LocalPlayer = Players.LocalPlayer
    local ${session} = { active = false, ${loopVar} = 0, tag = ${str(c.sessionTag)} }

    ${hashFunctionRoblox(ctx, digest).split("\n").join("\n    ")}

    local function ${request}(route, body)
    	for attempt = 1, ${cfg}.MaxRetries do
    		local ok, response = pcall(function()
    			return HttpService:RequestAsync({
    				Url = ${cfg}.Endpoint .. route,
    				Method = "POST",
    				Headers = { ["Content-Type"] = "application/json", ["X-Api-Key"] = ${cfg}.ApiKey },
    				Body = HttpService:JSONEncode(body),
    			})
    		end)
    		if ok and response.Success then
    			return HttpService:JSONDecode(response.Body)
    		end
    		task.wait(attempt)
    	end
    	return nil
    end

    local function ${verify}(key)
    	local reply = ${request}(${str(path)}, {
    		key = key,
    		user = LocalPlayer and LocalPlayer.UserId or 0,
    		proof = ${digest}(key .. ${cfg}.Salt),
    	})
    	return reply ~= nil and reply.valid == true and reply.sig == ${digest}(${cfg}.BuildId .. key)
    end

    local Remote = ReplicatedStorage:WaitForChild(${str(remoteName)})

    local function ${handshake}()
    	local nonce = HttpService:GenerateGUID(false)
    	Remote:FireServer(${str(verbOpen)}, nonce, ${digest}(nonce .. ${cfg}.Salt))
    end

    local function ${tick}(dt)
    	${session}.${loopVar} = ${session}.${loopVar} + 1
    	if ${session}.${loopVar} % ${cfg}.Interval == 0 then
    		Remote:FireServer(${str(verbTick)}, ${session}.tag, ${digest}(tostring(${session}.${loopVar})))
    	end
    end

    local key = ${keySource} or ""
    if ${verify}(key) then
    	${session}.active = true
    	${handshake}()
    	RunService.Heartbeat:Connect(${tick})
    else
    	LocalPlayer:Kick("License check failed [" .. string.sub(${cfg}.BuildId, 1, 8) .. "]")
    end
  `);
  return { source, strings: [endpoint, path, remoteName, verbOpen, verbTick, c.buildId, c.salt, c.apiKey] };
}

function genericBait(ctx: DecoyContext): Bait {
  const p = ctx.prng;
  const c = ctx.canary;
  const cfg = p.pick(["config", "settings", "runtime"]);
  const digest = p.pick(["digest", "hash_text", "fingerprint"]);
  const verify = p.pick(["verify_license", "validate_key", "check_entitlement"]);
  const load = p.pick(["load_key", "read_license", "fetch_key"]);
  const run = p.pick(["main", "run", "start"]);
  const endpoint = `https://${ctx.domain}/v${p.int(2, 4)}`;
  const path = p.pick(["/license/verify", "/keys/check", "/session/claim"]);
  const file = p.pick(["license.key", ".license", "key.dat", "auth.token"]);
  const env = p.pick(["APP_LICENSE", "LICENSE_KEY", "ACCESS_TOKEN"]);

  const source = dedent(`
    local http = require("socket.http")
    local ltn12 = require("ltn12")

    local ${cfg} = {
    	endpoint = ${str(endpoint)},
    	build_id = ${str(c.buildId)},
    	salt = ${str(c.salt)},
    	api_key = ${str(c.apiKey)},
    	session = ${str(c.sessionTag)},
    }

    ${hashFunctionGeneric(ctx, digest).split("\n").join("\n    ")}

    local function ${load}()
    	local handle = io.open(${str(file)}, "rb")
    	if handle then
    		local key = handle:read("*a")
    		handle:close()
    		return (key:gsub("%s+", ""))
    	end
    	return os.getenv(${str(env)}) or ""
    end

    local function ${verify}(key)
    	local body = "key=" .. key .. "&proof=" .. ${digest}(key .. ${cfg}.salt)
    	local chunks = {}
    	local ok, code = http.request({
    		url = ${cfg}.endpoint .. ${str(path)},
    		method = "POST",
    		headers = { ["content-length"] = #body, ["x-api-key"] = ${cfg}.api_key },
    		source = ltn12.source.string(body),
    		sink = ltn12.sink.table(chunks),
    	})
    	return ok and code == 200 and table.concat(chunks) == ${digest}(${cfg}.build_id .. key)
    end

    local function ${run}(...)
    	if not ${verify}(${load}()) then
    		io.stderr:write("license check failed [" .. ${cfg}.build_id:sub(1, 8) .. "]\\n")
    		os.exit(1)
    	end
    	return ...
    end

    return ${run}(...)
  `);
  return { source, strings: [endpoint, path, file, env, c.buildId, c.salt, c.apiKey] };
}
