import type {
  ModelSelection as CursorSdkModelSelection,
  ModelParameterDefinition,
  ModelParameterValue,
  SDKModel,
} from "@cursor/sdk";
import type { HarnessModelInfo, HarnessThinkingOption } from "@koto/protocol";
import { formatThinkingLevelLabel } from "./shared.ts";

const THINKING_PARAMETER_IDS = new Set(["effort", "reasoning", "reasoning_effort", "thinking"]);

export function cursorParameterPriority(parameterId: string): number {
  switch (parameterId.trim()) {
    case "effort":
    case "reasoning":
    case "reasoning_effort":
      return 0;
    case "context":
      return 1;
    case "fast":
      return 2;
    case "thinking":
      return 3;
    default:
      return 4;
  }
}

function sortAndDedupeParameters(model: SDKModel): ModelParameterDefinition[] {
  const seen = new Set<string>();
  const ordered = (model.parameters ?? [])
    .map((parameter, index) => ({ parameter, index }))
    .sort(
      (left, right) =>
        cursorParameterPriority(left.parameter.id) - cursorParameterPriority(right.parameter.id) ||
        left.index - right.index,
    );

  const result: ModelParameterDefinition[] = [];
  for (const { parameter } of ordered) {
    const id = parameter.id.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    const values = parameter.values.filter((entry) => entry.value.trim().length > 0);
    if (values.length === 0) {
      continue;
    }
    seen.add(id);
    result.push({
      ...parameter,
      id,
      values,
    });
  }
  return result;
}

function isBooleanParameter(parameter: ModelParameterDefinition): boolean {
  if (parameter.values.length !== 2) {
    return false;
  }
  const normalized = new Set(parameter.values.map((entry) => entry.value.trim().toLowerCase()));
  return normalized.has("true") && normalized.has("false");
}

