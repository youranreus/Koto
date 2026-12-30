import type { SDKModel } from "@cursor/sdk";
import { describe, expect, it } from "vitest";
import {
  buildCursorHarnessModels,
  cursorParameterPriority,
  resolveCursorModelSelection,
} from "./cursor-model.ts";

const SAMPLE_SDK_MODELS: readonly SDKModel[] = [
  {
    id: "auto",
    displayName: "Auto",
    description: "Automatically pick the best model",
  },
  {
    id: "claude-4.5-sonnet",
    displayName: "Claude 4.5 Sonnet",
    description: "Balanced reasoning model",
    aliases: ["sonnet-4.5"],
    parameters: [
      {
        id: "fast",
        displayName: "Fast Mode",
        values: [
          { value: "false", displayName: "Standard" },
          { value: "true", displayName: "Fast" },
        ],
      },
      {
        id: "thinking",
        displayName: "Thinking",
        values: [
          { value: "false", displayName: "Off" },
          { value: "true", displayName: "On" },
        ],
      },
      {
        id: "effort",
        displayName: "Reasoning Effort",
        values: [
          { value: "low", displayName: "Low" },
          { value: "medium", displayName: "Medium" },
          { value: "high", displayName: "High" },
          { value: "xhigh", displayName: "Extra High" },
        ],
      },
      {
        id: "context",
        displayName: "Context Window",
        values: [
          { value: "200k", displayName: "200K" },
          { value: "1m", displayName: "1M" },
        ],
      },
    ],
    variants: [
      {
        displayName: "Default",
        isDefault: true,
        isMaxMode: false,
        params: [
          { id: "effort", value: "medium" },
          { id: "context", value: "200k" },
          { id: "fast", value: "true" },
          { id: "thinking", value: "true" },
        ],
      },
      {
        displayName: "Extra High Max",
        isDefault: false,
        isMaxMode: true,
        params: [
          { id: "effort", value: "xhigh" },
          { id: "context", value: "200k" },
          { id: "fast", value: "false" },
          { id: "thinking", value: "true" },
        ],
      },
    ],
  },
  {
    id: "grok-build-thinking",
    displayName: "Grok Build Thinking",
    parameters: [
      {
        id: "reasoning_effort",
        values: [{ value: "low" }, { value: "high" }],
      },
    ],
    variants: [
      {
        displayName: "Default",
        isDefault: true,
        params: [{ id: "reasoning_effort", value: "high" }],
      },
    ],
  },
  {
    id: "cursor-toggle-thinking",
    displayName: "Toggle Thinking Model",
    parameters: [
      {
        id: "thinking",
        values: [{ value: "false" }, { value: "true" }],
      },
    ],
    variants: [
      {
        displayName: "Default",
        isDefault: true,
        params: [{ id: "thinking", value: "false" }],
      },
    ],
  },
];

