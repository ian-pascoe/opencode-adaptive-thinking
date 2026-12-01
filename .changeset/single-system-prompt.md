---
"opencode-adaptive-thinking": patch
---

Merge the adaptive-thinking guidance into the existing first system message instead of pushing a second one. Strict chat templates (e.g. llama.cpp) accept exactly one system message and reject additional ones, which breaks template rendering. When no system message exists yet, the guidance is still injected as a standalone entry.
