import * as z from "zod/v4";
import type { AdaptiveThinkingConfig } from "./config.js";

const DEFAULT_MAX_TURN_OVERRIDES = 500;

export interface ModelIdentity {
  readonly providerID: string;
  readonly id: string;
}

export interface ModelRef extends ModelIdentity {
  readonly variant?: string | undefined;
}

export interface SystemPart {
  readonly type: "text";
  readonly text: string;
}

export interface AdaptiveThinkingHost {
  getSessionModel(sessionID: string): Promise<ModelIdentity | undefined>;
  listModelVariants(model: ModelIdentity): Promise<readonly string[]>;
  switchModel(
    sessionID: string,
    model: ModelIdentity & { readonly variant: string },
  ): Promise<void>;
  logError(message: string, error?: unknown): void;
}

export interface AdaptiveThinkingOptions {
  readonly maxTurnOverrides?: number;
}

export const ToolInputSchema = z.object({
  level: z
    .string()
    .describe(
      "The level of reasoning effort to apply. Higher levels may result in more accurate and thoughtful responses, but may also take more time and resources.",
    ),
  persist: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "Whether to persist the setting for this session, otherwise it will only apply for the remainder of the current turn",
    ),
});

export type ToolInput = z.output<typeof ToolInputSchema>;

class LruCache<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(private readonly maxSize: number) {}

  get(key: K): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;

    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);

    while (this.entries.size > this.maxSize) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  delete(key: K): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function createAdaptiveThinking(
  config: AdaptiveThinkingConfig,
  host: AdaptiveThinkingHost,
  options?: AdaptiveThinkingOptions,
) {
  const maxTurnOverrides = options?.maxTurnOverrides ?? DEFAULT_MAX_TURN_OVERRIDES;
  const turnOverrides = new LruCache<string, string>(maxTurnOverrides);

  const formatGuidance = (validVariants: readonly string[], activeVariant?: string): string => {
    const segments: string[] = [];
    const basePrompt = config.systemPrompt.trim();
    if (basePrompt.length > 0) {
      segments.push(basePrompt);
    }
    if (activeVariant) {
      segments.push(`Current reasoning effort level: ${activeVariant}.`);
    }
    segments.push(
      `Valid reasoning effort levels for this session: ${validVariants.join(", ")}.`,
      `To change your reasoning effort, use the \`${config.toolName}\` tool with one of the valid levels.`,
      "Only call it when the task complexity justifies changing levels.",
    );
    return segments.join(" ");
  };

  return {
    async resolveModel(event: {
      readonly sessionID: string;
      readonly kind: string;
      readonly model: ModelRef;
    }): Promise<string | undefined> {
      if (event.kind !== "primary") return undefined;

      const override = turnOverrides.get(event.sessionID);
      if (override === undefined) return undefined;

      const validVariants = await host.listModelVariants(event.model);
      if (!validVariants.includes(override)) {
        turnOverrides.delete(event.sessionID);
        return undefined;
      }

      return override;
    },

    async applyGuidance<T extends SystemPart>(model: ModelRef, system: T[]): Promise<void> {
      const validVariants = await host.listModelVariants(model);
      if (validVariants.length === 0) return;

      const activeVariant =
        model.variant !== undefined && validVariants.includes(model.variant)
          ? model.variant
          : undefined;
      const guidance = formatGuidance(validVariants, activeVariant);

      if (!config.mergeSystemPrompt || system.length === 0) {
        system.push({ type: "text", text: guidance } as T);
        return;
      }

      const first = system[0]!;
      const existing = first.text.trimEnd();
      system[0] = {
        ...first,
        text: existing.length > 0 ? `${existing}\n\n${guidance}` : guidance,
      };
    },

    async executeTool(
      input: { readonly level: string; readonly persist?: boolean | undefined },
      sessionID: string,
    ): Promise<{ readonly content: string }> {
      const persist = input.persist ?? false;
      const model = await host.getSessionModel(sessionID);
      if (!model) {
        return {
          content: "Failed to set reasoning effort: no active model found for this session",
        };
      }

      const validVariants = await host.listModelVariants(model);
      if (validVariants.length === 0) {
        return {
          content:
            "Failed to set reasoning effort: no valid reasoning effort levels are available for this session",
        };
      }

      if (!validVariants.includes(input.level)) {
        return {
          content: `Invalid reasoning effort level: ${input.level}. Valid levels: ${validVariants.join(", ")}.`,
        };
      }

      if (persist) {
        try {
          await host.switchModel(sessionID, {
            providerID: model.providerID,
            id: model.id,
            variant: input.level,
          });
        } catch (error) {
          host.logError("Failed to persist reasoning effort", error);
          return {
            content: `Failed to set reasoning effort: ${formatErrorMessage(error)}`,
          };
        }
        turnOverrides.delete(sessionID);
      } else {
        turnOverrides.set(sessionID, input.level);
      }

      return { content: `Reasoning effort set to ${input.level}` };
    },

    clearTurnOverride(sessionID: string): void {
      turnOverrides.delete(sessionID);
    },

    dispose(): void {
      turnOverrides.clear();
    },
  };
}
