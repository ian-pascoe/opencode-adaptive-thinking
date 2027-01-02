# OpenCode `v2.6.7` & Toolchain Primary-Source Research

Research date: 2026-12-22. All claims cite primary sources directly (`anomalyco/opencode` tag `v2.6.7`, npm registry manifests/tarballs, and upstream GitHub releases/source).

> **Repo status note (post-research):** The repository has since applied the toolchain and repo recommendations in this snapshot. Current state: `.opencode/opencode.jsonc` uses `"plugins": ["../"]`; `package.json` `"typecheck"` is `"tsc --noEmit"`; `tsconfig.json` uses `"types": ["node"]` and omits `esModuleInterop`; all three workflows use `pnpm/action-setup@v6`; `release.yml` uses `changesets/action@v2` with kebab-case inputs; and `pnpm-workspace.yaml`'s `minimumReleaseAgeExclude` lists `oxfmt`/`oxlint` bindings instead of `@typescript/native-preview*`. Claims below about the repo's then-current files are preserved as the 2026-12-22 snapshot.

---

## Executive Summary — Key Surprises & Contradictions

1. **`session.status` uses `data`, not `properties`.** In OpenCode `v2.6.7`, event envelopes wrap the payload in `event.data` (`{ id, created, metadata?, type: "session.status", location?, data: { sessionID, status } }`).
2. **`.opencode/opencode.jsonc` local dev syntax: neither `"."` nor `"file://."` works.** Only `"file://..."` (with valid host/absolute path), `"./..."`, `"../..."`, or an absolute path are treated as local paths. `"."` stays a literal non-absolute spec (treated as an npm package), `"file://."` throws `ERR_INVALID_FILE_URL_HOST`, and the current repo's v1 `"plugin": ["opencode-adaptive-thinking@file://."]` uses the old singular key and an invalid spec. Use `"plugins": ["../"]` inside `.opencode/opencode.jsonc` (resolved relative to `.opencode/`).
3. **`ctx.session.get` does not guarantee an active `model`; `ctx.session.context` returns messages, not a model.** Before the first `switchModel`, `Session.Info.model` is optional (`undefined` if the model comes from the agent default, last step history, or fallback). `ctx.session.context` returns `Array<SessionMessageInfo>`.
4. **`ctx.model` has no `.get()` method on `ModelDomain`.** Only `list()`, `default()`, `reload()`, and `transform()` exist on `ctx.model` (`editor.get(providerID, modelID)` only exists inside `ctx.model.transform`). Also, `ctx.model.list()` returns `{ location, data: Array<ModelInfo> }`, unlike `ctx.session.get()` which unwraps `.data`.
5. **`ctx.event.subscribe` returns a synchronous `AsyncIterable`**, not a `Promise<AsyncIterable>`, and `ctx` exposes **no `AbortSignal`**. However, returning a sync/async cleanup function from `setup(ctx)` is supported, and the adapter also auto-closes open event iterators on unload.
6. **`Tool.Result` has no `isError` property** (`{ output?, content?, metadata? }`). Tool failures throw or reject, which the adapter wraps in `Tool.Error`.
7. **`experimental.model.resolve` is same-provider only.** Changing `event.model.providerID` throws `ModelUnavailableError`.
8. **`typescript@7.1.2` ships `bin.tsc`, not `tsgo`.** Replace `"typecheck": "tsgo --noEmit"` with `"tsc --noEmit"`. `esModuleInterop` is marked `"deprecated": true` in `tsconfig.schema.json` (defaults to `true`; setting `false` errors). `"types": ["@types/node"]` works only via secondary lookup; canonical TS 7 form is `"types": ["node"]`.
9. **`pnpm/action-setup@v4` must be bumped to `v6` (`v6.1.1`).** `v4` runs on `node20` and predates pnpm v11/v12 support; `v5.0.0` switched to `node24`, `v6.0.0` added pnpm 11, and `v6.1.0` added pnpm 12 support.
10. **`changesets/action@v1` is incompatible with `@changesets/cli@3.2.0` — migrate to `v2` (`v2.2.0`).** All inputs were renamed to kebab-case (`title` -> `pr-title`, `commit` -> `commit-message`, `version` -> `version-script`, `publish` -> `publish-script`), `GITHUB_TOKEN` env var was replaced by `github-token` input, and `changeset version` exits `1` when there are no unreleased changesets (unless `--allow-no-changes`).
11. **`vitest@5.1.2` clears mocks by default (`clearMocks: true`)**, fails unawaited async assertions, and throws if hoistable methods are called outside top-level scope.

---

## Part 1 — OpenCode `v2.6.7` API Contracts

Base URL prefix for all `v2.6.7` citations: `https://github.com/anomalyco/opencode/blob/v2.6.7/`.

