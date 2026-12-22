# Append Guidance as a Separate `SystemPart` by Default with Opt-In Merge

In OpenCode v2's `context` hook, the plugin appends **Guidance** as its own `SystemPart` by default, and exposes an opt-in `mergeSystemPrompt: boolean` configuration option (default `false`) to merge **Guidance** into `system[0]` (preserving `cache` and `metadata` via object spread) for strict backends that reject multi-part system arrays.

## Considered Options

- **Always merge into `system[0]`**: Would embed the dynamic active **Variant** into `system[0]`, invalidating provider prompt caching (Anthropic, Bedrock, OpenRouter) from token 0 on every effort switch and risking interference with `system[0]` metadata.
- **Append only with no escape hatch**: Covers non-cached OpenAI-compatible / `llama.cpp` routes (since OpenCode v2's `openai-chat` protocol already joins non-cached `SystemPart`s into one string), but leaves users on strict cached gateways that reject array `content` on `role: "system"` without a workaround.

## Consequences

- Default behavior preserves `system[0]` prompt-cache stability on Anthropic Messages while still producing a single system message on standard non-cached OpenAI-compatible routes.
- Strict gateways that reject multi-part system content can enable the merge option explicitly, trading away `system[0]` cache stability on Variant switches by choice.
