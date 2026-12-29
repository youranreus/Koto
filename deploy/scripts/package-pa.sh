#!/usr/bin/env bash
# Package the committed connector, including its local workspace dependencies.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
version=$(git show HEAD:apps/pa/package.json | node -p 'JSON.parse(require("fs").readFileSync(0)).version')
name="koto-pa-$version"
out=".koto-dev/releases/hub-v$version"
mkdir -p "$out"
git archive --format=tar.gz --prefix="$name/" -o "$out/$name.tar.gz" HEAD -- \
  package.json pnpm-workspace.yaml pnpm-lock.yaml \
  apps/pa/README.md apps/pa/package.json apps/pa/src \
  packages/{protocol,transport}/{package.json,src} ':(exclude)**/*.test.ts'
cd "$out"
shasum -a 256 "$name.tar.gz" > "$name.tar.gz.sha256"
shasum -a 256 -c "$name.tar.gz.sha256"
