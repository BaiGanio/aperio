# Live check — plan A (2026-12-17)

Isolated Aperio (port 31411, scratch DB and runtime root, own llama-server on 18081), `unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS`, ctx 128000, `APERIO_LOG_CACHE_FINGERPRINT=on`.
Preset got `chat-template-file = …/templates/chat-template-qwen4-<hash>.jinja`; log: "late-tools chat template (qwen4)".

Turns: (1) "remember my favourite colour is teal" → remember; (2) "use tool_search to load the github tools, list names" → tool_search, 22 → 28 tools; (3) "what is my favourite colour?" → answered "teal".

| Request | Tokens read | Prompt-eval | f_keep |
|---|---|---|---|
| First (cold, boot warm-up) | 12998 | 48.3 s | – |
| next | 925 | 4.1 s | 0.999 |
| next | 65 | 0.5 s | 1.000 |
| next | 723 | 3.4 s | 1.000 |
| after tool_search loaded 6 tools | 1960 | 8.7 s | 1.000 |
| turn 3 (6 late-tool notes before the user message) | 2526 | 10.6 s | 1.000 |

- No full re-read after the first request. The tool load that cost 69 s in `baseline.md` now reads only the new tail.
- `layoutBaseHash` was the same on all 7 requests.
- `sysHash` changed once, warm-up → first turn (33445 → 34893 bytes: per-turn system-prompt parts). It cost 925 tokens here, not a full re-read. Step 4 still open.
- Loaded tools' schemas are sent twice: in the tool_search result and in the next turn's note.
