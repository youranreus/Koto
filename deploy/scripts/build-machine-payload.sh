#!/usr/bin/env bash
# =============================================================================
# Koto Machine Self-Contained Release Payload Builder
# Produces a relocatable directory containing:
#   - bin/node               (private Node.js 26 Active LTS runtime)
#   - bin/koto-machine       (CLI wrapper for ~/.local/bin symlink & standalone CLI)
#   - koto-machine-launcher  (SMAppService.agent BundleProgram entrypoint, managedBy=app)
#   - app/                   (production @koto/machine + workspace dependencies)
#   - manifest.json          (build metadata)
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

OUTPUT_DIR=""
NODE_BIN=""
VERSION="1.0.0"
ALLOW_NODE_MISMATCH=0

usage() {
  cat <<'EOF'
Usage: build-machine-payload.sh --output-dir <dir> [options]

Options:
  --output-dir <dir>             Destination directory for the self-contained payload (required)
  --node-bin <path>              Path to Node.js 26 binary to embed (default: active `node`)
  --version <ver>                Koto Machine version string (default: 1.0.0)
  --allow-node-version-mismatch  Allow embedding a Node.js binary older than v26 (dev/test only)
  -h, --help                     Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --output-dir)
      OUTPUT_DIR="$2"
      shift 2
      ;;
    --node-bin)
      NODE_BIN="$2"
      shift 2
      ;;
    --version)
      VERSION="$2"
      shift 2
      ;;
    --allow-node-version-mismatch)
      ALLOW_NODE_MISMATCH=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "${OUTPUT_DIR}" ]]; then
  echo "ERROR: --output-dir is required." >&2
  usage >&2
  exit 1
fi

if [[ -z "${NODE_BIN}" ]]; then
  NODE_BIN="$(command -v node || true)"
fi
if [[ -z "${NODE_BIN}" || ! -x "${NODE_BIN}" ]]; then
  echo "ERROR: Node.js binary not found or not executable: ${NODE_BIN:-<empty>}" >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "ERROR: pnpm is required to assemble the @koto/machine production payload." >&2
  exit 1
fi

NODE_BIN_REAL="$(python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "${NODE_BIN}")"
NODE_VERSION="$("${NODE_BIN_REAL}" -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
if [[ "${NODE_MAJOR}" -lt 26 && "${ALLOW_NODE_MISMATCH}" -ne 1 ]]; then
  echo "ERROR: Expected Node.js >= 26.0.0 for koto-machine payload, got v${NODE_VERSION} (${NODE_BIN_REAL})." >&2
  echo "Pass --node-bin /path/to/node26 (or --allow-node-version-mismatch for local testing)." >&2
  exit 1
fi

STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/koto-machine-payload.XXXXXX")"
cleanup() {
  rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

mkdir -p "${STAGING_DIR}/bin" "${STAGING_DIR}/app"

echo "==> Embedding Node.js v${NODE_VERSION} from ${NODE_BIN_REAL}..."
cp "${NODE_BIN_REAL}" "${STAGING_DIR}/bin/node"
chmod 0755 "${STAGING_DIR}/bin/node"

echo "==> Installing @koto/machine production workspace..."
cp "${REPO_ROOT}/package.json" \
   "${REPO_ROOT}/pnpm-lock.yaml" \
   "${REPO_ROOT}/pnpm-workspace.yaml" \
   "${REPO_ROOT}/tsconfig.base.json" \
   "${REPO_ROOT}/tsconfig.json" \
   "${STAGING_DIR}/app/"

mkdir -p \
  "${STAGING_DIR}/app/packages/design-tokens/generated" \
  "${STAGING_DIR}/app/packages/protocol" \
  "${STAGING_DIR}/app/packages/transport" \
  "${STAGING_DIR}/app/packages/diff-web" \
  "${STAGING_DIR}/app/apps/hub" \
  "${STAGING_DIR}/app/apps/machine"

cp "${REPO_ROOT}/packages/design-tokens/package.json" "${STAGING_DIR}/app/packages/design-tokens/"
cp "${REPO_ROOT}/packages/protocol/package.json" "${REPO_ROOT}/packages/protocol/tsconfig.json" "${STAGING_DIR}/app/packages/protocol/"
cp "${REPO_ROOT}/packages/transport/package.json" "${REPO_ROOT}/packages/transport/tsconfig.json" "${STAGING_DIR}/app/packages/transport/"
cp "${REPO_ROOT}/packages/diff-web/package.json" "${STAGING_DIR}/app/packages/diff-web/"
cp "${REPO_ROOT}/apps/hub/package.json" "${STAGING_DIR}/app/apps/hub/"
cp "${REPO_ROOT}/apps/machine/package.json" "${REPO_ROOT}/apps/machine/tsconfig.json" "${STAGING_DIR}/app/apps/machine/"

(
  cd "${STAGING_DIR}/app"
  pnpm install --frozen-lockfile --prod --ignore-scripts --filter @koto/machine...
)

cp "${REPO_ROOT}/packages/design-tokens/generated/tokens.ts" "${STAGING_DIR}/app/packages/design-tokens/generated/"
cp -R "${REPO_ROOT}/packages/protocol/src" "${STAGING_DIR}/app/packages/protocol/src"
cp -R "${REPO_ROOT}/packages/transport/src" "${STAGING_DIR}/app/packages/transport/src"
cp -R "${REPO_ROOT}/apps/machine/src" "${STAGING_DIR}/app/apps/machine/src"

# Resolve from the staged workspace before signing, away from repo dependencies.
(
  cd "${STAGING_DIR}/app/packages/transport"
  "${STAGING_DIR}/bin/node" --input-type=module -e 'import "./src/html-preflight.ts"'
)

# Strip test files from production payload
find "${STAGING_DIR}/app/packages" "${STAGING_DIR}/app/apps" -type f -name "*.test.ts" -delete

echo "==> Generating CLI and SMAppService launchers..."
cat > "${STAGING_DIR}/bin/koto-machine" <<EOF
#!/usr/bin/env bash
set -euo pipefail
SOURCE="\${BASH_SOURCE[0]}"
while [[ -L "\${SOURCE}" ]]; do
  DIR="\$(cd -P "\$(dirname "\${SOURCE}")" && pwd)"
  SOURCE="\$(readlink "\${SOURCE}")"
  [[ "\${SOURCE}" != /* ]] && SOURCE="\${DIR}/\${SOURCE}"
done
BIN_DIR="\$(cd -P "\$(dirname "\${SOURCE}")" && pwd)"
PAYLOAD_ROOT="\$(cd -P "\${BIN_DIR}/.." && pwd)"
export NODE_ENV=production
export KOTO_MACHINE_VERSION="${VERSION}"
export KOTO_MACHINE_EXECUTABLE_PATH="\${BIN_DIR}/koto-machine"
export KOTO_MACHINE_MANAGED_BY="\${KOTO_MACHINE_MANAGED_BY:-cli}"
exec "\${PAYLOAD_ROOT}/bin/node" "\${PAYLOAD_ROOT}/app/apps/machine/src/cli.ts" "\$@"
EOF
chmod 0755 "${STAGING_DIR}/bin/koto-machine"

if [[ "$(uname -s)" == "Darwin" ]] && command -v clang >/dev/null 2>&1; then
  echo "==> Compiling native Mach-O koto-machine-launcher for SMAppService..."
  LAUNCHER_SRC="${STAGING_DIR}/koto-machine-launcher.c"
  cat > "${LAUNCHER_SRC}" <<EOF
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
  char raw_path[PATH_MAX];
  uint32_t size = sizeof(raw_path);
  if (_NSGetExecutablePath(raw_path, &size) != 0) {
    fprintf(stderr, "koto-machine-launcher: executable path too long\n");
    return 1;
  }
  char resolved[PATH_MAX];
  if (realpath(raw_path, resolved) == NULL) {
    perror("koto-machine-launcher: realpath");
    return 1;
  }
  char *slash = strrchr(resolved, '/');
  if (slash == NULL) {
    fprintf(stderr, "koto-machine-launcher: invalid executable path\n");
    return 1;
  }
  *slash = '\0';

  char node_path[PATH_MAX];
  char cli_path[PATH_MAX];
  char self_path[PATH_MAX];
  snprintf(node_path, sizeof(node_path), "%s/bin/node", resolved);
  snprintf(cli_path, sizeof(cli_path), "%s/app/apps/machine/src/cli.ts", resolved);
  snprintf(self_path, sizeof(self_path), "%s/koto-machine-launcher", resolved);

  setenv("NODE_ENV", "production", 1);
  setenv("KOTO_MACHINE_VERSION", "${VERSION}", 1);
  setenv("KOTO_MACHINE_MANAGED_BY", "app", 1);
  setenv("KOTO_MACHINE_EXECUTABLE_PATH", self_path, 1);

  int out_argc = 3 + (argc > 1 ? argc - 1 : 0);
  char **out_argv = calloc((size_t)out_argc + 1, sizeof(char *));
  if (out_argv == NULL) {
    perror("koto-machine-launcher: calloc");
    return 1;
  }
  out_argv[0] = node_path;
  out_argv[1] = cli_path;
  out_argv[2] = "serve";
  for (int i = 1; i < argc; i++) {
    out_argv[2 + i] = argv[i];
  }
  out_argv[out_argc] = NULL;

  execv(node_path, out_argv);
  perror("koto-machine-launcher: execv");
  return 1;
}
EOF
  clang -O2 -Wall -Wextra -o "${STAGING_DIR}/koto-machine-launcher" "${LAUNCHER_SRC}"
  rm -f "${LAUNCHER_SRC}"
else
  cat > "${STAGING_DIR}/koto-machine-launcher" <<EOF
#!/usr/bin/env bash
set -euo pipefail
PAYLOAD_ROOT="\$(cd -P "\$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
export NODE_ENV=production
export KOTO_MACHINE_VERSION="${VERSION}"
export KOTO_MACHINE_MANAGED_BY="app"
export KOTO_MACHINE_EXECUTABLE_PATH="\${PAYLOAD_ROOT}/koto-machine-launcher"
exec "\${PAYLOAD_ROOT}/bin/node" "\${PAYLOAD_ROOT}/app/apps/machine/src/cli.ts" serve "\$@"
EOF
fi
chmod 0755 "${STAGING_DIR}/koto-machine-launcher"

PLATFORM="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"
BUILT_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

cat > "${STAGING_DIR}/manifest.json" <<EOF
{
  "version": "${VERSION}",
  "nodeVersion": "${NODE_VERSION}",
  "platform": "${PLATFORM}",
  "arch": "${ARCH}",
  "builtAt": "${BUILT_AT}"
}
EOF

rm -rf "${OUTPUT_DIR}"
mkdir -p "$(dirname "${OUTPUT_DIR}")"
mv "${STAGING_DIR}" "${OUTPUT_DIR}"

echo "✅ Built self-contained koto-machine payload at ${OUTPUT_DIR}"
