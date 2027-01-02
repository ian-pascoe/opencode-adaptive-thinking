import { Plugin, type Model } from "@opencode/plugin";
import {
  createAdaptiveThinking,
  ToolInputSchema,
  type AdaptiveThinkingHost,
  type ModelIdentity,
} from "./adaptive-thinking.js";
import { ConfigSchema } from "./config.js";
import { LruCache } from "./lru-cache.js";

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

function logError(message: string, error?: unknown): void {
  if (error !== undefined) {
    console.error(`${LOG_PREFIX} ${message}:`, error);
  } else {
    console.error(`${LOG_PREFIX} ${message}`);
  }
}

export const AdaptiveThinkingPlugin = Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const parsedConfig = ConfigSchema.safeParse(ctx.options);
    if (!parsedConfig.success) {
      logError(`Invalid plugin configuration: ${parsedConfig.error.message}`);
      return;
    }

    const config = parsedConfig.data;
    if (!config.enabled) return;

    const lastSeenModels = new LruCache<string, ModelIdentity>(MAX_TRACKED_SESSIONS);
    const trackModel = (sessionID: string, model: ModelIdentity): void => {
      lastSeenModels.set(sessionID, { providerID: model.providerID, id: model.id });
    };

    let variantCache = new Map<string, readonly string[]>();
    let catalogLoaded = false;
    let lastRefreshAt = 0;
    let inFlightRefresh: Promise<void> | undefined;
    const controller = new AbortController();

    const refreshModelCatalog = async (): Promise<void> => {
      if (controller.signal.aborted) return;
      if (inFlightRefresh) return inFlightRefresh;

      inFlightRefresh = (async () => {
        try {
          const response = await ctx.model.list();
          if (controller.signal.aborted) return;
          if (response.data.length === 0) {
            return;
          }
          const nextEntries = new Map<string, readonly string[]>();
          for (const model of response.data) {
            nextEntries.set(
              modelKey(model),
              model.variants.map((variant) => variant.id),
            );
          }
          variantCache = nextEntries;
          catalogLoaded = true;
        } catch (error) {
          if (controller.signal.aborted) return;
          logError("Failed to list models", error);
        } finally {
          if (!controller.signal.aborted && catalogLoaded) {
            lastRefreshAt = Date.now();
          }
          inFlightRefresh = undefined;
        }
      })();

      return inFlightRefresh;
    };

    const host: AdaptiveThinkingHost = {
      async getSessionModel(sessionID) {
        const tracked = lastSeenModels.get(sessionID);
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
          logError(`Failed to retrieve session ${sessionID}`, error);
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

      logError,
    };

    const core = createAdaptiveThinking(config, host);
    const disposables: Disposable[] = [];

    const teardown = async () => {
      controller.abort();
      const results = await Promise.allSettled(
        disposables.splice(0).map(async (registration) => registration.dispose()),
      );
      for (const result of results) {
        if (result.status === "rejected") {
          logError("Failed to dispose registration", result.reason);
        }
      }
      core.dispose();
      lastSeenModels.clear();
      variantCache = new Map<string, readonly string[]>();
      catalogLoaded = false;
      lastRefreshAt = 0;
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
          const override = await core.resolveTurnOverride(event);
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
      await teardown();
      throw error;
    }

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
            logError("Error handling session.status event", error);
          }
        }
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }
        logError("Event subscription failed", error);
      }
    };

    void runEventLoop();

    return teardown;
  },
});

export default AdaptiveThinkingPlugin;
