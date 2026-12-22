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
  finish(): void;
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
    finish() {
      closed = true;
      if (waiting) {
        const current = waiting;
        waiting = undefined;
        current.resolve({ value: undefined, done: true });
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
  models?: Array<{
    providerID: string;
    id: string;
    variants: Array<{ id: string }>;
  }>;
  sessionModel?: { providerID: string; id: string; variant?: string };
}) {
  const registeredTools: MockToolDefinition[] = [];
  const hooks = new Map<string, AnyHook>();
  const disposeFns: Array<ReturnType<typeof vi.fn>> = [];
  const { queue, subscribe } = createEventQueue();

  const models = options?.models ?? [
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AdaptiveThinkingPlugin (OpenCode v2 adapter)", () => {
  test("exports default Plugin definition with id opencode-adaptive-thinking", () => {
    expect(AdaptiveThinkingPlugin.id).toBe("opencode-adaptive-thinking");
    expect(typeof AdaptiveThinkingPlugin.setup).toBe("function");
  });

  test("logs and returns without registering hooks when configuration is invalid", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, registeredTools, hooks } = createMockContext({
      pluginOptions: { enabled: "yes" },
    });

    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    expect(cleanup).toBeUndefined();
    expect(registeredTools).toHaveLength(0);
    expect(hooks.size).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("[opencode-adaptive-thinking] Invalid plugin configuration:"),
    );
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
    const resolveEvent = {
      sessionID: "ses_1",
      agent: "build",
      kind: "primary",
      model: { providerID: "openai", id: "gpt-5", variant: "medium" },
    };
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
    const nextResolve = {
      sessionID: "ses_1",
      agent: "build",
      kind: "primary",
      model: { providerID: "openai", id: "gpt-5", variant: "medium" },
    };
    await hooks.get("experimental.model.resolve")!(nextResolve);
    expect(nextResolve.model.variant).toBe("high");

    // context hook injects Guidance with the overridden variant
    const system = [{ type: "text", text: "Base prompt." }];
    await hooks.get("context")!({
      sessionID: "ses_1",
      model: nextResolve.model,
      system,
    });
    expect(system).toHaveLength(2);
    expect(system[1]?.text).toContain("Current reasoning effort level: high.");

    // session.status idle clears Turn Override
    queue.push({
      type: "session.status",
      data: { sessionID: "ses_1", status: { type: "idle" } },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    const afterIdleResolve = {
      sessionID: "ses_1",
      agent: "build",
      kind: "primary",
      model: { providerID: "openai", id: "gpt-5", variant: "medium" },
    };
    await hooks.get("experimental.model.resolve")!(afterIdleResolve);
    expect(afterIdleResolve.model.variant).toBe("medium");

    // experimental.step(first: true) also clears Turn Override synchronously (belt-and-suspenders)
    await tool.execute({ level: "low", persist: false }, toolContext);
    await hooks.get("experimental.step")!({ sessionID: "ses_1", first: true, messages: [] });
    const afterFirstStep = {
      sessionID: "ses_1",
      agent: "build",
      kind: "primary",
      model: { providerID: "openai", id: "gpt-5", variant: "medium" },
    };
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

    const firstSystem = [{ type: "text", text: "Base." }];
    await hooks.get("context")!({
      sessionID: "ses_1",
      model: { providerID: "openai", id: "gpt-5" },
      system: firstSystem,
    });
    expect(firstSystem).toHaveLength(1);
    expect(errorSpy).toHaveBeenCalledWith(
      "[opencode-adaptive-thinking] Failed to list models:",
      expect.any(Error),
    );

    const secondSystem = [{ type: "text", text: "Base." }];
    await hooks.get("context")!({
      sessionID: "ses_1",
      model: { providerID: "openai", id: "gpt-5" },
      system: secondSystem,
    });
    expect(secondSystem).toHaveLength(2);

    const thirdSystem = [{ type: "text", text: "Base." }];
    await hooks.get("context")!({
      sessionID: "ses_1",
      model: { providerID: "openai", id: "gpt-5" },
      system: thirdSystem,
    });
    expect(thirdSystem).toHaveLength(2);
    // 1 failed call + 1 successful call cached for the 3rd call
    expect(ctx.model.list).toHaveBeenCalledTimes(2);

    await cleanup!();
  });

  test("disposes all registrations and aborts event subscription on cleanup", async () => {
    const { ctx, disposeFns, subscribe } = createMockContext();
    const cleanup = await AdaptiveThinkingPlugin.setup(ctx as never);

    const subscribeSignal = subscribe.mock.calls[0]?.[0]?.signal as AbortSignal;
    expect(subscribeSignal.aborted).toBe(false);
    expect(disposeFns).toHaveLength(4);

    await cleanup!();

    expect(subscribeSignal.aborted).toBe(true);
    for (const dispose of disposeFns) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }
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

    const sys1 = [{ type: "text", text: "One." }];
    const sys2 = [{ type: "text", text: "Two." }];
    const p1 = hooks.get("context")!({
      sessionID: "ses_1",
      model: { providerID: "openai", id: "gpt-5" },
      system: sys1,
    });
    const p2 = hooks.get("context")!({
      sessionID: "ses_2",
      model: { providerID: "openai", id: "gpt-5" },
      system: sys2,
    });

    expect(ctx.model.list).toHaveBeenCalledTimes(1);
    resolveList!({
      location: { id: "loc_1" },
      data: [{ providerID: "openai", id: "gpt-5", variants: [{ id: "low" }, { id: "high" }] }],
    });
    await Promise.all([p1, p2]);
    expect(sys1).toHaveLength(2);
    expect(sys2).toHaveLength(2);

    queue.fail(new Error("bus dropped"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errorSpy).toHaveBeenCalledWith(
      "[opencode-adaptive-thinking] Event subscription failed:",
      expect.any(Error),
    );

    await cleanup!();
  });
});
