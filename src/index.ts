/**
 * BLA-Lua public API.
 *
 *     import { protect, audit, verifyProtected } from "bla-lua";
 *     const { output, report } = protect(obfuscatedSource, { profile: "balanced" });
 *
 * Sources are binary strings (one char per byte): read files with
 * `readFileSync(path, "latin1")` and write output with `"latin1"` so every byte
 * of the obfuscator's output survives unchanged.
 */
export { PACKAGE, PRODUCT, VERSION } from "./identity.js";
export { lex, LuaSyntaxError, type Token, type LexResult } from "./core/lexer.js";
export { analyzeStructure, type Structure, type DialectFeature } from "./core/structure.js";
export { estimateTokens } from "./core/tokens.js";
export {
  protect,
  resolveOptions,
  ProtectionError,
  type ProtectOptions,
  type ProtectResult,
  type ProtectReport,
  type Manifest,
  type Profile,
} from "./engine/protect.js";
export { audit, traceCanaries, type AuditReport, type Finding } from "./engine/audit.js";
export { verifyProtected, type VerifyReport } from "./engine/verify.js";
export { compareRuntime, type RuntimeComparison } from "./engine/runtime.js";
export { evaluateGuardSource } from "./shields/predicates.js";
export { DEFAULT_NOTICE, DECOY_KINDS, type DecoyKind } from "./shields/inject.js";
export type { Flavor, Canary } from "./shields/context.js";
