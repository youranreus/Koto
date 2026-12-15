import { randomUUID } from "node:crypto";

export class TerminalOutput {
  private readonly pending = new Map<string, () => void>();
  send(publish: (token: string) => void) {
    return new Promise<void>((resolve) => {
      const token = randomUUID();
      this.pending.set(token, resolve);
      try {
        publish(token);
      } catch {
        this.consumed(token);
      }
    });
  }
  consumed(token: unknown) {
    if (typeof token !== "string") return;
    this.pending.get(token)?.();
    this.pending.delete(token);
  }
  reset() {
    for (const done of this.pending.values()) done();
    this.pending.clear();
  }
}
