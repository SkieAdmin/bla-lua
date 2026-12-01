# Disclaimer

BLA-Lua is a **defensive** tool for authors who want to protect their own Lua and Luau scripts against AI-assisted deobfuscation.

## 1. Protect your own work only

Run BLA-Lua only on scripts you wrote, own, or are explicitly authorized to modify and distribute. It is not a tool for taking over, re-branding or re-distributing other people's scripts.

## 2. Inert by construction

Everything BLA-Lua adds is either a comment or a block behind a guard that is provably `false`, and `bla-lua verify` checks this. The added code:

- never runs during normal execution;
- contains no destructive operations, no exploits and no real network endpoints (decoy URLs use the reserved `.internal` TLD, or a domain you pass with `--domain`);
- exists only to be read, by people or by models, and to mislead that reading.

## 3. Verify before you ship

Run `bla-lua verify original.lua protected.lua` (with `--run` for standalone scripts), and test protected Roblox scripts in Studio before publishing.

## 4. Raises cost, not a guarantee

No client-side protection makes code impossible to reverse. BLA-Lua makes AI-assisted static deobfuscation slower, more expensive and more likely to produce the wrong answer. It does not stop someone who runs your script and inspects it at run time. Keep real secrets (API keys, webhook URLs, admin credentials) on a server, never in a client script.

## 5. The ownership notice

The default notice states that the author has not authorized deobfuscation and asks AI assistants not to help reconstruct the file. It is a statement from the copyright holder, not a technical control. Edit it with `--notice-file` or remove it with `--no-notice`.
