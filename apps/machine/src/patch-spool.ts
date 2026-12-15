import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DIFF_CHUNK_BYTES } from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

// A selected file can produce a diff larger than the legacy preview, Node's
// string limit, or the transport frame. Git writes directly into a private,
// unlinked file. Its content disappears on close, including a process crash.
export class PatchSpool {
  private readonly fd: number;
  constructor() {
    const path = join(tmpdir(), `koto-patch-${randomUUID()}`);
    this.fd = openSync(path, "wx+", 0o600);
    try {
      unlinkSync(path);
    } catch (error) {
      closeSync(this.fd);
      unlinkSync(path);
      throw error;
    }
  }

  append(
    cwd: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    timeout: number,
    allowed?: readonly number[],
  ) {
    return new Promise<{ stdout: string }>((resolve, reject) => {
      const child = spawn("git", args, {
        cwd,
        env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1" },
        stdio: ["ignore", this.fd, "ignore"],
        timeout,
      });
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === 0 || (code !== null && allowed?.includes(code))) resolve({ stdout: "" });
        else
          reject(
            new KotoTransportError(
              createKotoError("internal_error", "Git diff unavailable", false),
            ),
          );
      });
    });
  }
  get size() {
    return fstatSync(this.fd).size;
  }
  read(offset: number) {
    const length = Math.min(this.size - offset, DIFF_CHUNK_BYTES);
    const bytes = Buffer.allocUnsafe(length);
    let pos = 0;
    while (pos < length) {
      const n = readSync(this.fd, bytes, pos, length - pos, offset + pos);
      if (!n) throw Error("Incomplete diff");
      pos += n;
    }
    return bytes;
  }
  close() {
    closeSync(this.fd);
  }
}
