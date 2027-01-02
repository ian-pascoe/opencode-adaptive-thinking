<div align='center'>
    <br/>
    <br/>
    <h3>opencode-adaptive-thinking</h3>
    <p>Adaptive Thinking Plugin for OpenCode.</p>
    <a href="https://www.npmjs.com/package/opencode-adaptive-thinking"><img src="https://img.shields.io/npm/v/opencode-adaptive-thinking?style=for-the-badge&logo=npm&label=npm&color=cb3837" alt="npm version" /></a>
    <br/>
    <br/>
</div>

## Overview

`opencode-adaptive-thinking` is an OpenCode v2 plugin that lets agents actively adjust model reasoning effort during a session.

The plugin injects adaptive-thinking guidance into the system prompt and exposes a tool for switching to one of the current model's valid reasoning-effort variants.

## Requirements

- OpenCode v2 compatible with `@opencode/plugin` `^2.6.0`. (OpenCode v1 users should stay on `0.1.x`.)
- A selected model that exposes reasoning-effort variants such as `none`, `low`, `medium`, `high`, or `xhigh`.

## Installation

Add the package to your OpenCode v2 config `plugins` list:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-adaptive-thinking"]
}
```

To customize behavior, use the `{ "package", "options" }` object form shown below.

## Configuration

The plugin accepts these optional settings:

- `enabled`: enable or disable the plugin without removing it from config. Defaults to `true`.
- `toolName`: name of the reasoning-effort tool exposed to agents (must be non-empty). Defaults to `set_reasoning_effort`.
- `toolDescription`: description for the reasoning-effort tool. Defaults to `Set your reasoning effort`.
- `systemPrompt`: custom adaptive-thinking guidance injected into the system prompt.
- `mergeSystemPrompt`: merge guidance into the first existing `SystemPart` (`system[0]`, preserving its `cache` and `metadata`) instead of appending a separate `SystemPart`. Defaults to `false` to preserve prompt caching on providers like Anthropic while OpenCode v2 already joins non-cached parts on OpenAI-compatible routes; enable this for strict cached gateways that reject multi-part system arrays.

### Example

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-adaptive-thinking",
      "options": {
        "enabled": true,
        "toolName": "set_reasoning_effort",
        "toolDescription": "Set your reasoning effort",
        "mergeSystemPrompt": false,
        "systemPrompt": "Actively choose the lowest reasoning effort that can safely complete the task. Raise effort for ambiguity, debugging, risky changes, or multi-step synthesis."
      }
    }
  ]
}
```

## Behavior

Agents receive system guidance to manage reasoning effort actively: lowering it for trivial or routine turns and raising it for ambiguity, debugging, risky changes, or multi-step synthesis. The plugin also exposes the configured tool, `set_reasoning_effort` by default, with these arguments:

- `level`: one of the valid reasoning-effort variants for the current model.
- `persist`: when `true`, persist the selected variant on the session via OpenCode (`switchModel`) and clear any active turn override. When `false` or omitted, apply a turn-scoped override to subsequent primary requests in the current turn and clear it when the session returns to idle.

Example temporary change:

```json
{
  "level": "high",
  "persist": false
}
```

Example persisted change:

```json
{
  "level": "low",
  "persist": true
}
```

By default, guidance is appended as its own `SystemPart` so the base system prompt remains cache-stable when reasoning effort changes; set `mergeSystemPrompt: true` if your provider rejects multi-part system blocks. Turn overrides only apply to primary requests (`kind === "primary"`) and are automatically cleared if the session switches to a model that does not support the overridden variant.

## Troubleshooting

If the tool returns `no valid reasoning effort levels are available for this session`, check that the active model exposes variants in OpenCode. Some providers or models may not support reasoning-effort levels.

If the tool returns `Invalid reasoning effort level`, use one of the levels listed in the system prompt for the current session.

If configuration errors appear in the OpenCode server logs, check the plugin options against the documented keys and value types. Invalid configuration disables the plugin safely without blocking startup.

## Development

```bash
pnpm install
```

The pre-commit hook runs `oxfmt --check` and `oxlint` on staged files only (`pnpm lint:staged`). Typecheck, tests, and the build are left to CI. Check a change locally with targeted commands: the test files it touches (`pnpm exec vitest run <file>`), `pnpm typecheck`, and format and lint on the changed files.
