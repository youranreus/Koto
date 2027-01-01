export interface HtmlSnapshotRef {
  snapshotId: string;
  title: string;
  height?: number | undefined;
}

export function snapshotRef(value: unknown): HtmlSnapshotRef | undefined {
  if (!value || typeof value !== "object") return;
  const { snapshotId, title, height } = value as Record<string, unknown>;
  if (
    typeof snapshotId !== "string" ||
    !/^[0-9a-f]{64}$/.test(snapshotId) ||
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 256
  )
    return;
  return {
    snapshotId,
    title,
    ...(typeof height === "number" && Number.isSafeInteger(height) && height > 0 ? { height } : {}),
  };
}
