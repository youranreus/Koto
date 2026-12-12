#!/usr/bin/env bash
# =============================================================================
# Koto Machine Standalone User-Space Uninstaller
# Stops & unregisters the standalone service while preserving ~/.koto/userdata/
# unless --purge-userdata is explicitly passed.
# =============================================================================

set -euo pipefail

KOTO_HOME="${KOTO_HOME:-${HOME}/.koto}"
PURGE_USERDATA=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --koto-home)
      KOTO_HOME="$2"
      shift 2
      ;;
    --purge-userdata)
      PURGE_USERDATA=1
      shift
      ;;
    -h|--help)
      echo "Usage: uninstall.sh [--koto-home <dir>] [--purge-userdata]"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

OS_NAME="$(uname -s)"
if [[ "${OS_NAME}" == "Darwin" ]]; then
  PLIST_PATH="${HOME}/Library/LaunchAgents/dev.koto.machine.service.plist"
  if [[ -f "${PLIST_PATH}" ]]; then
    launchctl bootout "gui/$(id -u)" "${PLIST_PATH}" 2>/dev/null || true
    rm -f "${PLIST_PATH}"
  fi
elif [[ "${OS_NAME}" == "Linux" ]]; then
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  systemctl --user disable --now koto-machine.service 2>/dev/null || true
  rm -f "${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/koto-machine.service"
  systemctl --user daemon-reload 2>/dev/null || true
fi

rm -f "${HOME}/.local/bin/koto-machine" "${KOTO_HOME}/bin/koto-machine"
rm -rf "${KOTO_HOME}/runtime"

if [[ "${PURGE_USERDATA}" -eq 1 ]]; then
  rm -rf "${KOTO_HOME}/userdata"
  echo "✅ Uninstalled koto-machine and purged ${KOTO_HOME}/userdata"
else
  echo "✅ Uninstalled koto-machine service (preserved ${KOTO_HOME}/userdata)"
fi
