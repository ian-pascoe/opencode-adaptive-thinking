import { describe, expect, test, vi } from "vitest";
import {
  createAdaptiveThinking,
  type AdaptiveThinkingHost,
  type ModelIdentity,
  type SystemPart,
} from "./adaptive-thinking.js";
import { configDefaults, type AdaptiveThinkingConfig } from "./config.js";

const DEFAULT_MODEL: ModelIdentity = { providerID: "openai", id: "gpt-5" };
const DEFAULT_VARIANTS = ["none", "low", "medium", "high", "xhigh"] as const;

interface ExtendedSystemPart extends SystemPart {
  readonly cache?: { readonly type: string };
  readonly metadata?: Record<string, unknown>;
}

function createHost(overrides?: Partial<AdaptiveThinkingHost>) {
  const host: AdaptiveThinkingHost = {
    getSessionModel: vi.fn(async () => DEFAULT_MODEL),
    listModelVariants: vi.fn(async () => DEFAULT_VARIANTS),
    switchModel: vi.fn(async () => {}),
    logError: vi.fn(),
    ...overrides,
  };
  return host;
}

function createConfig(overrides?: Partial<AdaptiveThinkingConfig>): AdaptiveThinkingConfig {
  return {
    ...configDefaults,
    ...overrides,
  };
}

