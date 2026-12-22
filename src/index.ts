import { Plugin, type Model } from "@opencode/plugin";
import {
  createAdaptiveThinking,
  ToolInputSchema,
  type AdaptiveThinkingHost,
  type ModelIdentity,
} from "./adaptive-thinking.js";
import { parseConfig } from "./config.js";

const PLUGIN_ID = "opencode-adaptive-thinking";
const LOG_PREFIX = `[${PLUGIN_ID}]`;
const MAX_TRACKED_SESSIONS = 500;
const VARIANT_REFRESH_COOLDOWN_MS = 30_000;

interface Disposable {
  readonly dispose: () => Promise<void>;
}

function modelKey(model: ModelIdentity): string {
  return `${model.providerID}\0${model.id}`;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export const AdaptiveThinkingPlugin = Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const parsedConfig = parseConfig(ctx.options);
    if (!parsedConfig.success) {
      console.error(`${LOG_PREFIX} Invalid plugin configuration: ${parsedConfig.error.message}`);
      return;
    }

    const config = parsedConfig.data;
    if (!config.enabled) return;

    const lastSeenModels = new Map<string, ModelIdentity>();
    const trackModel = (sessionID: string, model: ModelIdentity): void => {
      lastSeenModels.delete(sessionID);
      lastSeenModels.set(sessionID, { providerID: model.providerID, id: model.id });
      while (lastSeenModels.size > MAX_TRACKED_SESSIONS) {
        const oldestKey = lastSeenModels.keys().next().value;
        if (oldestKey === undefined) break;
        lastSeenModels.delete(oldestKey);
      }
    };

    const getTrackedModel = (sessionID: string): ModelIdentity | undefined => {
      const model = lastSeenModels.get(sessionID);
      if (!model) return undefined;
      lastSeenModels.delete(sessionID);
      lastSeenModels.set(sessionID, model);
      return model;
    };

    const variantCache = new Map<string, readonly string[]>();
    let catalogLoaded = false;
    let lastRefreshAt = 0;
    let inFlightRefresh: Promise<boolean> | undefined;

    const refreshModelCatalog = async (): Promise<boolean> => {
      if (inFlightRefresh) return inFlightRefresh;

      inFlightRefresh = (async () => {
        try {
          const response = await ctx.model.list();
          const nextEntries = new Map<string, readonly string[]>();
          for (const model of response.data) {
            nextEntries.set(
              modelKey(model),
              model.variants.map((variant) => variant.id),
            );
          }
          variantCache.clear();
          for (const [key, variants] of nextEntries) {
            variantCache.set(key, variants);
          }
          catalogLoaded = true;
          lastRefreshAt = Date.now();
          return true;
        } catch (error) {
          console.error(`${LOG_PREFIX} Failed to list models:`, error);
          return false;
        } finally {
          inFlightRefresh = undefined;
        }
      })();

      return inFlightRefresh;
    };

    const host: AdaptiveThinkingHost = {
      async getSessionModel(sessionID) {
        const tracked = getTrackedModel(sessionID);
        if (tracked) return tracked;

        try {
          const session = await ctx.session.get({ sessionID });
          if (session.model) {
            const ref: ModelIdentity = {
              providerID: session.model.providerID,
              id: session.model.id,
            };
            trackModel(sessionID, ref);
            return ref;
          }
        } catch (error) {
          console.error(`${LOG_PREFIX} Failed to retrieve session ${sessionID}:`, error);
        }

        return undefined;
      },

      async listModelVariants(model) {
        const key = modelKey(model);
        if (!catalogLoaded) {
          await refreshModelCatalog();
          return variantCache.get(key) ?? [];
        }

        const cached = variantCache.get(key);
        if (cached !== undefined) return cached;

        if (Date.now() - lastRefreshAt >= VARIANT_REFRESH_COOLDOWN_MS) {
          await refreshModelCatalog();
        }

        return variantCache.get(key) ?? [];
      },

      async switchModel(sessionID, model) {
        await ctx.session.switchModel({
          sessionID,
          model: {
            providerID: model.providerID,
            id: model.id,
            variant: model.variant,
          },
        });
      },

      logError(message, error) {
        if (error !== undefined) {
          console.error(`${LOG_PREFIX} ${message}:`, error);
        } else {
          console.error(`${LOG_PREFIX} ${message}`);
        }
      },
    };

    const core = createAdaptiveThinking(config, host);
    const disposables: Disposable[] = [];

    const disposeRegistrations = async () => {
      const results = await Promise.allSettled(
        disposables.splice(0).map((registration) => registration.dispose()),
      );
      for (const result of results) {
        if (result.status === "rejected") {
          console.error(`${LOG_PREFIX} Failed to dispose registration:`, result.reason);
        }
      }
    };

    try {
      disposables.push(
        await ctx.tool.transform((editor) => {
          editor.add({
            name: config.toolName,
            description: config.toolDescription,
            input: ToolInputSchema,
            execute: async (input, context) => core.executeTool(input, context.sessionID),
          });
        }),
      );

      disposables.push(
        await ctx.session.hook("experimental.step", (event) => {
          if (event.first) {
            core.clearTurnOverride(event.sessionID);
          }
        }),
      );

      disposables.push(
        await ctx.session.hook("experimental.model.resolve", async (event) => {
          if (event.kind === "primary") {
            trackModel(event.sessionID, event.model);
          }
          const override = await core.resolveModel(event);
          if (override !== undefined) {
            event.model = {
              ...event.model,
              variant: override as Model.VariantID,
            };
          }
        }),
      );

      disposables.push(
        await ctx.session.hook("context", async (event) => {
          trackModel(event.sessionID, event.model);
          await core.applyGuidance(event.model, event.system);
        }),
      );
    } catch (error) {
      await disposeRegistrations();
      core.dispose();
      lastSeenModels.clear();
      variantCache.clear();
      throw error;
    }

    const controller = new AbortController();
    const runEventLoop = async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.status"],
          signal: controller.signal,
        })) {
          try {
            if (event.data.status.type === "idle") {
              core.clearTurnOverride(event.data.sessionID);
            }
          } catch (error) {
            console.error(`${LOG_PREFIX} Error handling session.status event:`, error);
          }
        }
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return;
        }
        console.error(`${LOG_PREFIX} Event subscription failed:`, error);
      }
    };

    void runEventLoop();

    return async () => {
      controller.abort();
      await disposeRegistrations();
      core.dispose();
      lastSeenModels.clear();
      variantCache.clear();
      catalogLoaded = false;
      lastRefreshAt = 0;
    };
  },
});

export default AdaptiveThinkingPlugin;

export {
  createAdaptiveThinking,
  ToolInputSchema,
  type AdaptiveThinkingHost,
  type AdaptiveThinkingOptions,
  type ModelIdentity,
  type ModelRef,
  type SystemPart,
  type ToolInput,
} from "./adaptive-thinking.js";
export {
  configDefaults,
  ConfigSchema,
  defaultSystemPrompt,
  parseConfig,
  type AdaptiveThinkingConfig,
} from "./config.js";
