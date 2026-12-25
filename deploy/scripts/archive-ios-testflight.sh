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
#   # Manual signing with explicit provisioning profile names:
#   APPLE_TEAM_ID="TEAMID1234" \
#   KOTO_SIGNING_STYLE="Manual" \
#   IOS_PROVISIONING_PROFILE_NAME="KotoIOS AppStore" \
#   IOS_WIDGETS_PROVISIONING_PROFILE_NAME="KotoIOSWidgets AppStore" \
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
                        Info.plist (koto:// URL scheme, remote-notification, NSSupportsLiveActivities,
                        non-exempt encryption, AppIcon), embedded KotoIOSWidgets.appex, Debug/Release
                        APNs entitlements, and ExportOptions template.
  --upload              Set ExportOptions destination=upload to submit directly to TestFlight.
  --output-dir <dir>    Directory for archive/IPA artifacts.
                        Defaults to a temp dir in --dry-run, or ./dist/ios in release mode.
  --keep-artifacts      Preserve temporary directory in --dry-run mode.
  -h, --help            Show this help message.
EOF
}

while [[ "$#" -gt 0 ]]; do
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
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "ERROR: --output-dir requires a non-empty directory argument" >&2
        usage >&2
        exit 2
      fi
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
  if [[ -n "${TEMP_WORK_DIR}" && -d "${TEMP_WORK_DIR}" && "${KEEP_ARTIFACTS}" -eq 0 ]]; then
    rm -rf "${TEMP_WORK_DIR}"
  fi
}
trap cleanup EXIT

if [[ -z "${OUTPUT_DIR}" ]]; then
  if [[ "${DRY_RUN}" -eq 1 ]]; then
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

EXPORT_SIGNING_STYLE=""
XCODE_CODE_SIGN_STYLE=""
normalize_signing_style() {
  local raw="$1"
  case "${raw}" in
    manual|Manual)
      EXPORT_SIGNING_STYLE="manual"
      XCODE_CODE_SIGN_STYLE="Manual"
      ;;
    automatic|Automatic)
      EXPORT_SIGNING_STYLE="automatic"
      XCODE_CODE_SIGN_STYLE="Automatic"
      ;;
    *)
      echo "ERROR: KOTO_SIGNING_STYLE must be 'manual'/'Manual' or 'automatic'/'Automatic' (got: '${raw}')" >&2
      exit 2
      ;;
  esac
}

render_export_options() {
  local team_id="$1"
  local signing_style="$2"
  local destination="$3"
  local provisioning_profile="${4:-}"
  local widgets_provisioning_profile="${5:-}"
  local output_plist="${6:-${RENDERED_EXPORT_PLIST}}"
  python3 - "${EXPORT_TEMPLATE}" "${output_plist}" "${team_id}" "${signing_style}" "${destination}" "${provisioning_profile}" "${widgets_provisioning_profile}" <<'PY'
import plistlib
import sys

template_path, output_path, team_id, signing_style, destination, profile_name, widgets_profile_name = sys.argv[1:8]
with open(template_path, "rb") as f:
    data = plistlib.load(f)

data["teamID"] = team_id
data["signingStyle"] = signing_style
data["destination"] = destination
if signing_style == "manual" and profile_name:
    profiles = {"dev.koto.ios": profile_name}
    if widgets_profile_name:
        profiles["dev.koto.ios.widgets"] = widgets_profile_name
    data["provisioningProfiles"] = profiles
else:
    data.pop("provisioningProfiles", None)

with open(output_path, "wb") as f:
    plistlib.dump(data, f, fmt=plistlib.FMT_XML, sort_keys=False)
PY
  plutil -lint "${output_plist}" >/dev/null
}

ASC_AUTH_ARGS=()
build_asc_auth_args() {
  ASC_AUTH_ARGS=()
  if [[ -n "${ASC_API_KEY_PATH:-}" && -n "${ASC_API_KEY_ID:-}" && -n "${ASC_API_ISSUER_ID:-}" ]]; then
    ASC_AUTH_ARGS=(
      -authenticationKeyPath "${ASC_API_KEY_PATH}"
      -authenticationKeyID "${ASC_API_KEY_ID}"
      -authenticationKeyIssuerID "${ASC_API_ISSUER_ID}"
      -allowProvisioningUpdates
    )
  fi
}

verify_ios_entitlements() {
  echo "=== Verifying KotoIOS Debug/Release APNs entitlements ==="
  plutil -lint "${DEBUG_ENTITLEMENTS}" >/dev/null
  plutil -lint "${RELEASE_ENTITLEMENTS}" >/dev/null

  local debug_aps release_aps
  debug_aps="$(/usr/libexec/PlistBuddy -c "Print :aps-environment" "${DEBUG_ENTITLEMENTS}" 2>/dev/null || true)"
  release_aps="$(/usr/libexec/PlistBuddy -c "Print :aps-environment" "${RELEASE_ENTITLEMENTS}" 2>/dev/null || true)"

  if [[ "${debug_aps}" != "development" ]]; then
    echo "ERROR: KotoIOS.entitlements must specify aps-environment=development (got: '${debug_aps}')" >&2
    exit 1
  fi
  if [[ "${release_aps}" != "production" ]]; then
    echo "ERROR: KotoIOS.Release.entitlements must specify aps-environment=production (got: '${release_aps}')" >&2
    exit 1
  fi
}

