#!/usr/bin/env bash
# KotoMac Developer ID Archive, Code Sign, Notarize & Package Pipeline (v1.0 MVP)
#
# Usage:
#   # Dry-run unsigned archive & bundle/entitlement/Info.plist verification (CI & local without certs):
#   bash deploy/scripts/archive-macos.sh --dry-run
#
#   # Signed Developer ID archive + Hardened Runtime + notarytool notarization + stapler + zip/DMG:
#   APPLE_TEAM_ID="TEAMID1234" \
#   DEVELOPER_ID_APPLICATION="Developer ID Application: Example Name (TEAMID1234)" \
#   NOTARY_KEYCHAIN_PROFILE="koto-notary" \
#   bash deploy/scripts/archive-macos.sh [--output-dir ./dist/macos] [--create-dmg]
#
# Credentials are injected strictly via environment variables or Keychain profiles at release time;
# never hardcode certificates, team IDs, or App Store Connect keys in the repository.

set -euo pipefail

# Enforce zero-Node Apple build invariant (ADR-0006 / ADR-0007)
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORKSPACE="${REPO_ROOT}/apple/Koto.xcworkspace"
SCHEME="KotoMac"
CONFIGURATION="${KOTO_BUILD_CONFIGURATION:-Release}"
DERIVED_DATA="${KOTO_DERIVED_DATA:-${REPO_ROOT}/apple/DerivedData}"
ENTITLEMENTS_FILE="${REPO_ROOT}/apple/Apps/KotoMac/KotoMac.entitlements"
EXPORT_TEMPLATE="${REPO_ROOT}/deploy/apple/ExportOptions-macOS-DeveloperID.plist.template"
MACHINE_PLIST_TEMPLATE="${REPO_ROOT}/deploy/apple/dev.koto.machine.plist.template"
NODE_ENTITLEMENTS_FILE="${REPO_ROOT}/deploy/apple/NodeRuntime.entitlements"

DRY_RUN=0
KEEP_ARTIFACTS=0
CREATE_DMG=0
SKIP_NOTARIZE=0
OUTPUT_DIR=""
MACHINE_PAYLOAD_DIR=""

usage() {
  cat <<'EOF'
Usage: archive-macos.sh [options]

Options:
  --dry-run             Build unsigned Release .xcarchive and validate bundle metadata,
                        non-sandbox entitlements, Hardened Runtime, koto:// URL scheme,
                        AppIcon, and ExportOptions template rendering (no Apple cert needed).
  --output-dir <dir>    Directory for archive/export/notarized artifacts.
                        Defaults to a temp dir in --dry-run, or ./dist/macos in release mode.
  --keep-artifacts      Preserve temporary directory in --dry-run mode.
  --create-dmg          Also package a distributable .dmg (KotoMac.app + /Applications symlink)
                        alongside the notarized .zip.
  --machine-payload-dir <dir>
                        Inject a prebuilt self-contained koto-machine + Node 26 payload
                        (built by deploy/scripts/build-machine-payload.sh) into
                        KotoMac.app/Contents/Resources/koto-machine/ and register
                        Contents/Library/LaunchAgents/dev.koto.machine.plist.
  --skip-notarize       Export & codesign-verify without submitting to xcrun notarytool.
  -h, --help            Show this help message.
EOF
}

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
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
    --create-dmg)
      CREATE_DMG=1
      shift
      ;;
    --machine-payload-dir)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "ERROR: --machine-payload-dir requires a non-empty directory argument" >&2
        usage >&2
        exit 2
      fi
      MACHINE_PAYLOAD_DIR="$2"
      shift 2
      ;;
    --skip-notarize)
      SKIP_NOTARIZE=1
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
DMG_STAGE_DIR=""
cleanup() {
  if [[ -n "${DMG_STAGE_DIR}" && -d "${DMG_STAGE_DIR}" ]]; then
    rm -rf "${DMG_STAGE_DIR}"
  fi
  if [[ -n "${TEMP_WORK_DIR}" && -d "${TEMP_WORK_DIR}" && "${KEEP_ARTIFACTS}" -eq 0 ]]; then
    rm -rf "${TEMP_WORK_DIR}"
  fi
}
trap cleanup EXIT

if [[ -z "${OUTPUT_DIR}" ]]; then
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    TEMP_WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/koto-macos-archive-dryrun.XXXXXX")"
    OUTPUT_DIR="${TEMP_WORK_DIR}"
  else
    OUTPUT_DIR="${REPO_ROOT}/dist/macos"
  fi
fi

