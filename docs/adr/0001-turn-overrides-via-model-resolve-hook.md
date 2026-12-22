# Use `experimental.model.resolve` for Turn Overrides and `switchModel` for Session Selections

In OpenCode v2, persisted reasoning changes (`persist: true`) call `ctx.session.switchModel(...)` to update the session's active **Variant** (and clear any active **Turn Override**), while temporary turn-scoped overrides (`persist: false`) intercept `kind === "primary"` requests in `ctx.session.hook("experimental.model.resolve")` and clear in memory when `session.status` transitions to `"idle"` or when `experimental.step` signals a fresh turn (`event.first === true`) (as well as when the session switches to a model that does not support the overridden **Variant**). All OpenCode hook wiring is isolated behind an internal adapter seam so any future rename of the experimental hooks stays localized.

## Considered Options

- **Synthetic ignored messages via `promptAsync` (V1 approach)**: No longer necessary in V2 and historically caused multi-override reset bugs when synthetic messages polluted the reset baseline.
- **`switchModel` + reset via `switchModel` on idle**: Avoids `experimental.*` hooks, but mutates persisted session state mid-turn, leaves the session stuck on a non-persisted **Variant** if OpenCode crashes before idle, and risks overwriting a user's manual model change.
- **Clearing Turn Overrides in `experimental.idle` only**: `experimental.idle` does not fire after interruption or failure, which would leak a **Turn Override** into the next user turn; subscribing to `session.status` (`status.type === "idle"`) covers normal completion, aborts, and errors.
- **Mutating `event.options` in the `context` hook**: Sets provider `native` options only and misses raw `body` / `headers` variant overlays (such as `chat_template_kwargs` on OpenAI-compatible models) without updating `event.model.variant`.

## Consequences

- Temporary overrides apply the full `ModelResolver.withVariant` overlay (`settings`, `headers`, and `body`) without touching persisted session state.
- Multiple temporary overrides in the same turn overwrite the in-memory Turn Override cleanly without corrupting the underlying Session Selection.
- Reliance on `experimental.model.resolve` and `experimental.step` is isolated to the host adapter so upstream renames require a localized change.
