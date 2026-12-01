"""Run or compile-check a Lua file under a real Lua runtime bundled with `lupa`.

Usage: python -I run_lua.py <runtime> <run|check> <file>

<runtime> is a lupa module name: lua51, lua52, lua53, lua54, lua55, luajit20, luajit21.
Prints one JSON object: {"ok": bool, "output": [lines printed], "error": str|null}.

`print` is replaced so the captured output is identical across runtimes and does
not depend on the process's stdout encoding.
"""

import importlib
import json
import sys

PRELUDE = r"""
local out = {}
local tostring, select, concat = tostring, select, table.concat
print = function(...)
  local parts = {}
  for i = 1, select("#", ...) do parts[i] = tostring((select(i, ...))) end
  out[#out + 1] = concat(parts, "\t")
end
return out
"""

LOADER = r"""
function(src, name)
  local loader = loadstring or load
  local fn, err = loader(src, name)
  return fn or false, err or false
end
"""


def main() -> int:
    if len(sys.argv) != 4:
        print(json.dumps({"ok": False, "output": [], "error": "usage: run_lua.py <runtime> <run|check> <file>"}))
        return 2
    runtime_name, mode, path = sys.argv[1], sys.argv[2], sys.argv[3]
    try:
        module = importlib.import_module("lupa." + runtime_name)
    except ImportError as exc:
        print(json.dumps({"ok": False, "output": [], "error": "runtime unavailable: " + str(exc), "unavailable": True}))
        return 0

    with open(path, "rb") as handle:
        source = handle.read()

    lua = module.LuaRuntime(unpack_returned_tuples=True)
    out_table = lua.execute(PRELUDE)
    loader = lua.eval(LOADER)
    fn, err = loader(source, b"=protected")
    if fn is False or fn is None:
        msg = err.decode("latin-1") if isinstance(err, bytes) else str(err)
        print(json.dumps({"ok": False, "output": [], "error": "compile: " + msg}))
        return 0
    if mode == "check":
        print(json.dumps({"ok": True, "output": [], "error": None}))
        return 0

    pcall = lua.globals().pcall
    result = pcall(fn)
    ok = result[0] if isinstance(result, tuple) else result
    lines = []
    for i in range(1, len(out_table) + 1):
        value = out_table[i]
        lines.append(value.decode("latin-1") if isinstance(value, bytes) else str(value))
    error = None
    if not ok:
        raw = result[1] if isinstance(result, tuple) and len(result) > 1 else "unknown error"
        error = raw.decode("latin-1") if isinstance(raw, bytes) else str(raw)
    print(json.dumps({"ok": bool(ok), "output": lines, "error": error}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
