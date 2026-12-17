# Spike A — late tools rendered in the chat (2026-12-17)

Own llama-server (build 12977), port 18081, `unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS`, `-np 1 -c 16384`, thinking off.
Custom template = model template + 2 edits: tools named in `chat_template_kwargs.late_tools` ([{name, at}]) are left out of the top tools block and rendered as a system note before message `at`. `tools` still carries every tool, so llama.cpp still parses the calls.

| Run | Request | cache_n | prompt_n | prompt ms | read_file call |
|---|---|---|---|---|---|
| Control (original template) | 1: 3 tools | 0 | 2034 | 6610 | – |
| Control (original template) | 2: + read_file | **0** | 2196 | 7685 | ok |
| Late template | 1: 4 tools, read_file late | 0 | 2034 | 6579 | – |
| Late template | 2: + 2 msgs | **2034** | 190 | 1131 | "{\"path\":\"/tmp/notes.md\",\"offset\":10,\"limit\":20}" |
| Late template | 3: + tool result + user | **2277** | 44 | 643 | next call: {"name":"recall","arguments":"{\"query\":\"milk\"}"} |

/apply-template check: top block has no read_file; the note sits before the user message that asks for it.

Result: works on Qwen4. Open: Gemma 4 template, thinking on, many late tools, history trim past the `at` index, the Aperio request builder.

## Gemma 4 run — `unsloth/gemma-4-E4B-it-qat-GGUF:UD-Q4_K_XL`, same setup

Gemma renders tools at the end of the system turn (after Aperio's system prompt), not before it. It is not hybrid, so llama.cpp can reuse part of the cache.

| Run | Request | cache_n | prompt_n | prompt ms | call |
|---|---|---|---|---|---|
| Control | 1: 3 tools | **0** | 1889 | 2733 | – |
| Control | 2: + read_file | **1828** | 210 | 395 | "read_file {\"limit\":20,\"offset\":10,\"path\":\"/tmp/notes.md\"}" |
| Control | 3: next turn | **2067** | 48 | 155 | "recall {\"query\":\"milk\"}" |
| Late template | 1: read_file late | **0** | 1889 | 2917 | – |
| Late template | 2: + 2 msgs | **1889** | 169 | 413 | "read_file {\"limit\":20,\"offset\":10,\"path\":\"/tmp/notes.md\"}" |
| Late template | 3: next turn | **2087** | 48 | 146 | "recall {\"query\":\"milk\"}" |

/apply-template check: first turn has no read_file; the note sits before the user message that asks for it.

Result: on Gemma the original template already reuses up to the tools block; a tool load re-reads the tools block **plus the whole chat after it**. Here the chat is tiny (61 tokens lost). In a real 20k-token session that is the whole history. The late template removes that re-read (all of request 1 reused).

## Ornith-1.0-9B (`protoLabsAI/Ornith-1.0-9B-MTP-GGUF:Q4_K_M`, arch qwen35, hybrid)

| Run | Request | cache_n | prompt_n | prompt ms | call |
|---|---|---|---|---|---|
| Control | 1: 3 tools | **0** | 2134 | 10429 | – |
| Control | 2: + read_file | **0** | 2298 | 10530 | "read_file {\"path\":\"/tmp/notes.md\",\"offset\":10,\"limit\":20}" |
| Control | 3: next turn | **2351** | 49 | 414 | "recall {\"query\":\"milk\"}" |
| Late template | 1: read_file late | **0** | 2134 | 10485 | – |
| Late template | 2: + 2 msgs | **2134** | 192 | 1097 | "read_file {\"path\":\"/tmp/notes.md\",\"offset\":10,\"limit\":20}" |
| Late template | 3: next turn | **2379** | 49 | 407 | "recall {\"query\":\"milk\",\"limit\":10}" |

Tools render first, then the system prompt, in one system turn (Qwen3.5-family template, not the Qwen4 one). Hybrid: the control re-reads everything on a tool load (0 reused, 10.5 s). Late template: all of request 1 reused, 1.1 s. /apply-template check passed.

## Gemma 4 26B-A4B (`unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL`)

| Run | Request | cache_n | prompt_n | prompt ms | call |
|---|---|---|---|---|---|
| Control | 1: 3 tools | **0** | 1893 | 5729 | – |
| Control | 2: + read_file | **1828** | 214 | 1007 | "read_file {\"limit\":20,\"offset\":10,\"path\":\"/tmp/notes.md\"}" |
| Control | 3: next turn | **2038** | 81 | 614 | "recall {\"query\":\"milk\"}" |
| Late template | 1: read_file late | **0** | 1893 | 4958 | – |
| Late template | 2: + 2 msgs | **1889** | 173 | 791 | "read_file {\"limit\":20,\"offset\":10,\"path\":\"/tmp/notes.md\"}" |
| Late template | 3: next turn | **2058** | 81 | 529 | "recall {\"query\":\"milk\"}" |

Template differs from E4B (other hash), but the 3 patch points from the E4B patch matched exactly once each, so the same edits applied unchanged. Same picture as E4B. /apply-template check passed.

## Takeaway

Hybrid models (Qwen4, Ornith/Qwen3.5 family) lose the whole cache on a tool load; the late template fixes it (about 10x faster on the load turn). Normal models (Gemma 4) lose only the tools block plus the chat after it; the late template keeps all of it. Templates differ per model even inside a family, so the edits must be applied to the model's own template at start-up, with a fallback when a patch point is missing.
