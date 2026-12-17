# Baseline (Step 0) — 2026-12-17

Isolated Aperio (port 31411, scratch DB, own llama-server on 18081), today's code, `APERIO_LOG_CACHE_FINGERPRINT=on`, model `unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS`, ctx 128000. Prompt: "run the capability exam". Stopped after ~14 min, during the §0 import (no drills yet).

| Cause | Requests | Prompt-eval time |
|---|---|---|
| Start-up: warm-up / greeting / first turn send different prefixes (no tools vs 22 vs 24 tools, 3 system-prompt hashes), each evicts the single slot | 4 | ~145 s |
| Tool loaded mid-session (toolCount 24 → 25) | 1 (f_keep 0.314) | 69 s |
| Late change near the chat tail (f_keep 0.876), cause unconfirmed: approval record insert or the aborted continuation turn | 1 | 22 s |
| Normal requests, full reuse | 14 | ~41 s |

- Total prompt-eval: 277 s; breaks: 236 s (85 %).
- toolCount per request: 22, 0, 24, 24, 24, 25 × 14.
- Side finding: a duplicate approval (`confirm_action` + `interrupt_decision` for one token) aborted the running continuation turn — fixed separately.
