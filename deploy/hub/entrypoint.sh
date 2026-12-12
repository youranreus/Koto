#!/usr/bin/env bash
set -euo pipefail

# Restrict default permissions for all newly created files in /data and /run/koto.
umask 077

HUB_DATA_DIR="${KOTO_HUB_DATA_DIR:-/data/hub}"
HERMES_HOME_DIR="${HERMES_HOME:-/data/hermes}"
HERMES_MANAGED="${HERMES_MANAGED_DIR:-/opt/koto/hermes-managed}"
HERMES_PLUGINS_SRC="${KOTO_HERMES_PLUGINS_DIR:-/opt/koto/hermes-plugins}"
GATEWAY_SOCK="${KOTO_HERMES_GATEWAY_SOCK:-/run/koto/gateway.sock}"
RUN_DIR="$(dirname "${GATEWAY_SOCK}")"

if [ "$(id -u)" -eq 0 ]; then
  echo "ERROR: koto-hub container must run as non-root user koto (UID 10001), not root." >&2
  exit 1
fi

prepare_serve_environment() {
  # 1. Validate read-only managed layer (/opt/koto)
  if [ ! -r "${HERMES_MANAGED}/config.yaml" ]; then
    echo "ERROR: Missing read-only HERMES_MANAGED_DIR baseline at ${HERMES_MANAGED}/config.yaml" >&2
    exit 1
  fi

  if [ ! -r "${HERMES_PLUGINS_SRC}/koto-context/plugin.yaml" ]; then
    echo "ERROR: Missing managed koto-context plugin at ${HERMES_PLUGINS_SRC}/koto-context/plugin.yaml" >&2
    exit 1
  fi

  # 2. Initialize single persistent volume subdirectories (/data/hub & /data/hermes) with 0700
  mkdir -p \
    "${HUB_DATA_DIR}" \
    "${HUB_DATA_DIR}/attachments" \
    "${HUB_DATA_DIR}/audit" \
    "${HERMES_HOME_DIR}" \
    "${HERMES_HOME_DIR}/plugins"
  chmod 0700 \
    "${HUB_DATA_DIR}" \
    "${HUB_DATA_DIR}/attachments" \
    "${HUB_DATA_DIR}/audit" \
    "${HERMES_HOME_DIR}" \
    "${HERMES_HOME_DIR}/plugins"

  # 3. Validate transient 0700 tmpfs runtime socket directory (/run/koto) and clear stale socket
  mkdir -p "${RUN_DIR}"
  chmod 0700 "${RUN_DIR}"
  if [ ! -w "${RUN_DIR}" ]; then
    echo "ERROR: Runtime socket directory ${RUN_DIR} is not writable." >&2
    exit 1
  fi
  if [ -S "${GATEWAY_SOCK}" ]; then
    rm -f "${GATEWAY_SOCK}"
  fi

  # 4. Sync read-only koto-context plugin into HERMES_HOME/plugins/koto-context
  if [ -e "${HERMES_HOME_DIR}/plugins/koto-context" ]; then
    chmod -R u+rwX "${HERMES_HOME_DIR}/plugins/koto-context" 2>/dev/null || true
  fi
  rm -rf "${HERMES_HOME_DIR}/plugins/koto-context"
  cp -R "${HERMES_PLUGINS_SRC}/koto-context" "${HERMES_HOME_DIR}/plugins/koto-context"
  chmod -R u+rwX,go-rwx "${HERMES_HOME_DIR}/plugins/koto-context"
}

# Only mutate /data, sync koto-context, and clean stale /run/koto sockets when starting `serve`
# (or the default empty command). Non-serve subcommands (backup, restore, doctor, enroll, --help)
# must NOT mutate /data before HubWriterLock is checked or while another Hub instance is running.
IS_SERVE=0
if [ "$#" -eq 0 ]; then
  IS_SERVE=1
elif [ "$1" = "serve" ]; then
  IS_SERVE=1
elif [ "$1" = "koto-hub" ] && [ "${2:-}" = "serve" ]; then
  IS_SERVE=1
fi

if [ "${IS_SERVE}" -eq 1 ]; then
  prepare_serve_environment
fi

# Exec koto-hub directly as PID 1 so SIGTERM triggers clean 60s graceful drain
if [ "$#" -eq 0 ]; then
  exec /opt/koto/bin/koto-hub serve
fi

case "$1" in
  koto-hub)
    shift
    exec /opt/koto/bin/koto-hub "$@"
    ;;
  serve|enroll|backup|restore|doctor|help|--help|-h)
    exec /opt/koto/bin/koto-hub "$@"
    ;;
  *)
    exec "$@"
    ;;
esac
