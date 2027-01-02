---
"opencode-adaptive-thinking": patch
---

Fix three concurrency bugs: preserve and delete Turn Overrides atomically across async variant lookup, enforce the 30s unknown-model refresh cooldown after failed or empty post-load catalog refreshes, and prevent in-flight catalog refreshes from repopulating cache state or logging errors after teardown.