mkdir -p "${OUTPUT_DIR}"
ARCHIVE_PATH="${OUTPUT_DIR}/KotoMac.xcarchive"
EXPORT_DIR="${OUTPUT_DIR}/export"
RENDERED_EXPORT_PLIST="${OUTPUT_DIR}/ExportOptions-macOS-DeveloperID.plist"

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
  local signing_certificate="${3:-}"
  python3 - "${EXPORT_TEMPLATE}" "${RENDERED_EXPORT_PLIST}" "${team_id}" "${signing_style}" "${signing_certificate}" <<'PY'
import plistlib
import sys

template_path, output_path, team_id, signing_style, signing_certificate = sys.argv[1:6]
with open(template_path, "rb") as f:
    data = plistlib.load(f)

data["teamID"] = team_id
data["signingStyle"] = signing_style
if signing_style == "manual":
    data["signingCertificate"] = signing_certificate or "Developer ID Application"
else:
    data.pop("signingCertificate", None)

with open(output_path, "wb") as f:
    plistlib.dump(data, f, fmt=plistlib.FMT_XML, sort_keys=False)
PY
  plutil -lint "${RENDERED_EXPORT_PLIST}" >/dev/null
}

NOTARY_AUTH_ARGS=()
resolve_notary_auth_args() {
  NOTARY_AUTH_ARGS=()
  if [[ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
    NOTARY_AUTH_ARGS=(--keychain-profile "${NOTARY_KEYCHAIN_PROFILE}")
  elif [[ -n "${ASC_API_KEY_PATH:-}" && -n "${ASC_API_KEY_ID:-}" && -n "${ASC_API_ISSUER_ID:-}" ]]; then
    NOTARY_AUTH_ARGS=(
      --key "${ASC_API_KEY_PATH}"
      --key-id "${ASC_API_KEY_ID}"
      --issuer "${ASC_API_ISSUER_ID}"
    )
  else
    echo "ERROR: Set NOTARY_KEYCHAIN_PROFILE or (ASC_API_KEY_PATH + ASC_API_KEY_ID + ASC_API_ISSUER_ID), or pass --skip-notarize" >&2
    exit 1
  fi
}

notarize_artifact() {
  local artifact_path="$1"
  xcrun notarytool submit "${artifact_path}" "${NOTARY_AUTH_ARGS[@]}" --wait
}

verify_macos_entitlements_and_settings() {
  echo "=== Verifying KotoMac non-sandbox entitlements & Hardened Runtime ==="
  plutil -lint "${ENTITLEMENTS_FILE}" >/dev/null
  local sandbox_val
  sandbox_val="$(/usr/libexec/PlistBuddy -c "Print :com.apple.security.app-sandbox" "${ENTITLEMENTS_FILE}" 2>/dev/null || true)"
  if [[ "${sandbox_val}" != "false" ]]; then
    echo "ERROR: KotoMac.entitlements MUST explicitly disable App Sandbox (got: '${sandbox_val}')" >&2
    exit 1
  fi

  local build_settings
  build_settings="$(xcodebuild -workspace "${WORKSPACE}" -scheme "${SCHEME}" -configuration "${CONFIGURATION}" -showBuildSettings)"
  if ! printf '%s\n' "${build_settings}" | grep -q "ENABLE_HARDENED_RUNTIME = YES"; then
    echo "ERROR: KotoMac Release build settings must enable Hardened Runtime (ENABLE_HARDENED_RUNTIME = YES)" >&2
    exit 1
  fi
}

verify_archive_bundle() {
  local app_path="${ARCHIVE_PATH}/Products/Applications/KotoMac.app"
  local info_plist="${app_path}/Contents/Info.plist"
  echo "=== Verifying KotoMac.xcarchive bundle contents ==="
  if [[ ! -d "${app_path}" ]]; then
    echo "ERROR: Expected app bundle missing at ${app_path}" >&2
    exit 1
  fi
  if [[ ! -f "${info_plist}" ]]; then
    echo "ERROR: Info.plist missing at ${info_plist}" >&2
    exit 1
  fi
  plutil -lint "${info_plist}" >/dev/null

  local bundle_id version url_scheme icon_file
  bundle_id="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "${info_plist}")"
  version="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${info_plist}")"
  url_scheme="$(/usr/libexec/PlistBuddy -c "Print :CFBundleURLTypes:0:CFBundleURLSchemes:0" "${info_plist}")"
  icon_file="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIconName" "${info_plist}" 2>/dev/null || /usr/libexec/PlistBuddy -c "Print :CFBundleIconFile" "${info_plist}" 2>/dev/null || true)"

  if [[ "${bundle_id}" != "dev.koto.mac" ]]; then
    echo "ERROR: Unexpected CFBundleIdentifier: ${bundle_id}" >&2
    exit 1
  fi
  if [[ -z "${version}" ]]; then
    echo "ERROR: CFBundleShortVersionString is empty" >&2
    exit 1
  fi
  if [[ "${url_scheme}" != "koto" ]]; then
    echo "ERROR: Expected koto:// URL scheme in KotoMac Info.plist (got: '${url_scheme}')" >&2
    exit 1
  fi
  if [[ -z "${icon_file}" ]]; then
    echo "ERROR: AppIcon metadata missing from KotoMac Info.plist" >&2
    exit 1
  fi
  if [[ ! -x "${app_path}/Contents/MacOS/KotoMac" ]]; then
    echo "ERROR: KotoMac main executable missing" >&2
    exit 1
  fi

  echo "Verified KotoMac.app: id=${bundle_id}, version=${version}, scheme=${url_scheme}://, icon=${icon_file}"
}

