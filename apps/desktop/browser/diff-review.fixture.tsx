import { createRoot } from "react-dom/client";
import "../src/app.css";

import type { SessionDiffSummaryResult } from "@koto/protocol";
import { useState } from "react";
import { DiffReview, InlineDiff, type ReviewState } from "../src/diff-review.tsx";
import { codeQuote } from "../src/file-panel.tsx";

const patch =
  "diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1,2 @@\n-before\n+after\n+next\n";

const multiHunkPatch = [
  "diff --git a/src/a.txt b/src/a.txt",
  "--- a/src/a.txt",
  "+++ b/src/a.txt",
  "@@ -1,3 +1,4 @@",
  " line-1",
  "-old-line-2",
  "+new-line-2",
  "+new-line-3",
  " line-4",
  "@@ -20,3 +21,3 @@",
  " line-20",
  "-old-line-21",
  "+new-line-21",
  " line-22",
  "",
].join("\n");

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
  const responsive = location.hash === "#responsive";
  const [revision, update] = useState(1);
  const [key, reopen] = useState(0);
  const [baseRef, setBaseRef] = useState("");
  const [width, setWidth] = useState(960);
  const [draft, setDraft] = useState("请帮我看下：");
  const [state, save] = useState<ReviewState>(() => {
    const saved = sessionStorage.getItem("review");
    return saved ? JSON.parse(saved) : undefined;
  });
  const [quote, setQuote] = useState("");
  const summary: SessionDiffSummaryResult = {
    sessionId: "one",
    cwd: "/test",
    isGitRepository: true,
    branch: "feature/review",
    ...(baseRef ? { baseRef } : {}),
    branchRefs: ["main", "origin/main"],
    workspaceVersion: `git-review-v2:${"a".repeat(64)}`,
    diffHash: location.hash === "#unknown" ? "unavailable" : String(revision),
    totalAdditions: 3,
    totalDeletions: 2,
    stagedCount: 1,
    unstagedCount: 2,
    generatedAt: "2026-12-15T12:00:00Z",
    files: (location.hash === "#scroll" || responsive
      ? ["src/a.txt", "src/b.txt"]
      : location.hash === "#search"
        ? ["src/a.txt", "bad", "src/b.txt"]
        : ["src/a.txt", "bad"]
    ).map((path, n) => ({
      path,
      status: "modified",
      additions: 2,
      deletions: 1,
      unstaged: responsive ? true : n === 0,
      previousPath: "src/old.txt",
      staged: n === 0,
      untracked: false,
      actionVersion: "v1",
      diffHash: location.hash === "#unknown" ? "unavailable" : String(revision),
      stagedHash: "S",
      unstagedHash: "U",
    })),
  };
  return (
    <>
      {!responsive && (
        <InlineDiff
          path="src/a.txt"
          patch={patch
            .replaceAll("a/src/a.txt", "a/src/old.txt")
            .replace(
              "--- a/",
              "similarity index 75%\nrename from src/old.txt\nrename to src/a.txt\n--- a/",
            )}
          onQuote={(p, s, e, t) => setQuote(JSON.stringify([p, s, e, t]))}
        />
      )}
      {responsive && (
        <div data-width-controls>
          {[340, 479, 480, 619, 620, 719, 720, 960].map((w) => (
            <button key={w} type="button" onClick={() => setWidth(w)}>
              w:{w}
            </button>
          ))}
        </div>
      )}
      <button type="button" onClick={() => update(revision + 1)}>
        更新文件
      </button>
      <button type="button" onClick={() => reopen(key + 1)}>
        重新打开
      </button>
      <output>{quote}</output>
      {responsive && <textarea aria-label="草稿" value={draft} readOnly />}
      <div data-panel-frame style={{ height: 520, width: responsive ? width : "100%" }}>
        <DiffReview
          key={key}
          summary={summary}
          state={state}
          onState={(next) => {
            save(next);
            sessionStorage.setItem("review", JSON.stringify(next));
          }}
          onQuote={(p, s, e, t, side) => {
            setQuote(JSON.stringify([p, s, e, t]));
            if (responsive) {
              const formatted = codeQuote(p, s, e, t, side);
              setDraft((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${formatted}` : formatted));
            }
          }}
          onOpen={() => {}}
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
                : responsive && path === "src/a.txt"
                  ? multiHunkPatch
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
          {...(responsive
            ? {
                onSelectBaseRef: (ref: string) => setBaseRef(ref),
                onRefresh: () => update((r) => r + 1),
                commitAllowed: !baseRef,
                onCommit: () => {},
                actions: (file) =>
                  !baseRef && (
                    <>
                      {file.staged && (
                        <button type="button" aria-label="取消暂存">
                          取消暂存
                        </button>
                      )}
                      {file.unstaged && (
                        <button type="button" aria-label="暂存">
                          暂存
                        </button>
                      )}
                      <button type="button" aria-label="丢弃更改…">
                        丢弃更改…
                      </button>
                    </>
                  ),
              }
            : {})}
        />
      </div>
    </>
  );
}
const main = document.querySelector("main");
if (main) createRoot(main).render(<App />);
