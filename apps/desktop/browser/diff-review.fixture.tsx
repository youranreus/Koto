import { createRoot } from "react-dom/client";
import "../src/app.css";

import type { SessionDiffSummaryResult } from "@koto/protocol";
import { useState } from "react";
import { DiffReview, InlineDiff, type ReviewState } from "../src/diff-review.tsx";

const patch =
  "diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1,2 @@\n-before\n+after\n+next\n";

function longPatch() {
  const rows = Array.from(
    { length: 24000 },
    (_, n) => `+${String(n + 1).padStart(6, "0")} ${"x".repeat(94)}`,
  );
  return (
    "diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1,24000 @@\n-before\n" +
    rows.join("\n") +
    "\n"
  );
}
function App() {
  const [revision, update] = useState(1);
  const [key, reopen] = useState(0);
  const [state, save] = useState<ReviewState>(() => {
    const saved = sessionStorage.getItem("review");
    return saved ? JSON.parse(saved) : undefined;
  });
  const [quote, setQuote] = useState("");
  const summary: SessionDiffSummaryResult = {
    sessionId: "one",
    cwd: "/test",
    isGitRepository: true,
    branch: "main",
    workspaceVersion: `git-review-v2:${"a".repeat(64)}`,
    diffHash: location.hash === "#unknown" ? "unavailable" : String(revision),
    totalAdditions: 2,
    totalDeletions: 1,
    stagedCount: 1,
    unstagedCount: 1,
    generatedAt: "2026-12-15T12:00:00Z",
    files: (location.hash === "#scroll"
      ? ["src/a.txt", "src/b.txt"]
      : location.hash === "#search"
        ? ["src/a.txt", "bad", "src/b.txt"]
        : ["src/a.txt", "bad"]
    ).map((path, n) => ({
      path,
      status: "modified",
      additions: 2,
      deletions: 1,
      unstaged: n === 0,
      previousPath: "src/old.txt",
      staged: n === 0,
      untracked: false,
      diffHash: location.hash === "#unknown" ? "unavailable" : String(revision),
      stagedHash: "S",
      unstagedHash: "U",
    })),
  };
  return (
    <>
      <InlineDiff
        path="src/a.txt"
        patch={patch
          .replaceAll("a/src/a.txt", "a/src/old.txt")
          .replace(
            "--- a/",
            "similarity index 75%\nrename from src/old.txt\nrename to src/a.txt\n--- a/",
          )}
        onQuote={(...args) => setQuote(JSON.stringify(args))}
      />
      <button type="button" onClick={() => update(revision + 1)}>
        更新文件
      </button>
      <button type="button" onClick={() => reopen(key + 1)}>
        重新打开
      </button>
      <output>{quote}</output>
      <div style={{ height: 520 }}>
        <DiffReview
          key={key}
          summary={summary}
          state={state}
          onState={(next) => {
            save(next);
            sessionStorage.setItem("review", JSON.stringify(next));
          }}
          onQuote={(p, s, e, t) => setQuote(JSON.stringify([p, s, e, t]))}
          validate={async () => {
            if (sessionStorage.getItem("revoked")) throw Error("revoked");
          }}
          load={async (path, scope, context) => {
            if (path === "bad" && location.hash !== "#truncated") throw Error("offline");
            const name = path + scope + context;
            sessionStorage.setItem(name, String(Number(sessionStorage.getItem(name)) + 1));
            const current =
              location.hash === "#large" ||
              location.hash === "#unknown" ||
              (location.hash === "#scroll" && path === "src/a.txt")
                ? longPatch()
                : path === "src/b.txt"
                  ? patch.replace("after", "b-only").replace("next", "b-only again")
                  : patch;
            return {
              sessionId: summary.sessionId,
              path,
              scope,
              patch: current,
              ...(context
                ? { contextPatch: current.replace("@@ -1 +1,2 @@", "@@ -1,2 +1,3 @@\n context") }
                : {}),
              diffHash: scope === "all" ? summary.diffHash : scope === "staged" ? "S" : "U",
              byteLength: current.length,
              truncated: path === "bad",
              isBinary: false,
              generatedAt: summary.generatedAt,
            };
          }}
        />
      </div>
    </>
  );
}
const main = document.querySelector("main");
if (main) createRoot(main).render(<App />);
