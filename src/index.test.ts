import { afterEach, describe, expect, test, vi } from "vitest";
import AdaptiveThinkingPlugin from "./index.js";

type AnyHook = (event: any) => Promise<void> | void;

interface MockToolDefinition {
  name: string;
  description: string;
  input: unknown;
  execute: (input: any, context: any) => Promise<{ content?: string }>;
}

interface MockEventQueue {
  push(event: unknown): void;
  fail(error: unknown): void;
}

function createEventQueue() {
  const buffered: unknown[] = [];
  let waiting:
    | {
        resolve: (result: IteratorResult<unknown>) => void;
        reject: (error: unknown) => void;
      }
    | undefined;
  let closed = false;
  let failure: unknown;

  const queue: MockEventQueue = {
    push(event) {
      if (closed) return;
      if (waiting) {
        const current = waiting;
        waiting = undefined;
        current.resolve({ value: event, done: false });
      } else {
        buffered.push(event);
      }
    },
    fail(error) {
      closed = true;
      failure = error;
      if (waiting) {
        const current = waiting;
        waiting = undefined;
        current.reject(error);
      }
    },
  };

  const subscribe = vi.fn((options?: { types?: readonly string[]; signal?: AbortSignal }) => {
    const signal = options?.signal;
    const onAbort = () => {
      if (waiting) {
        const current = waiting;
        waiting = undefined;
        const abortError = new Error("Aborted");
        abortError.name = "AbortError";
        current.reject(abortError);
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    return {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<unknown>> {
            if (signal?.aborted) {
              const abortError = new Error("Aborted");
              abortError.name = "AbortError";
              return Promise.reject(abortError);
            }
            if (buffered.length > 0) {
              return Promise.resolve({ value: buffered.shift(), done: false });
            }
            if (failure !== undefined) {
              const err = failure;
              failure = undefined;
              return Promise.reject(err);
            }
            if (closed) {
              return Promise.resolve({ value: undefined, done: true });
            }
            return new Promise((resolve, reject) => {
              waiting = { resolve, reject };
            });
          },
          return(): Promise<IteratorResult<unknown>> {
            signal?.removeEventListener("abort", onAbort);
            closed = true;
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };
  });

  return { queue, subscribe };
}

function createMockContext(options?: {
  pluginOptions?: Record<string, unknown>;
  sessionModel?: { providerID: string; id: string; variant?: string };
}) {
  const registeredTools: MockToolDefinition[] = [];
  const hooks = new Map<string, AnyHook>();
  const disposeFns: Array<ReturnType<typeof vi.fn>> = [];
  const { queue, subscribe } = createEventQueue();

  const models = [
    {
      providerID: "openai",
      id: "gpt-5",
      variants: [{ id: "low" }, { id: "medium" }, { id: "high" }],
    },
  ];

  const ctx = {
    options: options?.pluginOptions ?? {},
    model: {
      list: vi.fn(async () => ({
        location: { id: "loc_1" },
        data: models,
      })),
    },
    session: {
      get: vi.fn(async () => ({
        id: "ses_1",
        ...(options?.sessionModel ? { model: options.sessionModel } : {}),
      })),
      switchModel: vi.fn(async () => {}),
      hook: vi.fn(async (name: string, callback: AnyHook) => {
        hooks.set(name, callback);
        const dispose = vi.fn(async () => {});
        disposeFns.push(dispose);
        return { dispose };
      }),
    },
    tool: {
      transform: vi.fn(
        async (callback: (editor: { add: (tool: MockToolDefinition) => void }) => void) => {
          callback({
            add(tool) {
              registeredTools.push(tool);
            },
          });
          const dispose = vi.fn(async () => {});
          disposeFns.push(dispose);
          return { dispose };
        },
      ),
    },
    event: {
      subscribe,
    },
  };

  return { ctx, registeredTools, hooks, disposeFns, queue, subscribe };
}

async function flushMicrotasks(ticks = 5): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

function createPrimaryResolveEvent() {
  return {
    sessionID: "ses_1",
    agent: "build",
    kind: "primary" as const,
    model: { providerID: "openai", id: "gpt-5", variant: "medium" },
  };
}

function createContextEvent(options?: {
  sessionID?: string;
  model?: { providerID: string; id: string; variant?: string };
  text?: string;
}) {
  return {
    sessionID: options?.sessionID ?? "ses_1",
    model: options?.model ?? { providerID: "openai", id: "gpt-5" },
    system: [{ type: "text", text: options?.text ?? "Base." }],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AdaptiveThinkingPlugin (OpenCode v2 adapter)", () => {
  test("logs and returns without registering hooks when configuration is invalid", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, registeredTools, hooks } = createMockContext({
      pluginOptions: { enabled: "yes" },
    });

    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    expect(cleanup).toBeUndefined();
    expect(registeredTools).toHaveLength(0);
    expect(hooks.size).toBe(0);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  test("returns without registering hooks when disabled", async () => {
    const { ctx, registeredTools, hooks } = createMockContext({
      pluginOptions: { enabled: false },
    });

    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    expect(cleanup).toBeUndefined();
    expect(registeredTools).toHaveLength(0);
    expect(hooks.size).toBe(0);
  });

  test("tracks primary models, applies Turn Override, injects Guidance, and clears on session.status idle & experimental.step first", async () => {
    const { ctx, registeredTools, hooks, queue, subscribe } = createMockContext();
    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);
    expect(typeof cleanup).toBe("function");
    expect(subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ types: ["session.status"], signal: expect.any(AbortSignal) }),
    );

    const tool = registeredTools[0]!;
    expect(tool.name).toBe("set_reasoning_effort");

    // Step 1: resolveModel tracks active model
    const resolveEvent = createPrimaryResolveEvent();
    await hooks.get("experimental.model.resolve")!(resolveEvent);
    expect(resolveEvent.model.variant).toBe("medium");

    // Tool call does NOT read lazy context.signal getter
    const signalGetter = vi.fn(() => new AbortController().signal);
    const toolContext = {
      sessionID: "ses_1",
      get signal() {
        return signalGetter();
      },
    };
    const toolResult = await tool.execute({ level: "high", persist: false }, toolContext);
    expect(toolResult).toEqual({ content: "Reasoning effort set to high" });
    expect(signalGetter).not.toHaveBeenCalled();

    // Next step in same turn: experimental.step(first: false) keeps override; model.resolve applies it
    await hooks.get("experimental.step")!({ sessionID: "ses_1", first: false, messages: [] });
    const nextResolve = createPrimaryResolveEvent();
    await hooks.get("experimental.model.resolve")!(nextResolve);
    expect(nextResolve.model.variant).toBe("high");

    // context hook injects Guidance with the overridden variant
    const contextEvent = createContextEvent({ model: nextResolve.model, text: "Base prompt." });
    await hooks.get("context")!(contextEvent);
    expect(contextEvent.system).toHaveLength(2);
    expect(contextEvent.system[1]?.text).toContain("Current reasoning effort level: high.");

    // session.status idle clears Turn Override
    queue.push({
      type: "session.status",
      data: { sessionID: "ses_1", status: { type: "idle" } },
    });
    await flushMicrotasks();

    const afterIdleResolve = createPrimaryResolveEvent();
    await hooks.get("experimental.model.resolve")!(afterIdleResolve);
    expect(afterIdleResolve.model.variant).toBe("medium");

    // experimental.step(first: true) also clears Turn Override synchronously (belt-and-suspenders)
    await tool.execute({ level: "low", persist: false }, toolContext);
    await hooks.get("experimental.step")!({ sessionID: "ses_1", first: true, messages: [] });
    const afterFirstStep = createPrimaryResolveEvent();
    await hooks.get("experimental.model.resolve")!(afterFirstStep);
    expect(afterFirstStep.model.variant).toBe("medium");

    await cleanup!();
  });

  test("falls back to ctx.session.get on cache miss and fails closed when session has no model", async () => {
    const withSessionModel = createMockContext({
      sessionModel: { providerID: "openai", id: "gpt-5", variant: "medium" },
    });
    const cleanup1 = await AdaptiveThinkingPlugin.setup(withSessionModel.ctx as never);

    const ok = await withSessionModel.registeredTools[0]!.execute(
      { level: "high", persist: true },
      { sessionID: "ses_1" },
    );
    expect(ok).toEqual({ content: "Reasoning effort set to high" });
    expect(withSessionModel.ctx.session.get).toHaveBeenCalledWith({ sessionID: "ses_1" });
    expect(withSessionModel.ctx.session.switchModel).toHaveBeenCalledWith({
      sessionID: "ses_1",
      model: { providerID: "openai", id: "gpt-5", variant: "high" },
    });
    await cleanup1!();

    const withoutSessionModel = createMockContext();
    const cleanup2 = await AdaptiveThinkingPlugin.setup(withoutSessionModel.ctx as never);
    const miss = await withoutSessionModel.registeredTools[0]!.execute(
      { level: "high", persist: true },
      { sessionID: "ses_missing" },
    );
    expect(miss).toEqual({
      content: "Failed to set reasoning effort: no active model found for this session",
    });
    expect(withoutSessionModel.ctx.session.switchModel).not.toHaveBeenCalled();
    await cleanup2!();
  });

  test("caches ctx.model.list() across steps and does not negative-cache transient failures", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, hooks } = createMockContext();
    ctx.model.list.mockRejectedValueOnce(new Error("temporary outage")).mockResolvedValue({
      location: { id: "loc_1" },
      data: [
        {
          providerID: "openai",
          id: "gpt-5",
          variants: [{ id: "low" }, { id: "high" }],
        },
      ],
    });

    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    const firstContext = createContextEvent();
    await hooks.get("context")!(firstContext);
    expect(firstContext.system).toHaveLength(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    const secondContext = createContextEvent();
    await hooks.get("context")!(secondContext);
    expect(secondContext.system).toHaveLength(2);

    const thirdContext = createContextEvent();
    await hooks.get("context")!(thirdContext);
    expect(thirdContext.system).toHaveLength(2);
    // 1 failed call + 1 successful call cached for the 3rd call
    expect(ctx.model.list).toHaveBeenCalledTimes(2);

    await cleanup!();
  });

  test("deduplicates concurrent model.list() calls and handles unexpected event stream errors cleanly", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, hooks, queue } = createMockContext();
    let resolveList: ((value: any) => void) | undefined;
    ctx.model.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );

    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    const context1 = createContextEvent({ text: "One." });
    const context2 = createContextEvent({ sessionID: "ses_2", text: "Two." });
    const p1 = hooks.get("context")!(context1);
    const p2 = hooks.get("context")!(context2);

    expect(ctx.model.list).toHaveBeenCalledTimes(1);
    resolveList!({
      location: { id: "loc_1" },
      data: [{ providerID: "openai", id: "gpt-5", variants: [{ id: "low" }, { id: "high" }] }],
    });
    await Promise.all([p1, p2]);
    expect(context1.system).toHaveLength(2);
    expect(context2.system).toHaveLength(2);

    queue.fail(new Error("bus dropped"));
    await flushMicrotasks();
    expect(errorSpy).toHaveBeenCalledTimes(1);

    await cleanup!();
  });

  test("retries pre-settlement empty model.list(), throttles unknown-model refresh to 30s, and ignores non-primary model tracking", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const { ctx, hooks, registeredTools } = createMockContext();
    ctx.model.list
      .mockResolvedValueOnce({ location: { id: "loc_1" }, data: [] })
      .mockResolvedValueOnce({
        location: { id: "loc_1" },
        data: [{ providerID: "openai", id: "gpt-5", variants: [{ id: "low" }, { id: "high" }] }],
      })
      .mockResolvedValueOnce({
        location: { id: "loc_1" },
        data: [
          { providerID: "openai", id: "gpt-5", variants: [{ id: "low" }, { id: "high" }] },
          {
            providerID: "anthropic",
            id: "claude-sonnet",
            variants: [{ id: "medium" }, { id: "high" }],
          },
        ],
      });

    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    // Pre-settlement empty list is NOT cached
    const emptyContext = createContextEvent();
    await hooks.get("context")!(emptyContext);
    expect(emptyContext.system).toHaveLength(1);

    // Next call retries immediately and populates cache
    const populatedContext = createContextEvent();
    await hooks.get("context")!(populatedContext);
    expect(populatedContext.system).toHaveLength(2);
    expect(ctx.model.list).toHaveBeenCalledTimes(2);

    // Unknown model inside 30s cooldown does NOT re-fetch
    now += 10_000;
    const cooldownContext = createContextEvent({
      model: { providerID: "anthropic", id: "claude-sonnet" },
    });
    await hooks.get("context")!(cooldownContext);
    expect(cooldownContext.system).toHaveLength(1);
    expect(ctx.model.list).toHaveBeenCalledTimes(2);

    // Unknown model after 30s cooldown refreshes catalog
    now += 25_000;
    const refreshedContext = createContextEvent({
      model: { providerID: "anthropic", id: "claude-sonnet" },
    });
    await hooks.get("context")!(refreshedContext);
    expect(refreshedContext.system).toHaveLength(2);
    expect(ctx.model.list).toHaveBeenCalledTimes(3);

    // Non-primary resolve does NOT overwrite lastSeenModels
    await hooks.get("experimental.model.resolve")!({
      sessionID: "ses_1",
      agent: "build",
      kind: "title",
      model: { providerID: "openai", id: "gpt-5" },
    });
    const res = await registeredTools[0]!.execute(
      { level: "high", persist: true },
      { sessionID: "ses_1" },
    );
    expect(res).toEqual({ content: "Reasoning effort set to high" });
    expect(ctx.session.switchModel).toHaveBeenCalledWith({
      sessionID: "ses_1",
      model: { providerID: "anthropic", id: "claude-sonnet", variant: "high" },
    });

    await cleanup!();
  });

  test("enforces the 30s unknown-model refresh cooldown after a failed post-load refresh", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, hooks } = createMockContext();
    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    await hooks.get("context")!(createContextEvent());
    expect(ctx.model.list).toHaveBeenCalledTimes(1);

    now += 30_000;
    ctx.model.list.mockRejectedValueOnce(new Error("outage"));
    const failedContext = createContextEvent({
      model: { providerID: "anthropic", id: "claude-sonnet" },
    });
    await hooks.get("context")!(failedContext);
    expect(failedContext.system).toHaveLength(1);
    expect(ctx.model.list).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    now += 10_000;
    await hooks.get("context")!(
      createContextEvent({ model: { providerID: "anthropic", id: "claude-sonnet" } }),
    );
    expect(ctx.model.list).toHaveBeenCalledTimes(2);

    now += 20_000;
    ctx.model.list.mockResolvedValueOnce({
      location: { id: "loc_1" },
      data: [
        { providerID: "openai", id: "gpt-5", variants: [{ id: "low" }, { id: "high" }] },
        { providerID: "anthropic", id: "claude-sonnet", variants: [{ id: "medium" }] },
      ],
    });
    const recoveredContext = createContextEvent({
      model: { providerID: "anthropic", id: "claude-sonnet" },
    });
    await hooks.get("context")!(recoveredContext);
    expect(recoveredContext.system).toHaveLength(2);
    expect(ctx.model.list).toHaveBeenCalledTimes(3);

    await cleanup!();
  });

  test("enforces the 30s unknown-model refresh cooldown after an empty post-load refresh", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { ctx, hooks } = createMockContext();
    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    const initialContext = createContextEvent();
    await hooks.get("context")!(initialContext);
    expect(initialContext.system).toHaveLength(2);
    expect(ctx.model.list).toHaveBeenCalledTimes(1);

    now += 30_000;
    ctx.model.list.mockResolvedValueOnce({ location: { id: "loc_1" }, data: [] });
    const emptyContext = createContextEvent({
      model: { providerID: "anthropic", id: "claude-sonnet" },
    });
    await hooks.get("context")!(emptyContext);
    expect(emptyContext.system).toHaveLength(1);
    expect(ctx.model.list).toHaveBeenCalledTimes(2);

    now += 10_000;
    await hooks.get("context")!(
      createContextEvent({ model: { providerID: "anthropic", id: "claude-sonnet" } }),
    );
    expect(ctx.model.list).toHaveBeenCalledTimes(2);

    const cachedContext = createContextEvent();
    await hooks.get("context")!(cachedContext);
    expect(cachedContext.system).toHaveLength(2);
    expect(ctx.model.list).toHaveBeenCalledTimes(2);

    now += 20_000;
    ctx.model.list.mockResolvedValueOnce({
      location: { id: "loc_1" },
      data: [
        { providerID: "openai", id: "gpt-5", variants: [{ id: "low" }, { id: "high" }] },
        { providerID: "anthropic", id: "claude-sonnet", variants: [{ id: "medium" }] },
      ],
    });
    const recoveredContext = createContextEvent({
      model: { providerID: "anthropic", id: "claude-sonnet" },
    });
    await hooks.get("context")!(recoveredContext);
    expect(recoveredContext.system).toHaveLength(2);
    expect(ctx.model.list).toHaveBeenCalledTimes(3);

    await cleanup!();
  });

  test("ignores an in-flight model.list() that resolves after teardown", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, hooks } = createMockContext();
    let resolveList: ((value: any) => void) | undefined;
    ctx.model.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );
    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    const contextEvent = createContextEvent();
    const pending = hooks.get("context")!(contextEvent);
    expect(ctx.model.list).toHaveBeenCalledTimes(1);

    await cleanup!();
    resolveList!({
      location: { id: "loc_1" },
      data: [{ providerID: "openai", id: "gpt-5", variants: [{ id: "low" }, { id: "high" }] }],
    });
    await pending;

    expect(contextEvent.system).toHaveLength(1);
    expect(errorSpy).not.toHaveBeenCalled();

    const afterTeardownContext = createContextEvent();
    await hooks.get("context")!(afterTeardownContext);
    expect(ctx.model.list).toHaveBeenCalledTimes(1);
    expect(afterTeardownContext.system).toHaveLength(1);
  });

  test("does not log an in-flight model.list() failure that rejects after teardown", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, hooks } = createMockContext();
    let rejectList: ((error: unknown) => void) | undefined;
    ctx.model.list.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectList = reject;
        }),
    );
    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    const contextEvent = createContextEvent();
    const pending = hooks.get("context")!(contextEvent);
    expect(ctx.model.list).toHaveBeenCalledTimes(1);

    await cleanup!();
    rejectList!(new Error("late failure"));
    await pending;

    expect(contextEvent.system).toHaveLength(1);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("handles session.get errors, non-idle status events, unexpected upstream AbortErrors, and resilient teardown", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, hooks, registeredTools, disposeFns, queue, subscribe } = createMockContext();
    ctx.session.get.mockRejectedValueOnce(new Error("session store unavailable"));

    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);
    const subscribeSignal = subscribe.mock.calls[0]?.[0]?.signal as AbortSignal;
    expect(subscribeSignal.aborted).toBe(false);

    // session.get throw logs and fails closed
    const miss = await registeredTools[0]!.execute(
      { level: "high", persist: false },
      { sessionID: "ses_err" },
    );
    expect(miss).toEqual({
      content: "Failed to set reasoning effort: no active model found for this session",
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);

    // busy/retry status events do NOT clear Turn Override
    await hooks.get("experimental.model.resolve")!(createPrimaryResolveEvent());
    await registeredTools[0]!.execute({ level: "low", persist: false }, { sessionID: "ses_1" });
    queue.push({ type: "session.status", data: { sessionID: "ses_1", status: { type: "busy" } } });
    queue.push({
      type: "session.status",
      data: { sessionID: "ses_1", status: { type: "retry", attempt: 1, message: "r", next: 1 } },
    });
    await flushMicrotasks();

    const resolveAfterBusy = createPrimaryResolveEvent();
    await hooks.get("experimental.model.resolve")!(resolveAfterBusy);
    expect(resolveAfterBusy.model.variant).toBe("low");

    // Unexpected upstream AbortError while plugin is active IS logged
    const upstreamAbort = new Error("upstream aborted");
    upstreamAbort.name = "AbortError";
    queue.fail(upstreamAbort);
    await flushMicrotasks();
    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenLastCalledWith(expect.any(String), upstreamAbort);

    // Teardown aborts subscription and survives both synchronous throw and async rejection in dispose()
    disposeFns[0]!.mockImplementationOnce(() => {
      throw new Error("sync dispose boom");
    });
    disposeFns[1]!.mockRejectedValueOnce(new Error("async dispose boom"));
    await cleanup!();
    expect(subscribeSignal.aborted).toBe(true);
    expect(disposeFns[2]).toHaveBeenCalledTimes(1);
    expect(disposeFns[3]).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(4);
  });

  test("disposes partial registrations when setup fails mid-way without masking the setup error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, disposeFns } = createMockContext();
    let hookCalls = 0;
    ctx.session.hook.mockImplementation(async () => {
      hookCalls += 1;
      if (hookCalls === 2) {
        throw new Error("hook registration failed");
      }
      const dispose = vi.fn(() => {
        throw new Error("sync teardown failure");
      });
      disposeFns.push(dispose);
      return { dispose };
    });

    await expect(AdaptiveThinkingPlugin.setup(ctx as never)).rejects.toThrow(
      "hook registration failed",
    );
    expect(disposeFns).toHaveLength(2);
    expect(disposeFns[0]).toHaveBeenCalledTimes(1);
    expect(disposeFns[1]).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      "[opencode-adaptive-thinking] Failed to dispose registration:",
      expect.any(Error),
    );
  });
});