### 1. Session & Model APIs

#### `ctx.session.get(input, options?)`

- **Source:**
  - [packages/client/src/promise/generated/client.ts](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/client/src/promise/generated/client.ts) (`GET /api/session/${sessionID}`, `.then((value) => value.data)`)
  - [packages/client/src/promise/generated/types.ts](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/client/src/promise/generated/types.ts)
  - [packages/plugin/src/promise/adapter.ts:199-205](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/adapter.ts#L199-L205) (`compileEndpoint` unwraps `{ data: T }` when `data` is the sole property)
  - [packages/schema/src/session.ts:31-62](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/session.ts#L31-L62)
- **Signature:**
  ```ts
  type SessionGetInput = { readonly sessionID: string };
  type SessionGetOutput = Session.Info; // unwrapped from { data: SessionInfo }
  get: (input: SessionGetInput, options?: { readonly signal?: AbortSignal }) =>
    Promise<SessionGetOutput>;
  ```
- **Relevant `Session.Info` fields:**
  ```ts
  interface Info {
    id: Session.ID;
    parentID?: Session.ID;
    fork?: { sessionID: Session.ID; boundary: ForkBoundary };
    projectID: Project.ID;
    agent?: Agent.ID;
    model?: Model.Ref; // OPTIONAL — absent until explicitly set on the session
    cost: Money.USD;
    tokens: TokenUsage.Info;
    outcome?: "succeeded" | "failed" | "interrupted";
    time: { created; updated; busy?; idle?; viewed?; archived? };
    title?: string;
    location: Location.Ref;
    subpath?: RelativePath;
    metadata?: Session.Metadata;
    permissions?: Permission.Ruleset;
    revert?: Revert;
  }
  ```
- **Is `model` populated before the first `switchModel`?** **No, not necessarily.** In [packages/core/src/session/runner/model.ts:95-120](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/runner/model.ts#L95-L120), `SessionRunnerModel.select` resolves in priority order:
  1. `session.model` (if explicitly set on the session via create/switchModel)
  2. `agents.select(session.agent).info?.model`
  3. `store.lastModel(session.id)`
  4. `resolver.fallback()`
     When a session relies on the agent default, previous step history, or fallback, `session.model` is `undefined` until `switchModel` (or `session.create({ model })`) sets it.

#### `ctx.session.context(input, options?)`

- **Source:**
  - [packages/client/src/promise/generated/client.ts](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/client/src/promise/generated/client.ts) (`GET /api/session/${sessionID}/context`)
  - [packages/client/src/promise/generated/types.ts](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/client/src/promise/generated/types.ts)
- **Signature:**
  ```ts
  type SessionContextInput = { readonly sessionID: string };
  type SessionContextOutput = Array<SessionMessageInfo>; // unwrapped from { data: ... }
  ```
- **Does it return `Model.Ref`?** **No.** It returns the session's active message array (`Array<SessionMessageInfo>`), not the active model ref.

#### `ctx.session.switchModel(input, options?)`

- **Source:**
  - [packages/client/src/promise/generated/client.ts](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/client/src/promise/generated/client.ts) (`POST /api/session/${sessionID}/model`, `successStatus: 204`, `empty: true`)
  - [packages/client/src/promise/generated/types.ts](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/client/src/promise/generated/types.ts)
  - [packages/core/src/session.ts:211](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session.ts#L211)
- **Signature:**
  ```ts
  type SessionSwitchModelInput = {
    readonly sessionID: string;
    readonly model: {
      readonly id: string;
      readonly providerID: string;
      readonly variant?: string;
    };
  };
  type SessionSwitchModelOutput = void;
  switchModel: (input: SessionSwitchModelInput, options?: { readonly signal?: AbortSignal }) =>
    Promise<void>;
  ```

#### `ctx.model` Methods & `Model.Info` Shape

- **Source:**
  - [packages/plugin/src/promise/model.ts:1-28](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/model.ts#L1-L28)
  - [packages/plugin/src/promise/adapter.ts:460-465](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/adapter.ts#L460-L465)
  - [packages/client/src/promise/generated/types.ts](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/client/src/promise/generated/types.ts)
  - [packages/schema/src/model.ts:138-206](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/model.ts#L138-L206)
- **Exact `ModelDomain` methods:**
  - `list(input?: ModelListInput, options?) => Promise<{ location: LocationPublicRef; data: Array<Model.Info> }>` (**not** unwrapped — returns `{ location, data }`)
  - `default(input?: ModelDefaultInput, options?) => Promise<{ location: LocationPublicRef; data: Model.Info | null }>` (**not** unwrapped)
  - `reload: () => Promise<void>`
  - `transform: (callback: (editor: ModelEditor) => void) => Promise<{ dispose: () => Promise<void> }>`
  - **No `ctx.model.get(...)` method exists on `ModelDomain`.** `editor.get(providerID, modelID)` only exists on `ModelEditor` inside `ctx.model.transform(...)`.
- **`Model.Info` and `Model.Variant` shapes:**
  ```ts
  interface Ref {
    id: Model.ID;
    providerID: Provider.ID;
    variant?: Model.VariantID;
  }

  interface Variant {
    id: Model.VariantID;
    settings?: Model.VariantSettings; // Settings minus `cache`
    headers?: Record<string, string>;
    body?: Record<string, any>;
  }

  interface Info {
    id: Model.ID;
    modelID: Model.ID;
    providerID: Provider.ID;
    canonical?: Provider.ID;
    type?: Model.Type;
    family?: Model.Family;
    name: string;
    compatibility?: Compatibility;
    package?: Provider.Package;
    realtime?: Realtime;
    settings?: Model.Settings;
    headers?: Record<string, string>;
    body?: Record<string, any>;
    capabilities: Capabilities;
    variants: ReadonlyArray<Variant>;
    experimental?: {
      speed?: Speed;
      promotion?: Promotion;
      defaultVariant?: Model.VariantID;
    };
    time: { released: number };
    cost: ReadonlyArray<Cost>;
    status: "alpha" | "beta" | "deprecated" | "active";
    enabled: boolean;
    limit: { context: number; input?: number; output: number };
  }
  ```

---

### 2. Hook Execution Ordering & Event Shapes

- **Source:**
  - [packages/core/src/session/runner/llm.ts:199-368](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/runner/llm.ts#L199-L368)
  - [packages/core/src/session/context.ts:199-321](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/context.ts#L199-L321)
  - [packages/core/src/session/runner/model.ts:95-145](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/runner/model.ts#L95-L145)
  - [packages/core/src/session/model-request.ts:472-540](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/model-request.ts#L472-L540)
  - [packages/plugin/src/promise/session.ts:28-235](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/session.ts#L28-L235)
  - [packages/ai/src/schema/messages.ts:49-56](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/ai/src/schema/messages.ts#L49-L56)

#### Exact Execution Order

**Step 1 of a new primary turn** (`at._tag === "Fresh"` or `at._tag === "BetweenTurns" && !steered`):

1. `prepareContext(sessionID)` -> `context.select(sessionID)` calls `models.select(...)` (does **not** trigger `experimental.model.resolve`).
2. `recordStep(sessionID, first)` triggers **`experimental.step`** with `first = !hooked && (at._tag === "Fresh" || (at._tag === "BetweenTurns" && !steered))` (`true` on Step 1).
3. `inbox.promote(...)` delivers pending input.
4. `loadContext(selected)` -> `context.load(selected)` -> `resolveModel(...)` -> `models.resolve(...)` triggers **`experimental.model.resolve`**.
5. Inside `runStep(...)`, if auto-compaction completes, `compactedSinceStep = true` triggers a second `recordStep(sessionID, false)` followed by a reload (triggering `experimental.model.resolve` again with the prior `first: false`).
6. `context.request.primary(...)` -> `prepare("primary", ...)` triggers **`context`**.

**Subsequent tool-result step in the same turn:**

- After `runStep` returns `continuing === true`, [runner/llm.ts:252](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/runner/llm.ts#L252) sets `at = { _tag: "Continue", step }`.
- Therefore `at._tag === "Fresh"` and `at._tag === "BetweenTurns"` are both `false`, so **`experimental.step` is never called with `first: true` after a tool call in the same turn** (nor when a steer arrives between turns, because `steered` is `true`).
- Order remains: **`experimental.step` (`first: false`) -> `experimental.model.resolve` -> `context`**.
- **Edge case (retries):** On a retry inside `runStep`, `recordStep` is skipped; only `loadContext` -> `experimental.model.resolve` -> `context` re-runs.

#### `event.model` Propagation & Same-Provider Constraint

- In [runner/model.ts:124-143](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/runner/model.ts#L124-L143):
  - `select()` pulls `variant` from `session.model.variant` if set, otherwise from `agents.select(session.agent).info?.model.variant`, otherwise from `store.lastModel(session.id)?.variant`, otherwise `undefined`. **Agent-configured default variants are already reflected in `ref` before `experimental.model.resolve` and before `context`.**
  - `experimental.model.resolve` mutates `event.model` in place (`{ sessionID, agent, kind, model: Model.Ref }`).
  - If `model.providerID !== ref.providerID`, OpenCode returns `ModelUnavailableError` (**same provider only**).
  - If `id` or `variant` changed, `resolver.resolve(model)` resolves it and stores the resulting `ref` on `SessionRunnerModel.Resolved` ([model-resolver.ts:624](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/model-resolver.ts#L624)).
  - `SessionModelRequest.prepare` passes `model: model.ref` to the **`context`** hook ([model-request.ts:496-500](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/model-request.ts#L496-L500)), so **`context` receives the exact `Model.Ref` (including `variant`) mutated by `experimental.model.resolve`**.

#### `SystemPart` Shape & In-Place Mutation

- Exact schema ([packages/ai/src/schema/messages.ts:49-56](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/ai/src/schema/messages.ts#L49-L56)):
  ```ts
  type SystemPart = {
    readonly type: "text";
    readonly text: string;
    readonly cache?: CacheHint;
    readonly metadata?: Readonly<Record<string, unknown>>;
  };
  ```
- In `SessionContext` (`packages/plugin/src/promise/session.ts:36`), `system` is `Array<SystemPart>`.
- [packages/core/src/plugin/hooks.ts:95-108](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/plugin/hooks.ts#L95-L108) runs every callback sequentially on the same `event` object and returns it; [model-request.ts:518-521](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/model-request.ts#L518-L521) reads `shaped.system` directly. **Mutating `event.system` in place (e.g. `push`, `splice`, editing a part's `text`) takes effect directly.**

---

### 3. Event Subscription & Teardown

- **Source:**
  - [packages/plugin/src/promise/event.ts:1-11](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/event.ts#L1-L11)
  - [packages/client/src/shared-events.ts:10-15](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/client/src/shared-events.ts#L10-L15)
  - [packages/schema/src/event.ts:127-146](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/event.ts#L127-L146)
  - [packages/schema/src/session-status-event.ts:1-53](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/session-status-event.ts#L1-L53)
  - [packages/plugin/src/promise/plugin.ts:28-79](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/plugin.ts#L28-L79)
  - [packages/plugin/src/promise/adapter.ts:50-80,360-373,770-774](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/adapter.ts#L770-L774)

#### `ctx.event.subscribe(options?)`

```ts
type SubscribeOptions<Type extends string = string> = {
  readonly types?: ReadonlyArray<Type>;
  readonly signal?: AbortSignal;
  readonly onActivity?: () => void;
};

interface EventDomain {
  readonly subscribe: <Type extends EventType = EventType>(
    options?: SubscribeOptions<Type>,
  ) => AsyncIterable<SelectedEvent<OpenCodeEvent, Type>>; // SYNCHRONOUS AsyncIterable (not a Promise!)
}
```

- `EventType` excludes `"server.connected"` and `` `experimental.space.${string}` ``.
- Returns an `AsyncIterable` directly (consume with `for await (const event of ctx.event.subscribe({ types: ["session.status"], signal }))`).

#### `session.status` Event Payload Shape

Uses **`data`** (not v1's `properties`):

```ts
{
  id: Event.ID,              // "evt_..."
  created: number,           // epoch ms
  metadata?: Record<string, unknown>,
  type: "session.status",
  location?: Location.Ref,   // Location.PublicRef on wire
  data: {
    sessionID: Session.ID,
    status:
      | { type: "idle" }
      | { type: "busy" }
      | {
          type: "retry"
          attempt: number
          message: string
          next: number
          action?: {
            reason: string
            provider: string
            title: string
            message: string
            label: string
            link?: string
          }
        }
  }
}
```

#### `Plugin.define` Cleanup Contract & `AbortSignal`

```ts
export type Cleanup = () => Promise<void> | void;

export interface Plugin {
  readonly id: string;
  readonly setup: (context: Context) => Promise<Cleanup | void> | Cleanup | void;
}
```

- [packages/plugin/src/promise/adapter.ts:770-774](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/adapter.ts#L770-L774) uses `Effect.acquireRelease` and invokes the return value only if `typeof cleanup === "function"` (sync or async).
- **`ctx` does NOT expose an `AbortSignal`.** Create an `AbortController` inside `setup(ctx)` and call `controller.abort()` in the returned cleanup function (additionally, `makeStreams()` in [adapter.ts:50-55](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/adapter.ts#L50-L55) tracks open iterators and closes them automatically on plugin unload).

---

### 4. Tool Registration & Standard Schema

- **Source:**
  - [packages/plugin/src/promise/tool.ts:1-89](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/tool.ts#L1-L89)
  - [packages/schema/src/tool.ts:100-175](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/tool.ts#L100-L175)
  - [packages/core/src/tool/runtime.ts:160-296](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/tool/runtime.ts#L160-L296)
  - [packages/plugin/src/promise/adapter.ts:547-595,786-822](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/adapter.ts#L547-L595)

#### `ctx.tool.transform((editor) => editor.add({ ... }))`

```ts
type ToolInfo<Input, Output = undefined, CMInput = Input, CMOutput = Output> = {
  readonly name: string;
  readonly description: string;
  readonly input: Input; // Effect Schema | StandardSchemaV1 (e.g. Zod v4) | JsonSchema
  readonly output?: Output;
  readonly freeform?: Tool.Freeform;
  readonly options?: Tool.Options<CMInput, CMOutput>;
  readonly execute: (
    input: InputValue<Input> | InputValue<CMInput>,
    context: ToolContext,
  ) => Promise<Tool.Result<Output | CMOutput>>;
};

interface ToolContext {
  readonly sessionID: Session.ID;
  readonly agent: Agent.ID;
  readonly messageID: SessionMessage.ID;
  readonly id: Tool.CallID;
  readonly codemode?: boolean;
  readonly automation?: { readonly id: Automation.ID };
  readonly tool: Tool.Calls;
  readonly signal: AbortSignal; // lazy getter; reading it opts into cooperative stop
  readonly progress: (update: Tool.Metadata) => Promise<void>;
}
```

- `ctx.tool.transform(...)` returns `Promise<{ dispose: () => Promise<void> }>`.

#### Standard Schema (Zod v4) Conversion & Validation

- **JSON Schema conversion** ([tool/runtime.ts:281-285](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/tool/runtime.ts#L281-L285)):
  1. If `"jsonSchema" in schema["~standard"]` (`StandardJSONSchemaV1`), calls `schema["~standard"].jsonSchema[io]({ target: "draft-2020-12" })`.
  2. Otherwise, if `schema instanceof $ZodType` (imported from `zod/v4/core`), calls `toJSONSchema(schema, { target: "draft-2020-12", io })`.
- **Argument validation** ([tool/runtime.ts:160-166,232-246](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/tool/runtime.ts#L160-L166)): calls `schema["~standard"].validate(value)` (supports sync and Promise results). When `!result.issues`, `result.value` (the parsed output) is passed to `execute`.
- **Verified directly with `zod@4.4.3` tarball:**
  For `z.object({ merge: z.boolean().optional().default(false), reason: z.string() })`:
  - Both `toJSONSchema(schema, { target: "draft-2020-12", io: "input" })` and `schema["~standard"].jsonSchema.input({ target: "draft-2020-12" })` produce:
    ```json
    {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "properties": {
        "merge": { "default": false, "type": "boolean" },
        "reason": { "type": "string" }
      },
      "required": ["reason"]
    }
    ```
  - `schema["~standard"].validate({ reason: "hi" })` returns `{ value: { merge: false, reason: "hi" } }`.
  - **`.optional().default(false)` works cleanly end-to-end and passes parsed defaults to `execute`.**

#### `Tool.Result` Type

```ts
interface Result<Output = ...> {
  readonly output?: OutputValue<Output> // MUST NOT be set unless tool declares `output` schema (dies otherwise!)
  readonly content?: string | ReadonlyArray<{ type: "text"; text: string } | { type: "file"; uri: string; mime: string; name?: string }>
  readonly metadata?: Readonly<Record<string, any>>
}
```

- **No `isError` field exists.** Errors are signaled by throwing/rejecting (caught by `executePromiseTool` and wrapped in `Tool.Error`).

---

### 5. Plugin Loading, Exports, Dependencies & `.opencode/opencode.jsonc`

- **Source:**
  - [packages/core/src/plugin/module.ts:103-116,260-277](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/plugin/module.ts#L103-L116)
  - [packages/util/src/npm.ts:264-305](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/util/src/npm.ts#L264-L305)
  - [packages/core/src/config/plugin/source.ts:120-165](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/config/plugin/source.ts#L120-L165)
  - [packages/plugin/src/source.ts:59-65](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/source.ts#L59-L65)
  - [packages/schema/src/config/plugin.ts:1-14](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/config/plugin.ts#L1-L14)
  - [services/site/src/docs/content/build/plugins/index.mdx](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/build/plugins/index.mdx)

#### Module Export Validation

- `Module` schema in [packages/core/src/plugin/module.ts:103-116](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/plugin/module.ts#L103-L116) validates **only `loaded.module.default`**:
  ```ts
  const Module = Schema.Struct({
    default: Schema.Union([
      Schema.Struct({ id: Schema.String, effect: /* fn */ }),
      Schema.Struct({ id: Schema.String, setup: /* fn */ }),
    ]),
  })
  ```
- **Additional named exports are ignored** and do **not** cause double-registration.

#### Published npm Plugin Installation & `peerDependencies`

- OpenCode v2 does **not** shell out to `npm`/`bun`; it installs packages programmatically with **`@npmcli/arborist`** ([packages/util/src/npm.ts:264-305](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/util/src/npm.ts#L264-L305)):
  - Isolated cache staging dir under `<global.cache>/npm/<key>/.staging-<ts>-<uuid>` -> promoted to `<global.cache>/npm/<key>/<gen>`.
  - Options: `audit: false`, `binLinks: true`, `progress: false`, `savePrefix: ""`, **`ignoreScripts: true`**, `save: true`, `saveType: "prod"`.
  - Production `dependencies` (such as `zod`) are installed normally.
  - Because each plugin installs into an isolated directory, non-optional `peerDependencies` (such as `"@opencode/plugin": "^2.6.0"`) are resolved/installed by Arborist automatically (per npm v7+ Arborist default peer resolution) unless `legacyPeerDeps` is set in user npm config.
  - Note: OpenCode's own plugin docs ([build/plugins/index.mdx:38-41](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/build/plugins/index.mdx#L38-L41)) list `"@opencode/plugin": "latest"` under `dependencies` rather than `peerDependencies`. Also verify `@opencode/plugin@2.6.7`'s own `peerDependencies` (`solid-js`, `@opentui/core`, `@opentui/solid`, `@opencode/theme`) are for TUI/GUI subpaths only.

#### `.opencode/opencode.jsonc` Schema & Syntax

- Schema URL: `"https://opencode.ai/config.json"`
- Config key: **`"plugins"`** (plural; `packages/schema/src/config/plugin.ts`).
- Entry forms:
  1. Published npm package without options: `"opencode-adaptive-thinking"` or `"opencode-adaptive-thinking@1.2.0"`
  2. Published npm package with options: `{ "package": "opencode-adaptive-thinking", "options": { ... } }`
  3. Local directory dev plugin:
     - From [packages/core/src/config/plugin/source.ts:142-146](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/config/plugin/source.ts#L142-L146):
       ```ts
       const target = operation.target.startsWith("file://")
         ? fileURLToPath(operation.target)
         : operation.target.startsWith("./") || operation.target.startsWith("../")
           ? path.resolve(directory, operation.target)
           : operation.target;
       ```
     - **`"."` is INVALID:** does not start with `"./"` or `"../"`, so it remains `"."` (treated as a non-absolute npm spec).
     - **`"file://."` is INVALID:** `fileURLToPath("file://.")` throws `ERR_INVALID_FILE_URL_HOST: File URL host must be "localhost" or empty`.
     - **Note on relative base directory:** `directory` is `path.dirname(entry.path)` — for `.opencode/opencode.jsonc`, that is `<repo>/.opencode/`, **not** the repo root! So referencing the repo root from `.opencode/opencode.jsonc` requires **`"../"`** (whereas from a root `opencode.jsonc`, it would be `"./"`).
     - Current repo file [`.opencode/opencode.jsonc`](../../.opencode/opencode.jsonc) uses the v1 `"plugin"` key and `"opencode-adaptive-thinking@file://."`, both invalid in v2.6.7.

---

## Part 2 — Toolchain Major-Version Breaking Changes

### 6. `typescript@7.1.2`

- **Sources:**
  - npm registry manifest: `https://registry.npmjs.org/typescript/7.1.2`
  - Tarball `package/bin/tsc` and `package/schemas/tsconfig.schema.json`
  - [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
  - [microsoft/TypeScript `v7.1.2` `tsc/internal/module/resolver.go`](https://github.com/microsoft/TypeScript/blob/v7.1.2/tsc/internal/module/resolver.go#L660-L717)
- **CLI binary name:** `"bin": { "tsc": "bin/tsc" }` (**not `tsgo`**). `package.json` `"typecheck": "tsgo --noEmit"` must change to `"tsc --noEmit"`. Native binaries ship via `@typescript/typescript-<os>-<arch>@7.1.2` optionalDependencies (no separate `@typescript/native-preview` package or `minimumReleaseAgeExclude` entries needed once resolved normally).
- **`tsconfig.json` flags** (compared to current [`tsconfig.json`](../../tsconfig.json)):
  - `esModuleInterop: true`: marked `"deprecated": true` (`"This compiler option is deprecated."`) with `"default": true` in `tsconfig.schema.json`. Per the TS 7.0 announcement, `esModuleInterop` and `allowSyntheticDefaultImports` **cannot be set to `false`**. Omit `esModuleInterop: true` to stay clean.
  - `types: ["@types/node"]` vs `["node"]`: The official TS 7.0 announcement documents `"types": ["node"]` (explicit package names under `@types/`). In `resolver.go:686-717`, primary lookup in `node_modules/@types/` mangles `"@types/node"` to `types__node` (misses), and only succeeds if **secondary lookup** (`loadModuleFromNearestNodeModulesDirectory(false)`) runs (skipped when custom `typeRoots` are set). Switch to `"types": ["node"]`.
  - `jsx: "preserve"`: valid enum value in `tsconfig.schema.json` with no deprecation marker.
  - Other flags present (`moduleResolution: "bundler"`, `module: "esnext"`, `target: "esnext"`, `rootDir: "./src"`, `strict: true`, `exactOptionalPropertyTypes: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`, `isolatedModules: true`, `noUncheckedSideEffectImports: true`, `moduleDetection: "force"`, `skipLibCheck: true`): all supported. Note `target` default is now `"es2026"`.

### 7. `pnpm@12.30.1`

- **Sources:**
  - npm registry manifest: `https://registry.npmjs.org/pnpm/12.30.1`
  - [pnpm `docs/settings/build.md`](https://github.com/pnpm/pnpm.io/blob/main/docs/settings/build.md) (`### allowBuilds`)
  - [pnpm `docs/settings.md`](https://github.com/pnpm/pnpm.io/blob/main/docs/settings.md) (`### minimumReleaseAgeExclude`)
  - [pnpm `v12.0.0` release notes](https://github.com/pnpm/pnpm/releases/tag/v12.0.0)
  - [pnpm/action-setup releases (`v5.0.0`, `v6.0.0`, `v6.1.0`, `v6.1.1`)](https://github.com/pnpm/action-setup/releases)
- **`allowBuilds`:** Still valid in pnpm 12 (`allowBuilds` maps package matchers to `true`/`false`). Current [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml) also has `minimumReleaseAgeExclude`, which remains valid in pnpm 12 (the `@typescript/native-preview*` exclusions can be removed once migrating off `@typescript/native-preview`).
- **Breaking pnpm 12 note:** Unknown keys in `pnpm-workspace.yaml` now fail with `ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS` when the running pnpm satisfies the project's pinned version.
- **`pnpm/action-setup` & Node 24:**
  - `pnpm/action-setup@v4` runs on **`node20`** and predates pnpm v11/v12 support.
  - `v5.0.0`: updated action runtime to **`node24`**.
  - `v6.0.0`: added pnpm v11 support.
  - `v6.1.0`: **`feat: support pnpm v12`** (`#288`).
  - Latest release: **`v6.1.1`** (2026-11-03). All three workflows (`.github/workflows/{ci,changeset-check,release}.yml`) should upgrade `pnpm/action-setup@v4` -> `pnpm/action-setup@v6`.

### 8. `@changesets/cli@3.2.0` + `@changesets/changelog-github@2.0.1`

- **Sources:**
  - npm manifests: `@changesets/cli/3.2.0`, `@changesets/changelog-github/2.0.1`, `@changesets/config/4.1.0`
  - Tarball files: `@changesets/cli@3.2.0` `dist/status.mjs`, `dist/index.mjs`, `dist/git-tag.mjs`; `@changesets/changelog-github@2.0.1` `README.md`
  - [`packages/cli/CHANGELOG.md`](https://github.com/changesets/changesets/blob/main/packages/cli/CHANGELOG.md)
  - [`changesets/action` `v2.0.0` & `v2.2.0` releases](https://github.com/changesets/action/releases) and [`v2.2.0/action.yml`](https://github.com/changesets/action/blob/v2.2.0/action.yml)
- **Node/pnpm engines:** `node: "^22.11 || ^24 || >=26"`, `pnpm: ">=10.0.0"`.
- **`changeset status --output=changeset-status.json`:** Still writes JSON `releasePlan` directly to the file with `{ changesets, releases: [{ name, type, oldVersion, newVersion, changesets }] }`, so `status.releases[0].newVersion` remains valid. Also supports `CHANGESETS_OUTPUT` env var.
- **`changeset status --since=...` exit code:** Unchanged — throws `ExitError(1)` when `changedPackages.length > 0 && releasePlan.changesets.length === 0`, unless `--allow-no-changes` is passed (added in v3.x). Note `--sinceMaster` was removed in v3.0.0 (repo already uses `--since=origin/${{ github.base_ref }}`, which is fine).
- **Other v3 breaking CLI changes:**
  - `changeset tag` was renamed to **`changeset git-tag`** (`tag` still exists as a deprecated alias with a warning).
  - **`changeset version` now exits with code `1` when there are no unreleased changesets** (use `--allow-no-changes` if expecting exit 0).
  - `.changeset/config.json`: `prettier` option removed in favor of `format` (`"auto" | "prettier" | "oxfmt" | "deno" | "dprint" | false`).
- **`changesets/action` compatibility:**
  - `changesets/action@v1` is **for Changesets CLI v2**.
  - **`changesets/action@v2` (latest: `v2.2.0`, runs on `node24`)** validates that projects use Changesets CLI v3 and directs v2 users back to `@v1`.
  - **Required input renames in [`.github/workflows/release.yml`](../../.github/workflows/release.yml):**
    - `title` -> `pr-title`
    - `commit` -> `commit-message`
    - `version` -> `version-script`
    - `publish` -> `publish-script`
    - `env: GITHUB_TOKEN` -> `with: github-token: ${{ secrets.GITHUB_TOKEN }}` (defaults to `${{ github.token }}`)
    - Note: `changesets/action@v2` uses the **`CHANGESETS_OUTPUT`** env var instead of stdout parsing; `pnpm run release` (`pnpm run build && changeset publish`) inherits it automatically when invoking `changeset publish`.
    - Release commits/tags now push via the GitHub API by default (replace old `commit-mode` with `push-with-git-cli: true` if CLI push is needed).
    - `create-github-releases: false` no longer disables git tag creation; set `push-git-tags: false` explicitly if desired.
- **`@changesets/changelog-github@2.0.1` config syntax:** Unchanged:
  ```json
  "changelog": ["@changesets/changelog-github", { "repo": "ian-pascoe/opencode-adaptive-thinking" }]
  ```
  (Also adds optional `disableThanks` and experimental `template` options.)
- **Latest `@changesets/config` version for `$schema`:** **`4.1.0`** (`"https://unpkg.com/@changesets/config@4.1.0/schema.json"`).

### 9. `vitest@5.1.2`, `oxfmt@0.84.0`, `oxlint@1.99.0`

#### `vitest@5.1.2`

- **Sources:**
  - npm manifest: `https://registry.npmjs.org/vitest/5.1.2`
  - [Vitest `v5.0.0` release notes](https://github.com/vitest-dev/vitest/releases/tag/v5.0.0)
  - [Vitest `v5.1.0` & `v5.1.2` release notes](https://github.com/vitest-dev/vitest/releases/tag/v5.1.2)
- **Node 24 compatibility:** `engines.node: "^22.12.0 || ^24.0.0 || >=26.0.0"`, `peerDependencies.vite: "^6.4.0 || ^7.0.0 || ^8.0.0"`, `peerDependencies["@types/node"]: "^22.0.0 || >=24.0.0"`. Node 24 is fully supported.
- **Breaking changes affecting zero-config `vitest run` and `vi.fn()` / `mockResolvedValueOnce`:**
  - **`clearMocks` now defaults to `true`** (`#10613`): mocks are cleared before each test automatically. Note this clears call history (`mock.calls`, etc.), not queued implementations unless tests assumed cross-test call accumulation.
  - **Unawaited async assertions now fail the test** (`#10868`).
  - **Hoistable methods (`vi.mock`, etc.) throw if called outside top-level scope** (`#10460`).
  - **No config lookup in ancestor directories** (`#10428`).
  - **`loupe.inspect` replaced with `pretty-format`** (`#9609`) — snapshot/error string formatting may differ slightly.
  - `toThrow("")` behavior changed (reverted `#6710` in `#9643`).

#### `oxfmt@0.84.0` & `oxlint@1.99.0`

- **Sources:**
  - npm tarballs: `oxfmt-0.84.0.tgz` and `oxlint-1.99.0.tgz` (`package/configuration_schema.json`)
  - [`oxc-project/oxc` `oxfmt_v0.84.0` `apps/oxfmt/src/cli/command.rs:190-196`](https://github.com/oxc-project/oxc/blob/oxfmt_v0.84.0/apps/oxfmt/src/cli/command.rs#L190-L196)
  - [`oxc-project/oxc` `oxlint_v1.99.0` `apps/oxlint/src/command/mod.rs:26-29,67-71`](https://github.com/oxc-project/oxc/blob/oxlint_v1.99.0/apps/oxlint/src/command/mod.rs#L26-L29)
- **Schema paths:** Both tarballs still ship `package/configuration_schema.json` at the exact paths referenced in [`.oxfmtrc.json`](../../.oxfmtrc.json) (`./node_modules/oxfmt/configuration_schema.json`) and [`.oxlintrc.json`](../../.oxlintrc.json) (`./node_modules/oxlint/configuration_schema.json`).
- **`ignorePatterns`:** Still supported in both schemas with gitignore-style matching rooted at the config file directory (patterns containing `..` are rejected). Existing `[".brv/**", ".changeset/**"]` is valid in both.
- **Current `.oxlintrc.json` fields (`plugins: ["typescript", "unicorn", "oxc"]`, `categories: { correctness: "error" }`, `rules: {}`, `env: { builtin: true }`):** All valid in `oxlint@1.99.0` schema.
- **`--no-error-on-unmatched-pattern` CLI flag:** Confirmed present in **both** `oxfmt_v0.84.0` (`RuntimeOptions.no_error_on_unmatched_pattern`) and `oxlint_v1.99.0` (`MiscOptions.no_error_on_unmatched_pattern`), so [`.lintstagedrc.json`](../../.lintstagedrc.json) remains compatible without changes.
