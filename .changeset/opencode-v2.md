---
"opencode-adaptive-thinking": major
---

Migrate to OpenCode v2 (`@opencode/plugin` `^2.6.0`), closing #28, and add opt-in single-system-part merging for strict chat templates (#21, #31).

### Breaking Changes

- Drop OpenCode v1 (`@opencode-ai/plugin` / `@opencode-ai/sdk`); export an OpenCode v2 default plugin definition (`Plugin.define({ id: "opencode-adaptive-thinking", setup })`). OpenCode v1 users should stay on `0.1.x`.
- Update OpenCode configuration from v1 `"plugin"` tuple syntax to v2 `"plugins"` array / `{ "package", "options" }` object syntax.
- Remove the `quiet` config option (v2 server plugins no longer have a server-side toast API; invalid configuration is logged via `console.error` and safely disables the plugin). Unknown keys like leftover `quiet` are stripped rather than failing config validation.

### Highlights

- Use `ctx.session.switchModel(...)` for persisted Session Selections (`persist: true`) and `ctx.session.hook("experimental.model.resolve")` for turn-scoped Turn Overrides (`persist: false`), clearing overrides on `session.status` idle (including aborts/errors) and `experimental.step` (`first: true`) — eliminating v1's synthetic `promptAsync` message hack and multi-override reset bugs.
- Append adaptive-thinking Guidance as a separate `SystemPart` by default (preserving `system[0]` prompt caching on Anthropic while OpenCode v2 joins non-cached OpenAI-compatible parts automatically) and add an opt-in `mergeSystemPrompt` option (default `false`) that merges into `system[0]` while preserving `cache` and `metadata`.
- Emit `.d.ts` type declarations and declare `exports` / `types` in `package.json`.
