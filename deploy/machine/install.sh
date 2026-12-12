#!/usr/bin/env bash
# =============================================================================
# Koto Machine Standalone User-Space Installer (macOS launchd / Linux systemd --user)
# Zero-sudo install into ~/.koto/ sharing ~/.koto/userdata/ with KotoMac.
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KOTO_HOME="${KOTO_HOME:-${HOME}/.koto}"
PAYLOAD_DIR=""
START_SERVICE=1

usage() {
  cat <<'EOF'
Usage: install.sh --payload-dir <dir> [options]

Options:
  --payload-dir <dir>   Path to self-contained koto-machine payload built by build-machine-payload.sh (required)
  --koto-home <dir>     Override ~/.koto base directory (default: $KOTO_HOME or ~/.koto)
  --no-start            Install files and service definition without starting the service
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --payload-dir)
      PAYLOAD_DIR="$2"
      shift 2
      ;;
    --koto-home)
      KOTO_HOME="$2"
      shift 2
      ;;
    --no-start)
      START_SERVICE=0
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

if [[ -z "${PAYLOAD_DIR}" || ! -x "${PAYLOAD_DIR}/bin/koto-machine" ]]; then
  echo "ERROR: Valid --payload-dir containing bin/koto-machine is required." >&2
  usage >&2
  exit 1
fi

VERSION="$(python3 - "${PAYLOAD_DIR}/manifest.json" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as f:
        print(json.load(f).get("version", "1.0.0"))
except Exception:
    print("1.0.0")
PY
)"

mkdir -p "${KOTO_HOME}/bin" "${KOTO_HOME}/runtime/versions" "${KOTO_HOME}/logs" "${KOTO_HOME}/userdata" "${HOME}/.local/bin"
chmod 0700 "${KOTO_HOME}/userdata"

VERSION_DIR="${KOTO_HOME}/runtime/versions/${VERSION}"
rm -rf "${VERSION_DIR}"
cp -R "${PAYLOAD_DIR}" "${VERSION_DIR}"
ln -sfn "${VERSION_DIR}" "${KOTO_HOME}/runtime/current"
ln -sfn "${KOTO_HOME}/runtime/current/bin/koto-machine" "${KOTO_HOME}/bin/koto-machine"
ln -sfn "${KOTO_HOME}/bin/koto-machine" "${HOME}/.local/bin/koto-machine"

if [[ ! -f "${KOTO_HOME}/service.env" ]]; then
  cat > "${KOTO_HOME}/service.env" <<'EOF'
# Optional environment overrides for koto-machine (e.g. HTTP_PROXY, HTTPS_PROXY, NO_PROXY)
EOF
  chmod 0600 "${KOTO_HOME}/service.env"
fi

OS_NAME="$(uname -s)"
if [[ "${OS_NAME}" == "Darwin" ]]; then
  LAUNCH_AGENTS_DIR="${HOME}/Library/LaunchAgents"
  PLIST_PATH="${LAUNCH_AGENTS_DIR}/dev.koto.machine.service.plist"
  mkdir -p "${LAUNCH_AGENTS_DIR}"
  python3 - "${SCRIPT_DIR}/dev.koto.machine.service.plist.template" "${PLIST_PATH}" "${KOTO_HOME}/bin/koto-machine" "${KOTO_HOME}" <<'PY'
import sys
src, dst, koto_bin, koto_home = sys.argv[1:5]
text = open(src, encoding="utf-8").read()
text = text.replace("__KOTO_BIN__", koto_bin).replace("__KOTO_HOME__", koto_home)
open(dst, "w", encoding="utf-8").write(text)
PY
  plutil -lint "${PLIST_PATH}" >/dev/null
  if [[ "${START_SERVICE}" -eq 1 ]]; then
    UID_NUM="$(id -u)"
    launchctl bootout "gui/${UID_NUM}" "${PLIST_PATH}" 2>/dev/null || true
    launchctl bootstrap "gui/${UID_NUM}" "${PLIST_PATH}"
  fi
  echo "✅ Installed standalone koto-machine v${VERSION} LaunchAgent at ${PLIST_PATH}"
elif [[ "${OS_NAME}" == "Linux" ]]; then
  SYSTEMD_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
  UNIT_PATH="${SYSTEMD_DIR}/koto-machine.service"
  mkdir -p "${SYSTEMD_DIR}"
  python3 - "${SCRIPT_DIR}/koto-machine.service.template" "${UNIT_PATH}" "${KOTO_HOME}/bin/koto-machine" "${KOTO_HOME}" <<'PY'
import sys
src, dst, koto_bin, koto_home = sys.argv[1:5]
text = open(src, encoding="utf-8").read()
text = text.replace("__KOTO_BIN__", koto_bin).replace("__KOTO_HOME__", koto_home)
open(dst, "w", encoding="utf-8").write(text)
PY
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  if [[ "${START_SERVICE}" -eq 1 ]]; then
    systemctl --user daemon-reload
    systemctl --user enable --now koto-machine.service
    if command -v loginctl >/dev/null 2>&1; then
      loginctl enable-linger "$(id -un)" 2>/dev/null || true
    fi
  fi
  echo "✅ Installed standalone koto-machine v${VERSION} systemd user unit at ${UNIT_PATH}"
else
  echo "ERROR: Unsupported OS: ${OS_NAME}" >&2
  exit 1
fi
