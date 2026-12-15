import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

// Hooks can stage files or even switch branches inside git commit. Check the
// proposed update while Git holds the ref locks. Never install hooks into the
// user's checkout. Forward existing hooks at their real paths (some use $0).
const forward = `#!/bin/sh
hook="$KOTO_ORIGINAL_HOOKS/\${0##*/}"
if [ -x "$hook" ]; then exec "$hook" "$@"; fi
`;

const transaction = `#!/bin/sh
original="$KOTO_ORIGINAL_HOOKS/reference-transaction"
if [ "$1" != prepared ]; then
  if [ -x "$original" ]; then exec "$original" "$@"; fi
  exit 0
fi

updates=$(cat) || exit 1
if [ -x "$original" ]; then
  printf '%s\\n' "$updates" | "$original" "$@" || exit $?
fi
stale() {
  touch "$KOTO_GUARD/stale"
  exit 1
}
while read -r old new ref; do
  case "$ref" in
    HEAD|refs/heads/*)
      [ "$ref" = HEAD ] || [ "$ref" = "$KOTO_REF" ] || stale
      [ "$old" = "$KOTO_PARENT" ] || stale
      [ "$(git symbolic-ref HEAD)" = "$KOTO_REF" ] || stale
      [ "$(git --no-replace-objects show --no-show-signature -s --format=%T:%P "$new")" = "$KOTO_COMMIT" ] || stale
      printf '%s' "$new" > "$KOTO_GUARD/sha" || exit 1
      ;;
  esac
done <<UPDATES
$updates
UPDATES
`;

export async function withCommitGuard<T>(
  original: string,
  branch: string,
  tree: string,
  parent: string | undefined,
  commit: (hooksPath: string, env: NodeJS.ProcessEnv) => Promise<T>,
) {
  const dir = await mkdtemp(resolve(tmpdir(), "koto-commit-"));
  try {
    const hooks = await readdir(original).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      return [];
    });
    for (const name of hooks) {
      if (name === "reference-transaction" || !/^[a-z]+(?:-[a-z]+)+$/.test(name)) continue;
      await writeFile(resolve(dir, name), forward, { mode: 0o700 });
    }
    await writeFile(resolve(dir, "reference-transaction"), transaction, { mode: 0o700 });
    const result = await commit(dir, {
      KOTO_GUARD: dir,
      KOTO_ORIGINAL_HOOKS: original,
      KOTO_REF: `refs/heads/${branch}`,
      KOTO_PARENT: parent ?? "0".repeat(tree.length),
      KOTO_COMMIT: `${tree}:${parent ?? ""}`,
    });
    const read = (name: string) =>
      readFile(resolve(dir, name), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
    return { result, stale: (await read("stale")) !== undefined, sha: await read("sha") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
