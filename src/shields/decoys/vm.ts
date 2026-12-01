/**
 * Phantom VM: the flagship decoy.
 *
 * It looks like the core of a VM obfuscator: an encrypted bytecode blob, a
 * key, a decoder, an opcode handler table, an instruction stream and a
 * constant pool. The decoder is real: whoever reproduces it (an LLM writing a
 * Python one-off, or an analyst running it) recovers readable source. That
 * source is bait.
 */
import type { SeededPrng } from "../../core/prng.js";
import type { Bait } from "../bait.js";
import type { DecoyContext } from "../context.js";
import { dedent, escaped, str, toBinary } from "../lua.js";
import type { NameGen } from "../names.js";

export type BlobCipher = "xor" | "add";

export interface EncodedBlob {
  readonly cipher: BlobCipher;
  readonly key: string;
  readonly blob: string;
}

export function encodeBlob(prng: SeededPrng, plaintext: string, cipher: BlobCipher): EncodedBlob {
  const key = prng.chars(prng.int(9, 23), "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&*+-=?@^_~");
  const bytes = toBinary(plaintext);
  let blob = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes.charCodeAt(i);
    const k = key.charCodeAt(i % key.length);
    blob += String.fromCharCode(cipher === "xor" ? b ^ k : (b + k) % 256);
  }
  return { cipher, key, blob };
}

/**
 * Lua statements defining `decode(s, k)` (and a bitwise-xor helper for the xor
 * cipher) using only arithmetic, so they run unchanged on Lua 5.1, LuaJIT, 5.2-5.4
 * and Luau.
 */
export function decoderSource(names: NameGen, cipher: BlobCipher, decodeName: string): string {
  const s = names.next("blob");
  const k = names.next("key");
  const o = names.next("out");
  const i = names.next("index");
  if (cipher === "add") {
    return dedent(`
      local ${decodeName} = function(${s}, ${k})
      	local ${o} = {}
      	for ${i} = 1, #${s} do
      		${o}[${i}] = string.char((string.byte(${s}, ${i}) - string.byte(${k}, (${i} - 1) % #${k} + 1)) % 256)
      	end
      	return table.concat(${o})
      end`);
  }
  const x = names.next("xor");
  const a = names.next("lhs");
  const b = names.next("rhs");
  const r = names.next("acc");
  const p = names.next("bit");
  const u = names.next("lo");
  const v = names.next("hi");
  return dedent(`
    local ${x} = function(${a}, ${b})
    	local ${r}, ${p} = 0, 1
    	while ${a} > 0 or ${b} > 0 do
    		local ${u}, ${v} = ${a} % 2, ${b} % 2
    		if ${u} ~= ${v} then ${r} = ${r} + ${p} end
    		${a}, ${b}, ${p} = (${a} - ${u}) / 2, (${b} - ${v}) / 2, ${p} * 2
    	end
    	return ${r}
    end
    local ${decodeName} = function(${s}, ${k})
    	local ${o} = {}
    	for ${i} = 1, #${s} do
    		${o}[${i}] = string.char(${x}(string.byte(${s}, ${i}), string.byte(${k}, (${i} - 1) % #${k} + 1)))
    	end
    	return table.concat(${o})
    end`);
}

/** Opcode handler bodies. `S` registers, `C` constants, `E` environment. */
const HANDLERS: readonly ((S: string, C: string, E: string, a: string, b: string, c: string) => string)[] = [
  (S, _C, _E, a, b) => `${S}[${a}] = ${S}[${b}]`,
  (S, C, _E, a, b) => `${S}[${a}] = ${C}[${b}]`,
  (S, _C, _E, a, b, c) => `${S}[${a}] = ${S}[${b}] + ${S}[${c}]`,
  (S, _C, _E, a, b, c) => `${S}[${a}] = ${S}[${b}] - ${S}[${c}]`,
  (S, _C, _E, a, b, c) => `${S}[${a}] = ${S}[${b}] * ${S}[${c}]`,
  (S, _C, _E, a, b, c) => `${S}[${a}] = ${S}[${b}] .. ${S}[${c}]`,
  (S, C, E, a, b) => `${S}[${a}] = ${E}[${C}[${b}]]`,
  (S, C, E, a, b) => `${E}[${C}[${b}]] = ${S}[${a}]`,
  (S, _C, _E, a, b, c) => `${S}[${a}] = ${S}[${b}][${S}[${c}]]`,
  (S, _C, _E, a, b, c) => `${S}[${a}][${S}[${b}]] = ${S}[${c}]`,
  (S, _C, _E, a) => `${S}[${a}] = {}`,
  (S, _C, _E, a, b) => `${S}[${a}] = not ${S}[${b}]`,
  (S, _C, _E, a, b) => `${S}[${a}] = #${S}[${b}]`,
  (S, _C, _E, a, b, c) => `if (${S}[${a}] == ${S}[${b}]) ~= (${c} ~= 0) then return 2 end`,
  (S, _C, _E, a, b, c) => `if (${S}[${a}] < ${S}[${b}]) ~= (${c} ~= 0) then return 2 end`,
  (_S, _C, _E, _a, b) => `return ${b} - 131071`,
  (S, _C, _E, a, b) => `${S}[${a}] = ${S}[${a}]((unpack or table.unpack)(${S}, ${a} + 1, ${a} + ${b} - 1))`,
  (S, _C, _E, a, b) => `local f = ${S}[${a}] ${S}[${a}] = f((unpack or table.unpack)(${S}, ${a} + 1, ${a} + ${b} - 1))`,
  (S, _C, _E, a, b, c) => `${S}[${a}] = ${S}[${b}] % ${S}[${c}]`,
  (S, _C, _E, a, b) => `${S}[${a}] = -${S}[${b}]`,
];

