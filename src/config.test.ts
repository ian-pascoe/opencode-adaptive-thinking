import { describe, expect, test } from "vitest";
import { configDefaults, defaultSystemPrompt, parseConfig } from "./config.js";

describe("parseConfig", () => {
  test("returns defaults when options are omitted", () => {
    const result = parseConfig(undefined);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toEqual({
      enabled: true,
      toolName: "set_reasoning_effort",
      toolDescription: "Set your reasoning effort",
      systemPrompt: defaultSystemPrompt,
      mergeSystemPrompt: false,
    });
  });

  test("accepts partial valid options and trims toolName", () => {
    const result = parseConfig({
      toolName: "  adjust_reasoning  ",
      mergeSystemPrompt: true,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toEqual({
      ...configDefaults,
      toolName: "adjust_reasoning",
      mergeSystemPrompt: true,
    });
  });

  test("strips unknown keys such as legacy V1 quiet option", () => {
    const result = parseConfig({
      enabled: true,
      quiet: true,
      serviceName: "legacy-service",
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toEqual(configDefaults);
    expect("quiet" in result.data).toBe(false);
  });

  test("rejects empty or whitespace-only toolName", () => {
    expect(parseConfig({ toolName: "" }).success).toBe(false);
    expect(parseConfig({ toolName: "   " }).success).toBe(false);
  });

  test("rejects invalid option types", () => {
    expect(parseConfig({ enabled: "yes" }).success).toBe(false);
    expect(parseConfig({ mergeSystemPrompt: "true" }).success).toBe(false);
    expect(parseConfig({ systemPrompt: 123 }).success).toBe(false);
  });
});