inject_machine_payload() {
  local app_path="$1"
  if [[ -z "${MACHINE_PAYLOAD_DIR}" ]]; then
    return 0
  fi
  if [[ ! -d "${MACHINE_PAYLOAD_DIR}" ]]; then
    echo "ERROR: --machine-payload-dir does not exist: ${MACHINE_PAYLOAD_DIR}" >&2
    exit 1
  fi
  if [[ ! -x "${MACHINE_PAYLOAD_DIR}/bin/node" || ! -x "${MACHINE_PAYLOAD_DIR}/koto-machine-launcher" ]]; then
    echo "ERROR: Invalid machine payload at ${MACHINE_PAYLOAD_DIR}: missing bin/node or koto-machine-launcher" >&2
    exit 1
  fi

  local helper_dest="${app_path}/Contents/Resources/koto-machine"
  local plist_dest="${app_path}/Contents/Library/LaunchAgents/dev.koto.machine.plist"
  echo "=== Injecting self-contained koto-machine payload into ${app_path} ==="
  rm -rf "${helper_dest}"
  mkdir -p "${app_path}/Contents/Resources" "${app_path}/Contents/Library/LaunchAgents"
  ditto "${MACHINE_PAYLOAD_DIR}" "${helper_dest}"
  cp "${MACHINE_PLIST_TEMPLATE}" "${plist_dest}"
  plutil -lint "${plist_dest}" >/dev/null
  plutil -lint "${NODE_ENTITLEMENTS_FILE}" >/dev/null
  echo "Injected embedded koto-machine helper + SMAppService LaunchAgent plist."
}

sign_embedded_machine_payload() {
  local app_path="$1"
  local identity="$2"
  local helper_root="${app_path}/Contents/Resources/koto-machine"
  if [[ ! -d "${helper_root}" ]]; then
    return 0
  fi

  echo "=== Bottom-up Hardened Runtime signing of embedded koto-machine payload ==="
  while IFS= read -r -d '' bin_file; do
    codesign --force --sign "${identity}" --timestamp --options=runtime "${bin_file}"
  done < <(find "${helper_root}" -type f \( -name "*.node" -o -name "*.dylib" -o -name "*.so" \) -print0)

  codesign --force --sign "${identity}" --timestamp --options=runtime \
    --entitlements "${NODE_ENTITLEMENTS_FILE}" \
    "${helper_root}/bin/node"

  codesign --force --sign "${identity}" --timestamp --options=runtime \
    "${helper_root}/bin/koto-machine"
  codesign --force --sign "${identity}" --timestamp --options=runtime \
    "${helper_root}/koto-machine-launcher"

  # Re-seal outer KotoMac.app after injecting & signing embedded helpers
  codesign --force --sign "${identity}" --timestamp --options=runtime \
    --entitlements "${ENTITLEMENTS_FILE}" \
    "${app_path}"
}

verify_macos_entitlements_and_settings

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "=== [DRY RUN] Archiving KotoMac (${CONFIGURATION}, unsigned) ==="
  render_export_options "DRYRUNTEAM" "automatic" ""
  rm -rf "${ARCHIVE_PATH}"
  xcodebuild \
    -workspace "${WORKSPACE}" \
    -scheme "${SCHEME}" \
    -configuration "${CONFIGURATION}" \
    -destination "generic/platform=macOS" \
    -derivedDataPath "${DERIVED_DATA}" \
    -archivePath "${ARCHIVE_PATH}" \
    CODE_SIGNING_ALLOWED=NO \
    CODE_SIGNING_REQUIRED=NO \
    CODE_SIGN_IDENTITY="" \
    archive

  verify_archive_bundle
  inject_machine_payload "${ARCHIVE_PATH}/Products/Applications/KotoMac.app"
  echo "=== [DRY RUN] KotoMac archive & delivery configuration verified cleanly ==="
  exit 0
fi

# Signed Developer ID release mode
: "${APPLE_TEAM_ID:?APPLE_TEAM_ID must be set for signed macOS Developer ID release}"
normalize_signing_style "${KOTO_SIGNING_STYLE:-manual}"
SIGNING_IDENTITY="${DEVELOPER_ID_APPLICATION:-Developer ID Application}"

