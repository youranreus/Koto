import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Keep the user's question off the command line and outside the project workspace.
export async function runTitleCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  prompt: string,
  signal: AbortSignal,
): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "koto-title-"));
  try {
    signal.throwIfAborted();
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(
        command,
        args,
        { cwd, env, signal, maxBuffer: 256 * 1024 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
      child.stdin?.on("error", reject);
      child.stdin?.end(prompt);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
