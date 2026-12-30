import { type MindDelivery, mindDeliveryReceiptSchema, mindDeliverySchema } from "@koto/protocol";
import WebSocket from "ws";
import { confirmedBinding } from "./connection.ts";

export function deliver(url: string, request: MindDelivery) {
  const ws = new WebSocket(url, { handshakeTimeout: 5000, maxPayload: 4096 });
  const result = Promise.withResolvers<
    ReturnType<typeof mindDeliveryReceiptSchema.parse> | { status: "unavailable" | "denied" }
  >();
  const timeout = setTimeout(() => ws.terminate(), 10000);
  ws.on("open", () => ws.send(JSON.stringify(request)));
  ws.on("error", () => ws.terminate());
  ws.on("message", (data) => {
    try {
      const receipt = mindDeliveryReceiptSchema.parse(JSON.parse(data.toString()));
      if (
        receipt.bindingId === request.bindingId &&
        receipt.sessionId === request.sessionId &&
        receipt.key === request.key
      )
        result.resolve(receipt);
    } catch {
      // An unrecognized response cannot prove whether the write committed.
    }
    ws.terminate();
  });
  ws.on("close", (code) => {
    clearTimeout(timeout);
    result.resolve({ status: code === 4401 ? "denied" : "unavailable" });
  });
  return result.promise;
}

export async function deliverFromStdin(sessionId: string | undefined, key: string | undefined) {
  const binding = confirmedBinding();
  if (!binding || binding.sessionId !== sessionId) return { status: "denied" };
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 64000) return { status: "invalid" };
    chunks.push(chunk);
  }
  const parsed = mindDeliverySchema.safeParse({
    type: "deliver",
    bindingId: binding.bindingId,
    sessionId,
    key,
    token: binding.token,
    text: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
  });
  if (!parsed.success) return { status: "invalid" };
  return deliver(binding.url, parsed.data);
}
