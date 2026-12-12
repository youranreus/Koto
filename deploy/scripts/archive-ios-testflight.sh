#!/usr/bin/env bash
# KotoIOS TestFlight Archive & App Store Connect Export Pipeline (v1.0 MVP)
#
# Usage:
#   # Dry-run unsigned iOS Release archive & entitlement/Info.plist/APNs verification (CI & local without certs):
#   bash deploy/scripts/archive-ios-testflight.sh --dry-run
#
#   # Signed TestFlight archive + export (or direct upload with --upload):
#   APPLE_TEAM_ID="TEAMID1234" \
#   bash deploy/scripts/archive-ios-testflight.sh [--upload] [--output-dir ./dist/ios]
#
# Credentials (signing certificates, provisioning profiles, App Store Connect API keys) are injected
# strictly via environment variables or Keychain at release time; never hardcode secrets in git.

set -euo pipefail

# Enforce zero-Node Apple build invariant (ADR-0006 / ADR-0007)
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORKSPACE="${REPO_ROOT}/apple/Koto.xcworkspace"
SCHEME="KotoIOS"
CONFIGURATION="${KOTO_BUILD_CONFIGURATION:-Release}"
DERIVED_DATA="${KOTO_DERIVED_DATA:-${REPO_ROOT}/apple/DerivedData}"
DEBUG_ENTITLEMENTS="${REPO_ROOT}/apple/Apps/KotoIOS/KotoIOS.entitlements"
RELEASE_ENTITLEMENTS="${REPO_ROOT}/apple/Apps/KotoIOS/KotoIOS.Release.entitlements"
EXPORT_TEMPLATE="${REPO_ROOT}/deploy/apple/ExportOptions-iOS-TestFlight.plist.template"

DRY_RUN=0
KEEP_ARTIFACTS=0
UPLOAD_TO_TESTFLIGHT=0
OUTPUT_DIR=""

usage() {
  cat <<'EOF'
Usage: archive-ios-testflight.sh [options]

Options:
  --dry-run             Build unsigned Release iOS .xcarchive (generic/platform=iOS) and validate
                        Info.plist (koto:// URL scheme, remote-notification, non-exempt encryption,
                        AppIcon), Debug/Release APNs entitlements, and ExportOptions template.
  --upload              Set ExportOptions destination=upload (or upload via altool with ASC API key)
                        to submit directly to TestFlight.
  --output-dir <dir>    Directory for archive/IPA artifacts.
                        Defaults to a temp dir in --dry-run, or ./dist/ios in release mode.
  --keep-artifacts      Preserve temporary directory in --dry-run mode.
  -h, --help            Show this help message.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --upload)
      UPLOAD_TO_TESTFLIGHT=1
      shift
      ;;
    --output-dir)
      OUTPUT_DIR="$2"
      shift 2
      ;;
    --keep-artifacts)
      KEEP_ARTIFACTS=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

TEMP_WORK_DIR=""
cleanup() {
  if [ -n "${TEMP_WORK_DIR}" ] && [ -d "${TEMP_WORK_DIR}" ] && [ "${KEEP_ARTIFACTS}" -eq 0 ]; then
    rm -rf "${TEMP_WORK_DIR}"
  fi
}
trap cleanup EXIT

if [ -z "${OUTPUT_DIR}" ]; then
  if [ "${DRY_RUN}" -eq 1 ]; then
    TEMP_WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/koto-ios-archive-dryrun.XXXXXX")"
    OUTPUT_DIR="${TEMP_WORK_DIR}"
  else
    OUTPUT_DIR="${REPO_ROOT}/dist/ios"
  fi
fi

mkdir -p "${OUTPUT_DIR}"
ARCHIVE_PATH="${OUTPUT_DIR}/KotoIOS.xcarchive"
EXPORT_DIR="${OUTPUT_DIR}/export"
RENDERED_EXPORT_PLIST="${OUTPUT_DIR}/ExportOptions-iOS-TestFlight.plist"