if [[ "${SKIP_NOTARIZE}" -eq 0 ]]; then
  resolve_notary_auth_args
fi

echo "=== Archiving signed KotoMac (${CONFIGURATION}, team=${APPLE_TEAM_ID}, style=${XCODE_CODE_SIGN_STYLE}) ==="
render_export_options "${APPLE_TEAM_ID}" "${EXPORT_SIGNING_STYLE}" "${SIGNING_IDENTITY}"
rm -rf "${ARCHIVE_PATH}" "${EXPORT_DIR}"

ARCHIVE_ARGS=(
  -workspace "${WORKSPACE}"
  -scheme "${SCHEME}"
  -configuration "${CONFIGURATION}"
  -destination "generic/platform=macOS"
  -derivedDataPath "${DERIVED_DATA}"
  -archivePath "${ARCHIVE_PATH}"
  DEVELOPMENT_TEAM="${APPLE_TEAM_ID}"
  CODE_SIGN_STYLE="${XCODE_CODE_SIGN_STYLE}"
  OTHER_CODE_SIGN_FLAGS="--timestamp --options=runtime"
)

if [[ "${EXPORT_SIGNING_STYLE}" == "manual" ]]; then
  ARCHIVE_ARGS+=(CODE_SIGN_IDENTITY="${SIGNING_IDENTITY}")
fi

xcodebuild "${ARCHIVE_ARGS[@]}" archive

verify_archive_bundle

echo "=== Exporting Developer ID signed KotoMac.app ==="
xcodebuild \
  -exportArchive \
  -archivePath "${ARCHIVE_PATH}" \
  -exportPath "${EXPORT_DIR}" \
  -exportOptionsPlist "${RENDERED_EXPORT_PLIST}"

EXPORTED_APP="${EXPORT_DIR}/KotoMac.app"
if [[ ! -d "${EXPORTED_APP}" ]]; then
  echo "ERROR: Exported KotoMac.app missing at ${EXPORTED_APP}" >&2
  exit 1
fi

inject_machine_payload "${EXPORTED_APP}"
sign_embedded_machine_payload "${EXPORTED_APP}" "${SIGNING_IDENTITY}"

echo "=== Verifying Hardened Runtime code signature ==="
codesign --verify --deep --strict --verbose=2 "${EXPORTED_APP}"

APP_VERSION="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${EXPORTED_APP}/Contents/Info.plist")"
ZIP_PATH="${OUTPUT_DIR}/KotoMac-${APP_VERSION}.zip"
rm -f "${ZIP_PATH}"
ditto -c -k --keepParent "${EXPORTED_APP}" "${ZIP_PATH}"

if [[ "${SKIP_NOTARIZE}" -eq 0 ]]; then
  echo "=== Submitting KotoMac.zip to Apple notarization service (xcrun notarytool) ==="
  notarize_artifact "${ZIP_PATH}"

  echo "=== Stapling notarization ticket & verifying Gatekeeper assessment ==="
  xcrun stapler staple "${EXPORTED_APP}"
  xcrun stapler validate "${EXPORTED_APP}"
  spctl --assess --type execute --verbose=4 "${EXPORTED_APP}"
  rm -f "${ZIP_PATH}"
  ditto -c -k --keepParent "${EXPORTED_APP}" "${ZIP_PATH}"
fi

if [[ "${CREATE_DMG}" -eq 1 ]]; then
  DMG_PATH="${OUTPUT_DIR}/KotoMac-${APP_VERSION}.dmg"
  DMG_STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/koto-macos-dmg-stage.XXXXXX")"
  ditto "${EXPORTED_APP}" "${DMG_STAGE_DIR}/KotoMac.app"
  ln -s /Applications "${DMG_STAGE_DIR}/Applications"
  rm -f "${DMG_PATH}"
  hdiutil create -volname "Koto" -srcfolder "${DMG_STAGE_DIR}" -ov -format UDZO "${DMG_PATH}"
  rm -rf "${DMG_STAGE_DIR}"
  DMG_STAGE_DIR=""
  codesign --sign "${SIGNING_IDENTITY}" --timestamp "${DMG_PATH}"
  if [[ "${SKIP_NOTARIZE}" -eq 0 ]]; then
    echo "=== Submitting KotoMac.dmg to Apple notarization service (xcrun notarytool) ==="
    notarize_artifact "${DMG_PATH}"
    xcrun stapler staple "${DMG_PATH}"
    xcrun stapler validate "${DMG_PATH}"
  fi
  echo "Packaged DMG: ${DMG_PATH}"
fi

echo "=== KotoMac Developer ID release artifact ready: ${ZIP_PATH} ==="
