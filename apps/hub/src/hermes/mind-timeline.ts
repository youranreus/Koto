import type { MindMessage } from "@koto/protocol";
import { visibleMindText } from "./questions.ts";

// Hermes numbers text segments by the number of sealed interim replies.
// A tool never seals a segment. Its first notification reserves a separate row.
export class MindTimeline {
  get visibleRows() {
    return this.rows.map((row) =>
      row.role === "assistant" && row.status === "streaming"
        ? { ...row, text: visibleMindText(row.text) }
        : row,
    );
  }
  readonly sessionId: string;
  readonly turnId: string;
  readonly rows: MindMessage[];
  constructor(sessionId: string, turnId: string, rows: MindMessage[] = []) {
    this.sessionId = sessionId;
    this.turnId = turnId;
    this.rows = rows;
    for (const row of rows)
      if (row.role === "assistant" && !row.questionRequest) {
        this.segment =
          Number(row.messageId.split(":").at(-1)) + (row.status === "complete" ? 1 : 0);
      }
  }
  private segment = 0;
  private put(
    key: string,
    now: string,
    fields: Pick<MindMessage, "role" | "text"> & Partial<MindMessage>,
  ) {
    const messageId = `${this.turnId}:${key}`;
    const index = this.rows.findIndex((m) => m.messageId === messageId);
    const row: MindMessage = {
      ...fields,
      messageId,
      sessionId: this.sessionId,
      turnId: this.turnId,
      createdAt: this.rows[index]?.createdAt ?? now,
    };
    if (index < 0) this.rows.push(row);
    else this.rows[index] = row;
  }
  delta(now: string, delta: string, segment = this.segment, offset?: number) {
    if (segment < this.segment) return;
    this.segment = segment;
    const key = `text:${segment}`;
    const previous = this.rows.find((m) => m.messageId === `${this.turnId}:${key}`)?.text ?? "";
    if (offset !== undefined && offset !== previous.length) return;
    this.put(key, now, { role: "assistant", text: previous + delta, status: "streaming" });
  }
  interim(now: string, text: string, segment = this.segment) {
    this.put(`text:${segment}`, now, { role: "assistant", text, status: "complete" });
    this.segment = Math.max(this.segment, segment + 1);
  }
  tool(now: string, toolCallId: string, toolName: string, text: string, complete: boolean) {
    this.put(`tool:${toolCallId}`, now, {
      role: "tool",
      toolName,
      toolCallId,
      text,
      status: complete ? "complete" : "streaming",
    });
  }
  finish(message: MindMessage) {
    const key = `text:${this.segment}`;
    const previous = this.rows.find((m) => m.messageId === `${this.turnId}:${key}`);
    const terminalIssue =
      message.status === "error" ||
      message.status === "interrupted" ||
      message.status === "unknown_outcome";
    if (message.questionRequest || message.text || previous || !this.rows.length || terminalIssue)
      this.put(key, message.createdAt, {
        ...message,
        text: message.questionRequest ? message.text : message.text || previous?.text || "",
      });
    for (const row of this.rows) if (row.status === "streaming") row.status = message.status;
    return this.rows;
  }
}
