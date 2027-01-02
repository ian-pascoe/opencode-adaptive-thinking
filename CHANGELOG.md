# opencode-adaptive-thinking

## 1.0.1

### Patch Changes

- [#38](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/38) [`bea3639`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/bea3639a3bbd715df0a2012895a42e09e791e1bf) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Fix three concurrency bugs: preserve and delete Turn Overrides atomically across async variant lookup, enforce the 30s unknown-model refresh cooldown after failed or empty post-load catalog refreshes, and prevent in-flight catalog refreshes from repopulating cache state or logging errors after teardown.

## 1.0.0

### Major Changes

- [#32](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/32) [`8e21011`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/8e21011e5b4356af24b1d1b03a4f6e96bafbb063) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Migrate to OpenCode v2 (`@opencode/plugin` `^2.6.0`), closing [#28](https://github.com/ian-pascoe/opencode-adaptive-thinking/issues/28), and add opt-in single-system-part merging for strict chat templates ([#21](https://github.com/ian-pascoe/opencode-adaptive-thinking/issues/21), [#31](https://github.com/ian-pascoe/opencode-adaptive-thinking/issues/31)).

  ### Breaking Changes
  - Drop OpenCode v1 (`@opencode-ai/plugin` / `@opencode-ai/sdk`); export an OpenCode v2 default plugin definition (`Plugin.define({ id: "opencode-adaptive-thinking", setup })`). OpenCode v1 users should stay on `0.1.x`.
  - Update OpenCode configuration from v1 `"plugin"` tuple syntax to v2 `"plugins"` array / `{ "package", "options" }` object syntax.
  - Remove the `quiet` config option (v2 server plugins no longer have a server-side toast API; invalid configuration is logged via `console.error` and safely disables the plugin). Unknown keys like leftover `quiet` are stripped rather than failing config validation.

  ### Highlights
  - Use `ctx.session.switchModel(...)` for persisted Session Selections (`persist: true`) and `ctx.session.hook("experimental.model.resolve")` for turn-scoped Turn Overrides (`persist: false`), clearing overrides on `session.status` idle (including aborts/errors) and `experimental.step` (`first: true`) — eliminating v1's synthetic `promptAsync` message hack and multi-override reset bugs.
  - Append adaptive-thinking Guidance as a separate `SystemPart` by default (preserving `system[0]` prompt caching on Anthropic while OpenCode v2 joins non-cached OpenAI-compatible parts automatically) and add an opt-in `mergeSystemPrompt` option (default `false`) that merges into `system[0]` while preserving `cache` and `metadata`.
  - Emit `.d.ts` type declarations and declare `exports` / `types` in `package.json`.

## 0.1.6

### Patch Changes

- [#18](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/18) [`defb743`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/defb7432816a8d25e4610d73121e558ad8d4eece) Thanks [@mauriciozaffari](https://github.com/mauriciozaffari)! - Preserve the active model when synthetic prompts adjust reasoning effort and when temporary overrides reset after a session becomes idle. This prevents OpenCode from falling back to the agent/provider default model instead of the model that was selected when the reasoning change was initiated.

## 0.1.5

### Patch Changes

- [#16](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/16) [`f4c5e6a`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/f4c5e6af7695fd51c54a5b4eb7253c1d42f965b2) Thanks [@mauriciozaffari](https://github.com/mauriciozaffari)! - Preserve the active agent when synthetic prompts adjust reasoning effort and when temporary overrides reset after a session becomes idle. This prevents OpenCode from routing follow-up work to the default agent instead of the agent that initiated the change.

## 0.1.4

### Patch Changes

- [#13](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/13) [`08757ee`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/08757ee3df6954758243f2a44f7887b40d5f640e) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Bump dependencies

## 0.1.3

### Patch Changes

- [#10](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/10) [`8fe70ee`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/8fe70ee673b0c657a20dcf49ed4cd96f3056ceb3) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Update dependencies

## 0.1.2

### Patch Changes

- [#8](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/8) [`0afb0c6`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/0afb0c6df61980588ef072a756412b7a66d16772) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Honor quiet invalid-config handling, ignore stale cached reasoning effort after model changes, and resolve fallback agent variants from the newest relevant message.

## 0.1.1

### Patch Changes

- [#6](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/6) [`132dce4`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/132dce4cc88371244472209d801f688ba2c739fb) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Bound adaptive-thinking session state with an LRU cache to prevent unbounded growth across long-running OpenCode processes.

## 0.1.0

### Minor Changes

- [#3](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/3) [`dbe24bc`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/dbe24bc3138eb19473e2f07dc62c0879776bf44b) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Add plugin options for enabling/disabling the plugin, customizing the reasoning-effort tool, and overriding injected system guidance.

## 0.0.2

### Patch Changes

- [#1](https://github.com/ian-pascoe/opencode-adaptive-thinking/pull/1) [`5616012`](https://github.com/ian-pascoe/opencode-adaptive-thinking/commit/561601203dc7c20b1a0a9a2a275b835bb0e1eb7d) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Harden reasoning effort state handling so temporary settings reset once, persisted settings do not reset on idle, invalid levels are rejected before mutation, and system guidance is added as one consolidated prompt entry.