verify_archive_bundle() {
  local app_path="${ARCHIVE_PATH}/Products/Applications/KotoIOS.app"
  local info_plist="${app_path}/Info.plist"
  echo "=== Verifying KotoIOS.xcarchive bundle contents ==="
  if [[ ! -d "${app_path}" ]]; then
    echo "ERROR: Expected app bundle missing at ${app_path}" >&2
    exit 1
  fi
  if [[ ! -f "${info_plist}" ]]; then
    echo "ERROR: Info.plist missing at ${info_plist}" >&2
    exit 1
  fi
  plutil -lint "${info_plist}" >/dev/null

  local bundle_id version url_scheme bg_mode non_exempt icon_name supports_live_activities
  bundle_id="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "${info_plist}")"
  version="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${info_plist}")"
  url_scheme="$(/usr/libexec/PlistBuddy -c "Print :CFBundleURLTypes:0:CFBundleURLSchemes:0" "${info_plist}")"
  bg_mode="$(/usr/libexec/PlistBuddy -c "Print :UIBackgroundModes:0" "${info_plist}")"
  non_exempt="$(/usr/libexec/PlistBuddy -c "Print :ITSAppUsesNonExemptEncryption" "${info_plist}")"
  icon_name="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconName" "${info_plist}" 2>/dev/null || true)"
  supports_live_activities="$(/usr/libexec/PlistBuddy -c "Print :NSSupportsLiveActivities" "${info_plist}" 2>/dev/null || true)"

  if [[ "${bundle_id}" != "dev.koto.ios" ]]; then
    echo "ERROR: Unexpected CFBundleIdentifier: ${bundle_id}" >&2
    exit 1
  fi
  if [[ -z "${version}" ]]; then
    echo "ERROR: CFBundleShortVersionString is empty" >&2
    exit 1
  fi
  if [[ "${url_scheme}" != "koto" ]]; then
    echo "ERROR: Expected koto:// URL scheme in KotoIOS Info.plist (got: '${url_scheme}')" >&2
    exit 1
  fi
  if [[ "${bg_mode}" != "remote-notification" ]]; then
    echo "ERROR: Expected UIBackgroundModes=remote-notification in KotoIOS Info.plist (got: '${bg_mode}')" >&2
    exit 1
  fi
  if [[ "${non_exempt}" != "false" ]]; then
    echo "ERROR: Expected ITSAppUsesNonExemptEncryption=false in KotoIOS Info.plist (got: '${non_exempt}')" >&2
    exit 1
  fi
  if [[ "${supports_live_activities}" != "true" ]]; then
    echo "ERROR: Expected NSSupportsLiveActivities=true in KotoIOS Info.plist (got: '${supports_live_activities}')" >&2
    exit 1
  fi
  if [[ -z "${icon_name}" ]]; then
    echo "ERROR: Primary AppIcon metadata missing from KotoIOS Info.plist" >&2
    exit 1
  fi
  if [[ ! -x "${app_path}/KotoIOS" ]]; then
    echo "ERROR: KotoIOS main executable missing" >&2
    exit 1
  fi

  local widgets_appex_path="${app_path}/PlugIns/KotoIOSWidgets.appex"
  local widgets_info_plist="${widgets_appex_path}/Info.plist"
  if [[ ! -d "${widgets_appex_path}" ]]; then
    echo "ERROR: Embedded KotoIOSWidgets.appex missing at ${widgets_appex_path}" >&2
    exit 1
  fi
  if [[ ! -f "${widgets_info_plist}" ]]; then
    echo "ERROR: KotoIOSWidgets Info.plist missing at ${widgets_info_plist}" >&2
    exit 1
  fi
  plutil -lint "${widgets_info_plist}" >/dev/null

  local widgets_bundle_id widgets_ext_point widgets_version
  widgets_bundle_id="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "${widgets_info_plist}" 2>/dev/null || true)"
  widgets_ext_point="$(/usr/libexec/PlistBuddy -c "Print :NSExtension:NSExtensionPointIdentifier" "${widgets_info_plist}" 2>/dev/null || true)"
  widgets_version="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${widgets_info_plist}" 2>/dev/null || true)"

  if [[ "${widgets_bundle_id}" != "dev.koto.ios.widgets" ]]; then
    echo "ERROR: Unexpected KotoIOSWidgets CFBundleIdentifier: '${widgets_bundle_id}'" >&2
    exit 1
  fi
  if [[ "${widgets_ext_point}" != "com.apple.widgetkit-extension" ]]; then
    echo "ERROR: Expected KotoIOSWidgets NSExtensionPointIdentifier=com.apple.widgetkit-extension (got: '${widgets_ext_point}')" >&2
    exit 1
  fi
  if [[ "${widgets_version}" != "${version}" ]]; then
    echo "ERROR: KotoIOSWidgets CFBundleShortVersionString ('${widgets_version}') must match KotoIOS ('${version}')" >&2
    exit 1
  fi
  if [[ ! -x "${widgets_appex_path}/KotoIOSWidgets" ]]; then
    echo "ERROR: KotoIOSWidgets executable missing at ${widgets_appex_path}/KotoIOSWidgets" >&2
    exit 1
  fi

  echo "Verified KotoIOS.app: id=${bundle_id}, version=${version}, scheme=${url_scheme}://, bg=${bg_mode}, liveActivities=${supports_live_activities}, icon=${icon_name}"
  echo "Verified KotoIOSWidgets.appex: id=${widgets_bundle_id}, version=${widgets_version}, extensionPoint=${widgets_ext_point}"
}

