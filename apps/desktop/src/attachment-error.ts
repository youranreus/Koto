const expiredAttachment = "附件已失效或过期，请重新添加后再发送。";
export function attachmentError(error: unknown) {
  if (!(error instanceof Error)) return;
  if ("code" in error && (error.code === "ENOSPC" || error.code === "EDQUOT"))
    return "可用空间不足，请清理空间后重试。";
  if ("code" in error && error.code === "ENOENT") return "附件副本已失效，请重新添加后再发送。";
  const details = "details" in error ? error.details : undefined;
  if (
    details &&
    typeof details === "object" &&
    "reason" in details &&
    (details.reason === "attachment_expired" || details.reason === "attachment_not_found")
  )
    return expiredAttachment;
  switch (error.message) {
    case "unresolved_failure":
      return "请先重试或删除之前发送失败的消息。";
    case "wrong_draft_target":
    case "selection_changed":
      return "草稿已更改，请检查附件和引用后再发送。";
    case "invalid_attachment_size":
      return "请添加非空文件，每个附件不能超过 10 MiB。";
    case "too_many_attachments":
      return "每条消息最多添加 5 个附件。";
    case "single_attachment":
      return "一次只能添加一个文件。";
    case "invalid_reference":
      return "无法引用这条消息，请重新选择。";
    case "missing_attachment":
    case "attachment_changed":
    case "invalid_upload_response":
      return expiredAttachment;
    case "wrong_draft":
    case "wrong_failed_target":
      return "当前会话或草稿已更改，请重新确认。";
  }
}