describe("cursor-model", () => {
  it("passes the native context value without changing fast or effort and infers Max from the variant", () => {
    const models: SDKModel[] = [
      {
        id: "astra",
        displayName: "Astra",
        parameters: [
          { id: "context", values: [{ value: "272k" }, { value: "1m" }] },
          { id: "effort", values: [{ value: "high" }] },
          { id: "fast", values: [{ value: "true" }, { value: "false" }] },
        ],
        variants: ["272k", "1m"].map((value) => ({
          displayName: value,
          isDefault: value === "272k",
          isMaxMode: value === "1m",
          params: [
            { id: "context", value },
            { id: "effort", value: "high" },
            { id: "fast", value: "false" },
          ],
        })),
      },
    ];
    expect(resolveCursorModelSelection("astra", "high", models, false, "1m")).toEqual({
      id: "astra",
      maxMode: true,
      params: [
        { id: "effort", value: "high" },
        { id: "context", value: "1m" },
        { id: "fast", value: "false" },
      ],
    });
    expect(() => resolveCursorModelSelection("astra", "high", models, false, "872000")).toThrow(
      "上下文长度",
    );
  });

  it("orders parameter priorities matching T3 Code (effort/reasoning/reasoning_effort < context < fast < thinking < other)", () => {
    expect(cursorParameterPriority("effort")).toBe(0);
    expect(cursorParameterPriority("reasoning")).toBe(0);
    expect(cursorParameterPriority("reasoning_effort")).toBe(0);
    expect(cursorParameterPriority("context")).toBe(1);
    expect(cursorParameterPriority("fast")).toBe(2);
    expect(cursorParameterPriority("thinking")).toBe(3);
    expect(cursorParameterPriority("custom")).toBe(4);
  });

  it("maps SDKModel catalog entries to Koto HarnessModelInfo with thinking parameter precedence", () => {
    const models = buildCursorHarnessModels([
      ...SAMPLE_SDK_MODELS,
      // duplicate id should be ignored
      { id: "auto", displayName: "Duplicate Auto" },
      // blank displayName should be ignored
      { id: "broken", displayName: "   " },
    ]);

    expect(models.map((m) => m.id)).toEqual([
      "auto",
      "claude-4.5-sonnet",
      "grok-build-thinking",
      "cursor-toggle-thinking",
    ]);

    // Auto is marked default
    expect(models[0]).toEqual({
      id: "auto",
      name: "Auto",
      description: "Automatically pick the best model",
      isDefault: true,
      supportedThinkingLevels: [],
    });

    // Model with both effort & thinking maps effort (priority 0) to thinkingLevel
    expect(models[1]).toEqual({
      id: "claude-4.5-sonnet",
      name: "Claude 4.5 Sonnet",
      description: "Balanced reasoning model",
      supportsFastMode: true,
      contextWindows: [
        {
          value: "default",
          label: "200K",
          isDefault: true,
          combinations: [
            { effort: "medium", fast: true },
            { effort: "xhigh", fast: false },
          ],
        },
        { value: "1m", label: "1M", isDefault: false, combinations: [] },
      ],
      supportedThinkingLevels: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
        { value: "xhigh", label: "Extra High" },
      ],
      defaultThinkingLevel: "medium",
    });

    // reasoning_effort falls back to formatted labels
    expect(models[2]).toEqual({
      id: "grok-build-thinking",
      name: "Grok Build Thinking",
      supportedThinkingLevels: [
        { value: "low", label: "Low" },
        { value: "high", label: "High" },
      ],
      defaultThinkingLevel: "high",
    });

    // boolean thinking parameter maps cleanly to Chinese labels when no effort/reasoning parameter exists
    expect(models[3]).toEqual({
      id: "cursor-toggle-thinking",
      name: "Toggle Thinking Model",
      supportedThinkingLevels: [
        { value: "false", label: "关闭" },
        { value: "true", label: "开启" },
      ],
      defaultThinkingLevel: "false",
    });
  });

  it("maps 'auto' to 'default', forces fast=false by default, fills variant defaults, and infers maxMode", () => {
    // 1. "auto" maps to "default"
    expect(resolveCursorModelSelection("auto", undefined, SAMPLE_SDK_MODELS)).toEqual({
      id: "default",
    });

    // 2. Default variant has fast=true, but Koto forces fast=false by default
    expect(resolveCursorModelSelection("claude-4.5-sonnet", undefined, SAMPLE_SDK_MODELS)).toEqual({
      id: "claude-4.5-sonnet",
      params: [
        { id: "effort", value: "medium" },
        { id: "context", value: "200k" },
        { id: "fast", value: "false" },
        { id: "thinking", value: "true" },
      ],
    });

    expect(
      resolveCursorModelSelection("sonnet-4.5", "high", SAMPLE_SDK_MODELS, true).params,
    ).toContainEqual({ id: "fast", value: "true" });

    // 3. Explicit thinkingLevel that matches only maxMode variants sets maxMode: true
    // Also resolves via alias ("sonnet-4.5")
    expect(resolveCursorModelSelection("sonnet-4.5", "xhigh", SAMPLE_SDK_MODELS)).toEqual({
      id: "sonnet-4.5",
      params: [
        { id: "effort", value: "xhigh" },
        { id: "context", value: "200k" },
        { id: "fast", value: "false" },
        { id: "thinking", value: "true" },
      ],
      maxMode: true,
    });

    // 4. reasoning_effort model maps thinkingLevel to reasoning_effort param
    expect(resolveCursorModelSelection("grok-build-thinking", "low", SAMPLE_SDK_MODELS)).toEqual({
      id: "grok-build-thinking",
      params: [{ id: "reasoning_effort", value: "low" }],
    });

    // 5. Unknown/custom model passes id through without inventing params
    expect(resolveCursorModelSelection("custom-model-v1", "high", SAMPLE_SDK_MODELS)).toEqual({
      id: "custom-model-v1",
    });
  });
});
