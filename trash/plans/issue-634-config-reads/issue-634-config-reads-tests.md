# Tests: issue-634-config-reads

## Coverage map
| Plan step | Test | Coverage |
|-----------|------|----------|
| 1-2 | T1 per-key "1" | every boolean registry key |
| 2 | T3 named error | empty model -> ConfigError |
| 2 | T4 every provider branch | model key per provider |
| 3 | T5 modelTag | label per provider |
| 4 | T6 providerIsLocal | on-words + fail closed |
| 5 | T2 BOOLY | one on-word list |
| 6 | T7 model-read guard | no raw model reads |
| 7 | T8 boot | deepseek, no model |

## Test cases
**T1 configOn accepts "1" for each boolean key** (`tests/unit/lib/config-values.test.js`). One generated test per key in `CONFIG.filter(type==="boolean")`. Set key="1" -> `configOn(key) === true`; set "0" -> false. Edge: " 1 ", "YES". Note: green already since 96b6e84e; it pins the contract per key.

**T2 BOOLY is ON_WORDS + OFF_WORDS.** Assert set equality. Edge: no extra word.

**T3 empty model is a named ConfigError.** Temporarily set the `DEEPSEEK_MODEL` registry default to "" and unset env. `resolveProvider({name:"deepseek"})` throws `ConfigError`, message has `DEEPSEEK_MODEL`. Restore default in finally. Red today: returns model "".

**T4 providerModel per provider.** For each of anthropic, claude-code, deepseek, gemini, codex, llamacpp: env unset -> registry default; env set -> env value; override wins. Red today: `providerModel` does not exist.

**T5 modelTag per provider.** AI_PROVIDER=deepseek, no DEEPSEEK_MODEL -> "deepseek-v4-flash" (red today: "claude-haiku-..."). AI_PROVIDER=gemini, GEMINI_MODEL=x -> "x". AI_PROVIDER unset -> not a throw. Also call `proposeMemoryHandler` with a stub store and assert the saved `source`.

**T6 providerIsLocal** (`tests/integration/mcp/index.test.js`). "on", "true", "1" -> true (red today for "on"). Unset, "0", "off" -> false.

**T7 model-read guard.** Scan lib, mcp, db, server.js for `process.env.(ANTHROPIC|DEEPSEEK|GEMINI|CODEX)_MODEL` and `process.env.LLAMACPP_MODEL` outside the llama.cpp engine allow-list. Red today: 5 copies + resolveProvider.

**T8 deepseek boot** (`tests/integration/server/deepseek-boot.test.js`). Build the agent the way boot does, with AI_PROVIDER=deepseek, DEEPSEEK_API_KEY=dummy, no DEEPSEEK_MODEL, scratch SQLITE_PATH, no network. Assert no TypeError and `provider.model === "deepseek-v4-flash"`. Edge: registry default "" -> ConfigError naming DEEPSEEK_MODEL, not TypeError.

## Execution order
T1, T2, T4 (unit) -> T3, T5, T7 -> T6 (integration) -> T8 -> full suites -> live isolated boot.

## Required setup
Env save/restore helper already in config-values.test.js. Scratch dirs via mkdtemp, removed in `t.after`. No network, no model.