describe("createAdaptiveThinking", () => {
  test("sets a Turn Override on persist=false and applies it only on primary requests", async () => {
    const host = createHost();
    const core = createAdaptiveThinking(createConfig(), host);

    const result = await core.executeTool({ level: "low", persist: false }, "ses_1");

    expect(result).toEqual({ content: "Reasoning effort set to low" });
    expect(host.switchModel).not.toHaveBeenCalled();

    await expect(
      core.resolveTurnOverride({
        sessionID: "ses_1",
        kind: "primary",
        model: { ...DEFAULT_MODEL, variant: "medium" },
      }),
    ).resolves.toBe("low");

    for (const kind of ["compaction", "title", "generate"] as const) {
      await expect(
        core.resolveTurnOverride({
          sessionID: "ses_1",
          kind,
          model: { ...DEFAULT_MODEL, variant: "medium" },
        }),
      ).resolves.toBeUndefined();
    }
  });

  test("persists Session Selection via switchModel and clears any active Turn Override", async () => {
    const host = createHost();
    const core = createAdaptiveThinking(createConfig(), host);

    await core.executeTool({ level: "low", persist: false }, "ses_1");
    const result = await core.executeTool({ level: "high", persist: true }, "ses_1");

    expect(result).toEqual({ content: "Reasoning effort set to high" });
    expect(host.switchModel).toHaveBeenCalledWith("ses_1", {
      providerID: "openai",
      id: "gpt-5",
      variant: "high",
    });
    await expect(
      core.resolveTurnOverride({
        sessionID: "ses_1",
        kind: "primary",
        model: { ...DEFAULT_MODEL, variant: "high" },
      }),
    ).resolves.toBeUndefined();
  });

  test("leaves active Turn Override untouched if switchModel fails", async () => {
    const host = createHost({
      switchModel: vi.fn(async () => {
        throw new Error("session locked");
      }),
    });
    const core = createAdaptiveThinking(createConfig(), host);

    await core.executeTool({ level: "low", persist: false }, "ses_1");
    const result = await core.executeTool({ level: "high", persist: true }, "ses_1");

    expect(result).toEqual({
      content: "Failed to set reasoning effort: session locked",
    });
    expect(host.logError).toHaveBeenCalledWith(
      "Failed to persist reasoning effort",
      expect.any(Error),
    );
    await expect(
      core.resolveTurnOverride({
        sessionID: "ses_1",
        kind: "primary",
        model: { ...DEFAULT_MODEL, variant: "medium" },
      }),
    ).resolves.toBe("low");
  });

  test("ignores and clears a stale Turn Override when switched to a model that does not support it", async () => {
    const host = createHost({
      listModelVariants: vi.fn(async (model) =>
        model.id === "gpt-5" ? DEFAULT_VARIANTS : ["low", "medium"],
      ),
    });
    const core = createAdaptiveThinking(createConfig(), host);

    await core.executeTool({ level: "xhigh", persist: false }, "ses_1");

    await expect(
      core.resolveTurnOverride({
        sessionID: "ses_1",
        kind: "primary",
        model: { providerID: "openai", id: "gpt-5-mini", variant: "medium" },
      }),
    ).resolves.toBeUndefined();

    // Even if switching back to gpt-5 later in the turn, the stale override was cleared.
    await expect(
      core.resolveTurnOverride({
        sessionID: "ses_1",
        kind: "primary",
        model: { ...DEFAULT_MODEL, variant: "medium" },
      }),
    ).resolves.toBeUndefined();
  });

  test("returns undefined when the Turn Override is cleared while variants are being resolved", async () => {
    const listModelVariants = vi.fn(async (): Promise<readonly string[]> => DEFAULT_VARIANTS);
    const host = createHost({ listModelVariants });
    const core = createAdaptiveThinking(createConfig(), host);
    await core.executeTool({ level: "low", persist: false }, "ses_1");

    let resolveVariants: ((variants: readonly string[]) => void) | undefined;
    listModelVariants.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVariants = resolve;
        }),
    );

    const pending = core.resolveTurnOverride({
      sessionID: "ses_1",
      kind: "primary",
      model: { ...DEFAULT_MODEL, variant: "medium" },
    });
    core.clearTurnOverride("ses_1");
    resolveVariants!(DEFAULT_VARIANTS);

    await expect(pending).resolves.toBeUndefined();
  });

  test("does not return or delete a Turn Override replaced while variants are being resolved", async () => {
    const listModelVariants = vi.fn(async (): Promise<readonly string[]> => DEFAULT_VARIANTS);
    const host = createHost({ listModelVariants });
    const core = createAdaptiveThinking(createConfig(), host);
    await core.executeTool({ level: "low", persist: false }, "ses_1");

    let resolveVariants: ((variants: readonly string[]) => void) | undefined;
    listModelVariants.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVariants = resolve;
        }),
    );

    const pending = core.resolveTurnOverride({
      sessionID: "ses_1",
      kind: "primary",
      model: { ...DEFAULT_MODEL, variant: "medium" },
    });
    await core.executeTool({ level: "high", persist: false }, "ses_1");
    resolveVariants!(DEFAULT_VARIANTS);

    await expect(pending).resolves.toBeUndefined();
    await expect(
      core.resolveTurnOverride({
        sessionID: "ses_1",
        kind: "primary",
        model: { ...DEFAULT_MODEL, variant: "medium" },
      }),
    ).resolves.toBe("high");
  });

  test("treats a same-value Turn Override recreated during lookup as a new entry (ABA)", async () => {
    const listModelVariants = vi.fn(async (): Promise<readonly string[]> => DEFAULT_VARIANTS);
    const host = createHost({ listModelVariants });
    const core = createAdaptiveThinking(createConfig(), host);
    await core.executeTool({ level: "low", persist: false }, "ses_1");

    let resolveVariants: ((variants: readonly string[]) => void) | undefined;
    listModelVariants.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVariants = resolve;
        }),
    );

    const pending = core.resolveTurnOverride({
      sessionID: "ses_1",
      kind: "primary",
      model: { ...DEFAULT_MODEL, variant: "medium" },
    });
    core.clearTurnOverride("ses_1");
    await core.executeTool({ level: "low", persist: false }, "ses_1");
    resolveVariants!(DEFAULT_VARIANTS);

    await expect(pending).resolves.toBeUndefined();
    await expect(
      core.resolveTurnOverride({
        sessionID: "ses_1",
        kind: "primary",
        model: { ...DEFAULT_MODEL, variant: "medium" },
      }),
    ).resolves.toBe("low");
  });

  test("fails closed when no active model or no valid variants exist, or level is invalid", async () => {
    const noModelCore = createAdaptiveThinking(
      createConfig(),
      createHost({ getSessionModel: vi.fn(async () => undefined) }),
    );
    await expect(noModelCore.executeTool({ level: "high" }, "ses_1")).resolves.toEqual({
      content: "Failed to set reasoning effort: no active model found for this session",
    });

    const noVariantsCore = createAdaptiveThinking(
      createConfig(),
      createHost({ listModelVariants: vi.fn(async () => []) }),
    );
    await expect(noVariantsCore.executeTool({ level: "high" }, "ses_1")).resolves.toEqual({
      content:
        "Failed to set reasoning effort: no valid reasoning effort levels are available for this session",
    });

    const invalidLevelCore = createAdaptiveThinking(createConfig(), createHost());
    await expect(invalidLevelCore.executeTool({ level: "extreme" }, "ses_1")).resolves.toEqual({
      content:
        "Invalid reasoning effort level: extreme. Valid levels: none, low, medium, high, xhigh.",
    });
  });

  test("appends Guidance as a separate SystemPart by default (preserving existing parts)", async () => {
    const host = createHost();
    const core = createAdaptiveThinking(createConfig(), host);
    const system: ExtendedSystemPart[] = [
      { type: "text", text: "Base prompt.", cache: { type: "ephemeral" } },
    ];

    await core.applyGuidance({ ...DEFAULT_MODEL, variant: "medium" }, system);

    expect(system).toHaveLength(2);
    expect(system[0]).toEqual({
      type: "text",
      text: "Base prompt.",
      cache: { type: "ephemeral" },
    });
    expect(system[1]?.type).toBe("text");
    expect(system[1]?.text.length).toBeGreaterThan(0);
  });

  test("merges Guidance into system[0] when mergeSystemPrompt is enabled across all array shapes", async () => {
    const host = createHost();
    const core = createAdaptiveThinking(
      createConfig({ mergeSystemPrompt: true, toolName: "adjust_reasoning" }),
      host,
    );

    // 1. Empty array -> pushes a new SystemPart
    const emptySystem: ExtendedSystemPart[] = [];
    await core.applyGuidance({ ...DEFAULT_MODEL, variant: "high" }, emptySystem);
    expect(emptySystem).toHaveLength(1);
    expect(emptySystem[0]?.type).toBe("text");
    expect(emptySystem[0]?.text).toContain("Current reasoning effort level: high.");
    expect(emptySystem[0]?.text).toContain("`adjust_reasoning`");

    // 2. Single whitespace-only part -> replaces text without leading newlines, preserves cache/metadata
    const blankSystem: ExtendedSystemPart[] = [
      {
        type: "text",
        text: "   \n  ",
        cache: { type: "ephemeral" },
        metadata: { source: "base" },
      },
    ];
    await core.applyGuidance({ ...DEFAULT_MODEL, variant: "low" }, blankSystem);
    expect(blankSystem).toHaveLength(1);
    expect(blankSystem[0]?.cache).toEqual({ type: "ephemeral" });
    expect(blankSystem[0]?.metadata).toEqual({ source: "base" });
    expect(blankSystem[0]?.text.startsWith("You MUST manage reasoning effort actively.")).toBe(
      true,
    );

    // 3. Multiple parts -> merges into system[0] preserving cache/metadata, leaves system[1..] untouched
    const multiSystem: ExtendedSystemPart[] = [
      {
        type: "text",
        text: "Base system prompt.\n",
        cache: { type: "ephemeral" },
        metadata: { source: "base" },
      },
      {
        type: "text",
        text: "Project instructions.",
        metadata: { experimental: { instructions: [] } },
      },
    ];
    await core.applyGuidance({ ...DEFAULT_MODEL, variant: "medium" }, multiSystem);
    expect(multiSystem).toHaveLength(2);
    expect(multiSystem[0]?.cache).toEqual({ type: "ephemeral" });
    expect(multiSystem[0]?.metadata).toEqual({ source: "base" });
    expect(multiSystem[0]?.text.startsWith("Base system prompt.\n\nYou MUST")).toBe(true);
    expect(multiSystem[1]).toEqual({
      type: "text",
      text: "Project instructions.",
      metadata: { experimental: { instructions: [] } },
    });
  });

  test("omits current variant when unset or invalid, omits blank systemPrompt cleanly, and skips models without variants", async () => {
    const core = createAdaptiveThinking(createConfig({ systemPrompt: "   " }), createHost());
    const system: SystemPart[] = [];

    await core.applyGuidance({ ...DEFAULT_MODEL, variant: "invalid" }, system);

    expect(system).toHaveLength(1);
    expect(system[0]?.text.startsWith("Valid reasoning effort levels for this session:")).toBe(
      true,
    );
    expect(system[0]?.text).not.toContain("Current reasoning effort level:");

    const noVariantsCore = createAdaptiveThinking(
      createConfig(),
      createHost({ listModelVariants: vi.fn(async () => []) }),
    );
    const untouched: SystemPart[] = [{ type: "text", text: "Base." }];
    await noVariantsCore.applyGuidance(DEFAULT_MODEL, untouched);
    expect(untouched).toEqual([{ type: "text", text: "Base." }]);
  });
});