render_export_options() {
  local team_id="$1"
  local signing_style="$2"
  local destination="$3"
  sed \
    -e "s/__APPLE_TEAM_ID__/${team_id}/g" \
    -e "s/__SIGNING_STYLE__/${signing_style}/g" \
    -e "s/__IOS_EXPORT_DESTINATION__/${destination}/g" \
    "${EXPORT_TEMPLATE}" > "${RENDERED_EXPORT_PLIST}"
  plutil -lint "${RENDERED_EXPORT_PLIST}" >/dev/null
}

verify_ios_entitlements() {
  echo "=== Verifying KotoIOS Debug/Release APNs entitlements ==="
  plutil -lint "${DEBUG_ENTITLEMENTS}" >/dev/null
  plutil -lint "${RELEASE_ENTITLEMENTS}" >/dev/null

  local debug_aps release_aps
  debug_aps="$(/usr/libexec/PlistBuddy -c "Print :aps-environment" "${DEBUG_ENTITLEMENTS}" 2>/dev/null || true)"
  release_aps="$(/usr/libexec/PlistBuddy -c "Print :aps-environment" "${RELEASE_ENTITLEMENTS}" 2>/dev/null || true)"

  if [ "${debug_aps}" != "development" ]; then
    echo "ERROR: KotoIOS.entitlements must specify aps-environment=development (got: '${debug_aps}')" >&2
    exit 1
  fi
  if [ "${release_aps}" != "production" ]; then
    echo "ERROR: KotoIOS.Release.entitlements must specify aps-environment=production (got: '${release_aps}')" >&2
    exit 1
  fi
}

verify_archive_bundle() {
  local app_path="${ARCHIVE_PATH}/Products/Applications/KotoIOS.app"
  local info_plist="${app_path}/Info.plist"
  echo "=== Verifying KotoIOS.xcarchive bundle contents ==="
  if [ ! -d "${app_path}" ]; then
    echo "ERROR: Expected app bundle missing at ${app_path}" >&2
    exit 1
  fi
  if [ ! -f "${info_plist}" ]; then
    echo "ERROR: Info.plist missing at ${info_plist}" >&2
    exit 1
  fi
  plutil -lint "${info_plist}" >/dev/null

  local bundle_id version url_scheme bg_mode non_exempt icon_name
  bundle_id="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "${info_plist}")"
  version="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${info_plist}")"
  url_scheme="$(/usr/libexec/PlistBuddy -c "Print :CFBundleURLTypes:0:CFBundleURLSchemes:0" "${info_plist}")"
  bg_mode="$(/usr/libexec/PlistBuddy -c "Print :UIBackgroundModes:0" "${info_plist}")"
  non_exempt="$(/usr/libexec/PlistBuddy -c "Print :ITSAppUsesNonExemptEncryption" "${info_plist}")"
  icon_name="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconName" "${info_plist}" 2>/dev/null || true)"

  if [ "${bundle_id}" != "dev.koto.ios" ]; then
    echo "ERROR: Unexpected CFBundleIdentifier: ${bundle_id}" >&2
    exit 1
  fi
  if [ -z "${version}" ]; then
    echo "ERROR: CFBundleShortVersionString is empty" >&2
    exit 1
  fi
  if [ "${url_scheme}" != "koto" ]; then
    echo "ERROR: Expected koto:// URL scheme in KotoIOS Info.plist (got: '${url_scheme}')" >&2
    exit 1
  fi
  if [ "${bg_mode}" != "remote-notification" ]; then
    echo "ERROR: Expected UIBackgroundModes=remote-notification in KotoIOS Info.plist (got: '${bg_mode}')" >&2
    exit 1
  fi
  if [ "${non_exempt}" != "false" ]; then
    echo "ERROR: Expected ITSAppUsesNonExemptEncryption=false in KotoIOS Info.plist (got: '${non_exempt}')" >&2
    exit 1
  fi
  if [ -z "${icon_name}" ]; then
    echo "ERROR: Primary AppIcon metadata missing from KotoIOS Info.plist" >&2
    exit 1
  fi
  if [ ! -x "${app_path}/KotoIOS" ]; then
    echo "ERROR: KotoIOS main executable missing" >&2
    exit 1
  fi

  echo "Verified KotoIOS.app: id=${bundle_id}, version=${version}, scheme=${url_scheme}://, bg=${bg_mode}, icon=${icon_name}"
}

