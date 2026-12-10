/**
 * Unrefs a Node.js timer handle when available so internal transport timers
 * (close grace periods, handshake timeouts, heartbeat intervals) never keep
 * the event loop alive on shutdown.
 */
export function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    const candidate = timer as { unref?: () => void };
    if (typeof candidate.unref === "function") {
      candidate.unref();
    }
  }
}