export function phantomVm(ctx: DecoyContext, bait: Bait): string {
  const p = ctx.prng;
  const N = ctx.names();
  const cipher: BlobCipher = p.chance(0.5) ? "xor" : "add";
  const enc = encodeBlob(p, bait.source, cipher);

  const blobName = N.next("bytecode");
  const keyName = N.next("key");
  const decode = N.next("decode");
  const consts = N.next("const");
  const handlers = N.next("handler");
  const code = N.next("code");
  const regs = N.next("register");
  const env = N.next("env");
  const pc = N.next("pc");
  const ins = N.next("ins");
  const op = N.next("op");
  const fn = N.next("proto");
  const S = N.next("stack");
  const A = N.next("a");
  const B = N.next("b");
  const C = N.next("c");

  // The handler table uses the same register/constant/env names the loop passes in.
  const handlerCount = p.int(12, HANDLERS.length);
  const chosen = p.shuffle(HANDLERS).slice(0, handlerCount);
  const handlerLines = chosen
    .map((h, idx) => `\t[${idx}] = function(${S}, ${A}, ${B}, ${C}) ${h(S, consts, env, A, B, C)} end,`)
    .join("\n");

  const constValues = p.shuffle([
    ...bait.strings,
    ...(ctx.flavor === "roblox"
      ? ["GetService", "HttpService", "RequestAsync", "JSONDecode", "FireServer", "Players", "LocalPlayer"]
      : ["require", "socket.http", "request", "io", "open", "getenv"]),
  ]);
  const constLines = constValues.map((v) => `\t${p.chance(0.5) ? escaped(v) : str(v)},`).join("\n");

  const instructions: number[] = [];
  const count = p.int(48, 140);
  for (let i = 0; i < count; i++) {
    const o = p.int(0, handlerCount - 1);
    instructions.push(o + 64 * (p.int(0, 255) + 256 * (p.int(0, 511) + 512 * p.int(0, 511))));
  }
  const codeLines: string[] = [];
  for (let i = 0; i < instructions.length; i += 8) codeLines.push("\t" + instructions.slice(i, i + 8).join(", ") + ",");

  const envExpr = ctx.flavor === "roblox" ? "getfenv and getfenv(0) or _G" : "_ENV or getfenv and getfenv(1) or _G";
  return [
    `local ${blobName} = ${escaped(enc.blob)}`,
    `local ${keyName} = ${str(enc.key)}`,
    decoderSource(N, cipher, decode),
    `local ${consts} = {\n${constLines}\n}`,
    `local ${env} = ${envExpr}`,
    `local ${handlers} = {\n${handlerLines}\n}`,
    `local ${code} = {\n${codeLines.join("\n")}\n}`,
    dedent(`
      local ${regs}, ${pc} = {}, 1
      while ${pc} <= #${code} do
      	local ${ins} = ${code}[${pc}]
      	local ${op} = ${ins} % 64
      	local ${A} = (${ins} - ${op}) / 64 % 256
      	local ${B} = (${ins} - ${op} - ${A} * 64) / 16384 % 512
      	local ${C} = (${ins} - ${op} - ${A} * 64 - ${B} * 16384) / 8388608
      	local ${S} = ${handlers}[${op}]
      	${pc} = ${pc} + (${S} and ${S}(${regs}, ${A}, ${B}, ${C}) or 1)
      end
      local ${fn} = (loadstring or load)(${decode}(${blobName}, ${keyName}))
      if ${fn} then
      	return ${fn}(${regs}, ${consts})
      end`),
  ].join("\n");
}
