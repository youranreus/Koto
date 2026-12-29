#!/usr/bin/env bash
set -euo pipefail

# Restrict default permissions for all newly created files in /data.
umask 077

HUB_DATA_DIR="${KOTO_HUB_DATA_DIR:-/data/hub}"
if [ "$(id -u)" -eq 0 ]; then
  echo "ERROR: koto-hub container must run as non-root user koto (UID 10001), not root." >&2
  exit 1
fi

prepare_serve_environment() {
  mkdir -p "${HUB_DATA_DIR}/attachments" "${HUB_DATA_DIR}/audit"
  chmod 0700 "${HUB_DATA_DIR}" "${HUB_DATA_DIR}/attachments" "${HUB_DATA_DIR}/audit"
}

# Non-serve commands must leave the running Hub's data alone.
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
