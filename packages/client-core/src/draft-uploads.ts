import type { AttachmentRef, AttachmentVault } from "./attachments.ts";
import { pasteUploadId } from "./paste-upload-id.ts";
import { uploadPastes } from "./pastes.ts";
import type { LocalConnection } from "./types.ts";

type Upload = {
  text?: string | undefined;
  status: "uploading" | "ready" | "failed";
  receipt?: string;
  expiresAt?: number;
  controller: AbortController;
};
export class DraftUploads {
  private jobs = new Map<string, Upload>();
  private connection: LocalConnection | undefined;
  private active = 0;
  private limit = 3;
  clear() {
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
    this.connection = undefined;
  }
  retry(id: string) {
    if (this.jobs.get(id)?.status === "failed") this.jobs.delete(id);
  }
  sync(
    connection: LocalConnection | undefined,
    vault: AttachmentVault | undefined,
    files: readonly AttachmentRef[],
    texts: readonly string[],
    notify: () => void,
  ) {
    if (connection !== this.connection) {
      this.clear();
      this.connection = connection;
    }
    if (!connection?.preupload) return;
    const items = [
      ...files,
      ...texts.map((text, index) => ({ text, id: pasteUploadId(index), index })),
    ];
    const current = new Map(items.map((item) => [item.id, "text" in item ? item.text : undefined]));
    for (const [key, job] of this.jobs) {
      if (
        !current.has(key) ||
        current.get(key) !== job.text ||
        (job.expiresAt ?? Infinity) <= Date.now()
      ) {
        job.controller.abort();
        this.jobs.delete(key);
      }
    }
    for (const file of items) {
      if (this.active >= this.limit || this.jobs.has(file.id)) continue;
      const job: Upload = {
        text: current.get(file.id),
        status: "uploading",
        controller: new AbortController(),
      };
      this.jobs.set(file.id, job);
      this.active++;
      const start = performance.now();
      const valid = () => this.jobs.get(file.id) === job && this.connection === connection;
      const expires = (at: number) => {
        job.expiresAt = at;
      };
      const pending =
        "text" in file
          ? uploadPastes(connection, [file.text], valid, file.index, job.controller.signal, expires)
          : (vault?.upload(connection, [file], valid, [], job.controller.signal, expires) ??
            Promise.reject(Error("missing_vault")));
      void pending
        .then(
          (ids) => {
            if (!valid() || !ids[0]) return;
            job.receipt = ids[0];
            job.status = "ready";
            const elapsed = performance.now() - start;
            if (elapsed > 2000) this.limit = Math.max(1, this.limit - 1);
            else if (elapsed < 250) this.limit = Math.min(3, this.limit + 1);
          },
          () => {
            job.status = "failed";
          },
        )
        .finally(() => {
          this.active--;
          notify();
        });
    }
  }
  statuses(
    files: readonly AttachmentRef[],
    texts: readonly string[],
  ): Record<string, Upload["status"]> {
    if (!this.connection?.preupload) return {};
    return Object.fromEntries(
      [...files.map((f) => f.id), ...texts.map((_, i) => pasteUploadId(i))].map((id) => [
        id,
        this.jobs.get(id)?.status ?? "uploading",
      ]),
    );
  }
  pasted(connection: LocalConnection, texts: readonly string[]) {
    return texts.map((text, index) => {
      const job = this.jobs.get(pasteUploadId(index));
      if (
        this.connection !== connection ||
        (job?.expiresAt ?? Infinity) <= Date.now() ||
        !job?.receipt ||
        job.text !== text
      )
        throw Error("attachments_not_ready");
      return job.receipt;
    });
  }
  receipts(connection: LocalConnection, files: readonly AttachmentRef[]) {
    const ids = files.map(({ id }) => {
      const job = this.jobs.get(id);
      if (
        this.connection !== connection ||
        (job?.expiresAt ?? Infinity) <= Date.now() ||
        !job?.receipt
      )
        throw Error("attachments_not_ready");
      return job.receipt;
    });
    if (new Set(ids).size !== ids.length) throw Error("invalid_upload_response");
    return ids;
  }
}