verify_manual_export_options_rendering() {
  local manual_check_plist="${OUTPUT_DIR}/ExportOptions-iOS-TestFlight.manual-check.plist"
  render_export_options "DRYRUNTEAM" "manual" "export" "KotoIOS AppStore" "KotoIOSWidgets AppStore" "${manual_check_plist}"
  local main_profile widgets_profile
  main_profile="$(/usr/libexec/PlistBuddy -c "Print :provisioningProfiles:dev.koto.ios" "${manual_check_plist}" 2>/dev/null || true)"
  widgets_profile="$(/usr/libexec/PlistBuddy -c "Print :provisioningProfiles:dev.koto.ios.widgets" "${manual_check_plist}" 2>/dev/null || true)"
  rm -f "${manual_check_plist}"
  if [[ "${main_profile}" != "KotoIOS AppStore" || "${widgets_profile}" != "KotoIOSWidgets AppStore" ]]; then
    echo "ERROR: Manual ExportOptions provisioningProfiles mapping mismatch (main='${main_profile}', widgets='${widgets_profile}')" >&2
    exit 1
  fi
}

verify_ios_entitlements

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "=== [DRY RUN] Archiving KotoIOS (${CONFIGURATION}, generic/platform=iOS, unsigned) ==="
  render_export_options "DRYRUNTEAM" "automatic" "export" "" ""
  verify_manual_export_options_rendering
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
normalize_signing_style "${KOTO_SIGNING_STYLE:-automatic}"
EXPORT_DESTINATION="export"
if [[ "${UPLOAD_TO_TESTFLIGHT}" -eq 1 ]]; then
  EXPORT_DESTINATION="upload"
fi
PROVISIONING_PROFILE_NAME="${IOS_PROVISIONING_PROFILE_NAME:-}"
WIDGETS_PROVISIONING_PROFILE_NAME="${IOS_WIDGETS_PROVISIONING_PROFILE_NAME:-}"
build_asc_auth_args

echo "=== Archiving signed KotoIOS (${CONFIGURATION}, team=${APPLE_TEAM_ID}, style=${XCODE_CODE_SIGN_STYLE}) ==="
render_export_options "${APPLE_TEAM_ID}" "${EXPORT_SIGNING_STYLE}" "${EXPORT_DESTINATION}" "${PROVISIONING_PROFILE_NAME}" "${WIDGETS_PROVISIONING_PROFILE_NAME}"
rm -rf "${ARCHIVE_PATH}" "${EXPORT_DIR}"

ARCHIVE_ARGS=(
  -workspace "${WORKSPACE}"
  -scheme "${SCHEME}"
  -configuration "${CONFIGURATION}"
  -destination "generic/platform=iOS"
  -derivedDataPath "${DERIVED_DATA}"
  -archivePath "${ARCHIVE_PATH}"
  DEVELOPMENT_TEAM="${APPLE_TEAM_ID}"
  CODE_SIGN_STYLE="${XCODE_CODE_SIGN_STYLE}"
)

if [[ "${EXPORT_SIGNING_STYLE}" == "manual" && -n "${PROVISIONING_PROFILE_NAME}" && -z "${WIDGETS_PROVISIONING_PROFILE_NAME}" ]]; then
  ARCHIVE_ARGS+=(PROVISIONING_PROFILE_SPECIFIER="${PROVISIONING_PROFILE_NAME}")
fi

if [[ "${#ASC_AUTH_ARGS[@]}" -gt 0 ]]; then
  ARCHIVE_ARGS+=("${ASC_AUTH_ARGS[@]}")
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

if [[ "${#ASC_AUTH_ARGS[@]}" -gt 0 ]]; then
  EXPORT_ARGS+=("${ASC_AUTH_ARGS[@]}")
fi

xcodebuild "${EXPORT_ARGS[@]}"

echo "=== KotoIOS TestFlight export completed (${EXPORT_DIR}) ==="