verify_ios_entitlements

if [ "${DRY_RUN}" -eq 1 ]; then
  echo "=== [DRY RUN] Archiving KotoIOS (${CONFIGURATION}, generic/platform=iOS, unsigned) ==="
  render_export_options "DRYRUNTEAM" "automatic" "export"
  rm -rf "${ARCHIVE_PATH}"
  xcodebuild \
    -workspace "${WORKSPACE}" \
    -scheme "${SCHEME}" \
    -configuration "${CONFIGURATION}" \
    -destination "generic/platform=iOS" \
    -derivedDataPath "${DERIVED_DATA}" \
    -archivePath "${ARCHIVE_PATH}" \
    CODE_SIGNING_ALLOWED=NO \
    CODE_SIGNING_REQUIRED=NO \
    CODE_SIGN_IDENTITY="" \
    archive

  verify_archive_bundle
  echo "=== [DRY RUN] KotoIOS TestFlight archive & delivery configuration verified cleanly ==="
  exit 0
fi

# Signed TestFlight release mode
: "${APPLE_TEAM_ID:?APPLE_TEAM_ID must be set for signed iOS TestFlight archive/export}"
SIGNING_STYLE="${KOTO_SIGNING_STYLE:-automatic}"
EXPORT_DESTINATION="export"
if [ "${UPLOAD_TO_TESTFLIGHT}" -eq 1 ]; then
  EXPORT_DESTINATION="upload"
fi

echo "=== Archiving signed KotoIOS (${CONFIGURATION}, team=${APPLE_TEAM_ID}) ==="
render_export_options "${APPLE_TEAM_ID}" "${SIGNING_STYLE}" "${EXPORT_DESTINATION}"
rm -rf "${ARCHIVE_PATH}" "${EXPORT_DIR}"

ARCHIVE_ARGS=(
  -workspace "${WORKSPACE}"
  -scheme "${SCHEME}"
  -configuration "${CONFIGURATION}"
  -destination "generic/platform=iOS"
  -derivedDataPath "${DERIVED_DATA}"
  -archivePath "${ARCHIVE_PATH}"
  DEVELOPMENT_TEAM="${APPLE_TEAM_ID}"
  CODE_SIGN_STYLE="${SIGNING_STYLE}"
)

if [ -n "${ASC_API_KEY_PATH:-}" ] && [ -n "${ASC_API_KEY_ID:-}" ] && [ -n "${ASC_API_ISSUER_ID:-}" ]; then
  ARCHIVE_ARGS+=(
    -authenticationKeyPath "${ASC_API_KEY_PATH}"
    -authenticationKeyID "${ASC_API_KEY_ID}"
    -authenticationKeyIssuerID "${ASC_API_ISSUER_ID}"
    -allowProvisioningUpdates
  )
fi

xcodebuild "${ARCHIVE_ARGS[@]}" archive

verify_archive_bundle

echo "=== Exporting KotoIOS for TestFlight (${EXPORT_DESTINATION}) ==="
EXPORT_ARGS=(
  -exportArchive
  -archivePath "${ARCHIVE_PATH}"
  -exportPath "${EXPORT_DIR}"
  -exportOptionsPlist "${RENDERED_EXPORT_PLIST}"
)

if [ -n "${ASC_API_KEY_PATH:-}" ] && [ -n "${ASC_API_KEY_ID:-}" ] && [ -n "${ASC_API_ISSUER_ID:-}" ]; then
  EXPORT_ARGS+=(
    -authenticationKeyPath "${ASC_API_KEY_PATH}"
    -authenticationKeyID "${ASC_API_KEY_ID}"
    -authenticationKeyIssuerID "${ASC_API_ISSUER_ID}"
    -allowProvisioningUpdates
  )
fi

xcodebuild "${EXPORT_ARGS[@]}"

echo "=== KotoIOS TestFlight export completed (${EXPORT_DIR}) ==="