function findDefaultVariantParameterValue(
  model: SDKModel,
  parameterId: string,
): string | undefined {
  const defaultVariant = model.variants?.find((variant) => variant.isDefault);
  const raw = defaultVariant?.params.find((param) => param.id.trim() === parameterId)?.value.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

function selectThinkingParameter(
  sortedParameters: readonly ModelParameterDefinition[],
): ModelParameterDefinition | undefined {
  return sortedParameters.find((parameter) => THINKING_PARAMETER_IDS.has(parameter.id));
}

function formatCursorThinkingOption(
  parameter: ModelParameterDefinition,
  entry: { readonly value: string; readonly displayName?: string },
): HarnessThinkingOption {
  const value = entry.value.trim();
  const explicitLabel = entry.displayName?.trim();
  if (explicitLabel && explicitLabel.length > 0) {
    return { value, label: explicitLabel };
  }
  if (isBooleanParameter(parameter)) {
    const lower = value.toLowerCase();
    return {
      value,
      label:
        lower === "true" ? "开启" : lower === "false" ? "关闭" : formatThinkingLevelLabel(value),
    };
  }
  return {
    value,
    label: formatThinkingLevelLabel(value),
  };
}

export function buildCursorHarnessModels(sdkModels: readonly SDKModel[]): HarnessModelInfo[] {
  const seen = new Set<string>();
  const models: HarnessModelInfo[] = [];

  for (const sdkModel of sdkModels) {
    const id = sdkModel.id.trim();
    const name = sdkModel.displayName.trim();
    if (!id || !name || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const sortedParams = sortAndDedupeParameters(sdkModel);
    const thinkingParam = selectThinkingParameter(sortedParams);
    const supportedThinkingLevels: HarnessThinkingOption[] = thinkingParam
      ? thinkingParam.values.map((entry) => formatCursorThinkingOption(thinkingParam, entry))
      : [];
    const defaultThinkingCandidate = thinkingParam
      ? findDefaultVariantParameterValue(sdkModel, thinkingParam.id)
      : undefined;
    const defaultThinkingLevel =
      defaultThinkingCandidate !== undefined &&
      supportedThinkingLevels.some((option) => option.value === defaultThinkingCandidate)
        ? defaultThinkingCandidate
        : undefined;

    const description = sdkModel.description?.trim();
    const isDefault = id === "default" || id === "auto";

    const context = sortedParams.find((p) => p.id === "context");
    const base = context && resolveDefaultParameterValue(sdkModel, context);
    const variants = sdkModel.variants?.filter((v) => v.params.some((p) => p.id === "context"));
    const contextWindows = context?.values.map(({ value, displayName }) => {
      const combinations = variants
        ?.filter((v) => v.params.some((p) => p.id === "context" && p.value === value))
        .map(({ params }) => {
          const effort = params.find((p) => p.id === thinkingParam?.id)?.value;
          const fast = params.find((p) => p.id === "fast")?.value;
          return { ...(effort ? { effort } : {}), ...(fast ? { fast: fast === "true" } : {}) };
        });
      return {
        value: value === base ? "default" : value,
        label: displayName || value.toUpperCase(),
        isDefault: value === base,
        ...(variants?.length && combinations ? { combinations } : {}),
      };
    });
    models.push({
      ...(contextWindows && contextWindows.length > 1 && contextWindows.some((w) => w.isDefault)
        ? { contextWindows }
        : {}),
      id,
      name,
      ...(description ? { description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
      supportedThinkingLevels,
      ...(sortedParams.some((p) => p.id === "fast" && isBooleanParameter(p))
        ? { supportsFastMode: true }
        : {}),
      ...(defaultThinkingLevel !== undefined ? { defaultThinkingLevel } : {}),
    });
  }

  return models;
}

export function findCursorSdkModel(
  sdkModels: readonly SDKModel[],
  modelId: string,
): SDKModel | undefined {
  const trimmed = modelId.trim();
  return (
    sdkModels.find((model) => model.id.trim() === trimmed) ??
    sdkModels.find((model) => model.aliases?.some((alias) => alias.trim() === trimmed))
  );
}

function resolveDefaultParameterValue(
  sdkModel: SDKModel,
  parameter: ModelParameterDefinition,
): string | undefined {
  // Some Cursor plans reject runs that leave a catalog parameter unset; keep Fast off until picked.
  if (parameter.id === "fast") {
    return "false";
  }
  const fromVariant = findDefaultVariantParameterValue(sdkModel, parameter.id);
  if (fromVariant !== undefined) {
    return fromVariant;
  }
  if (isBooleanParameter(parameter)) {
    return "false";
  }
  return parameter.values[0]?.value.trim();
}

function computeCursorMaxMode(
  sdkModel: SDKModel | undefined,
  params: readonly ModelParameterValue[],
): boolean {
  if (params.length === 0) {
    return false;
  }
  const matchingVariants = (sdkModel?.variants ?? []).filter((variant) =>
    params.every((param) =>
      variant.params.some(
        (candidate) =>
          candidate.id.trim() === param.id.trim() && candidate.value.trim() === param.value.trim(),
      ),
    ),
  );
  return (
    matchingVariants.length > 0 && matchingVariants.every((variant) => variant.isMaxMode === true)
  );
}

export function resolveCursorModelSelection(
  modelId: string,
  thinkingLevel: string | undefined,
  sdkModels: readonly SDKModel[] = [],
  fastMode = false,
  contextWindow = "default",
): CursorSdkModelSelection {
  const normalizedModelId = modelId.trim();
  const sdkModel = findCursorSdkModel(sdkModels, normalizedModelId);
  const resolvedId = normalizedModelId === "auto" ? "default" : normalizedModelId;

  if (
    contextWindow !== "default" &&
    !sdkModel?.parameters?.some(
      (p) => p.id === "context" && p.values.some((v) => v.value === contextWindow),
    )
  ) {
    throw new Error("当前模型不支持所选上下文长度，请刷新模型列表。");
  }
  if (sdkModel === undefined) {
    return { id: resolvedId };
  }

  const sortedParams = sortAndDedupeParameters(sdkModel);
  const thinkingParam = selectThinkingParameter(sortedParams);
  const explicitThinking = thinkingLevel?.trim();

  const params: ModelParameterValue[] = [];
  for (const parameter of sortedParams) {
    let value: string | undefined;
    if (parameter.id === "context" && contextWindow !== "default") {
      value = contextWindow;
    } else if (parameter.id === "fast" && isBooleanParameter(parameter)) {
      value = String(fastMode);
    } else if (
      thinkingParam !== undefined &&
      parameter.id === thinkingParam.id &&
      explicitThinking !== undefined &&
      explicitThinking.length > 0
    ) {
      value = explicitThinking;
    } else {
      value = resolveDefaultParameterValue(sdkModel, parameter);
    }
    if (value !== undefined && value.length > 0) {
      params.push({ id: parameter.id, value });
    }
  }

  const maxMode = computeCursorMaxMode(sdkModel, params);
  return {
    id: resolvedId,
    ...(params.length > 0 ? { params } : {}),
    ...(maxMode ? { maxMode: true } : {}),
  };
}

export function resolveCursorContextWindowTokens(
  selection: CursorSdkModelSelection,
  sdkModels: readonly SDKModel[] = [],
): number | undefined {
  let raw = selection.params?.find((param) => param.id === "context")?.value;
  if (raw === undefined) {
    const sdkModel = findCursorSdkModel(sdkModels, selection.id);
    if (sdkModel !== undefined) {
      raw = findDefaultVariantParameterValue(sdkModel, "context");
    }
  }
  const match = /^(\d+)([km])$/i.exec(raw?.trim() ?? "");
  if (match === null) {
    return undefined;
  }
  const multiplier = match[2]?.toLowerCase() === "m" ? 1_000_000 : 1_000;
  const tokens = Number(match[1]) * multiplier;
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}
