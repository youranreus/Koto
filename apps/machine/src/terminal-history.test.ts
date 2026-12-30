import { expect, it } from "vitest";
import { TerminalArchive, TerminalHistory } from "./terminal-history.ts";

it("keeps alternate screens live only and excludes output produced with saving disabled", async () => {
  const db = new TerminalArchive(":memory:");
  const session = new TerminalHistory(
    db.worker(),
    80,
    24,
    "/",
    undefined,
    (s) => db.save("key", "session", s),
    () => {},
  );
  try {
    session.write(Buffer.from("normal\x1b[?1049hfull-screen"));
    expect((await session.snapshot(true)).data).toContain("full-screen");
    expect((await session.snapshot(false)).data).not.toContain("full-screen");
    session.write(Buffer.from("\x1b[?1049l"));
    session.setSaving(false);
    session.write(Buffer.from("private-text"));
    session.setSaving(true);
    session.write(Buffer.from("visible-again"));
    await session.finish();
    expect(db.read("key")?.data).toContain("visible-again");
    expect(db.read("key")?.data).not.toContain("private-text");
  } finally {
    db.close();
  }
});
