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

DRY_RUN=0
KEEP_ARTIFACTS=0
CREATE_DMG=0
SKIP_NOTARIZE=0
OUTPUT_DIR=""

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
  --create-dmg          Also package a distributable .dmg alongside the notarized .zip.
  --skip-notarize       Export & codesign-verify without submitting to xcrun notarytool.
  -h, --help            Show this help message.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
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
    --create-dmg)
      CREATE_DMG=1
      shift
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
cleanup() {
  if [ -n "${TEMP_WORK_DIR}" ] && [ -d "${TEMP_WORK_DIR}" ] && [ "${KEEP_ARTIFACTS}" -eq 0 ]; then
    rm -rf "${TEMP_WORK_DIR}"
  fi
}
trap cleanup EXIT

if [ -z "${OUTPUT_DIR}" ]; then
  if [ "${DRY_RUN}" -eq 1 ]; then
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

render_export_options() {
  local team_id="$1"
  local signing_style="$2"
  sed \
    -e "s/__APPLE_TEAM_ID__/${team_id}/g" \
    -e "s/__SIGNING_STYLE__/${signing_style}/g" \
    "${EXPORT_TEMPLATE}" > "${RENDERED_EXPORT_PLIST}"
  plutil -lint "${RENDERED_EXPORT_PLIST}" >/dev/null
}

verify_macos_entitlements_and_settings() {
  echo "=== Verifying KotoMac non-sandbox entitlements & Hardened Runtime ==="
  plutil -lint "${ENTITLEMENTS_FILE}" >/dev/null
  local sandbox_val
  sandbox_val="$(/usr/libexec/PlistBuddy -c "Print :com.apple.security.app-sandbox" "${ENTITLEMENTS_FILE}" 2>/dev/null || true)"
  if [ "${sandbox_val}" != "false" ]; then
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
  if [ ! -d "${app_path}" ]; then
    echo "ERROR: Expected app bundle missing at ${app_path}" >&2
    exit 1
  fi
  if [ ! -f "${info_plist}" ]; then
    echo "ERROR: Info.plist missing at ${info_plist}" >&2
    exit 1
  fi
  plutil -lint "${info_plist}" >/dev/null

  local bundle_id version url_scheme icon_file
  bundle_id="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "${info_plist}")"
  version="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${info_plist}")"
  url_scheme="$(/usr/libexec/PlistBuddy -c "Print :CFBundleURLTypes:0:CFBundleURLSchemes:0" "${info_plist}")"
  icon_file="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIconName" "${info_plist}" 2>/dev/null || /usr/libexec/PlistBuddy -c "Print :CFBundleIconFile" "${info_plist}" 2>/dev/null || true)"

  if [ "${bundle_id}" != "dev.koto.mac" ]; then
    echo "ERROR: Unexpected CFBundleIdentifier: ${bundle_id}" >&2
    exit 1
  fi
  if [ -z "${version}" ]; then
    echo "ERROR: CFBundleShortVersionString is empty" >&2
    exit 1
  fi
  if [ "${url_scheme}" != "koto" ]; then
    echo "ERROR: Expected koto:// URL scheme in KotoMac Info.plist (got: '${url_scheme}')" >&2
    exit 1
  fi
  if [ -z "${icon_file}" ]; then
    echo "ERROR: AppIcon metadata missing from KotoMac Info.plist" >&2
    exit 1
  fi
  if [ ! -x "${app_path}/Contents/MacOS/KotoMac" ]; then
    echo "ERROR: KotoMac main executable missing" >&2
    exit 1
  fi

  echo "Verified KotoMac.app: id=${bundle_id}, version=${version}, scheme=${url_scheme}://, icon=${icon_file}"
}

verify_macos_entitlements_and_settings

if [ "${DRY_RUN}" -eq 1 ]; then
  echo "=== [DRY RUN] Archiving KotoMac (${CONFIGURATION}, unsigned) ==="
  render_export_options "DRYRUNTEAM" "automatic"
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
  echo "=== [DRY RUN] KotoMac archive & delivery configuration verified cleanly ==="
  exit 0
fi

# Signed Developer ID release mode
: "${APPLE_TEAM_ID:?APPLE_TEAM_ID must be set for signed macOS Developer ID release}"
SIGNING_STYLE="${KOTO_SIGNING_STYLE:-manual}"
SIGNING_IDENTITY="${DEVELOPER_ID_APPLICATION:-Developer ID Application}"

echo "=== Archiving signed KotoMac (${CONFIGURATION}, team=${APPLE_TEAM_ID}) ==="
render_export_options "${APPLE_TEAM_ID}" "${SIGNING_STYLE}"
rm -rf "${ARCHIVE_PATH}" "${EXPORT_DIR}"

xcodebuild \
  -workspace "${WORKSPACE}" \
  -scheme "${SCHEME}" \
  -configuration "${CONFIGURATION}" \
  -destination "generic/platform=macOS" \
  -derivedDataPath "${DERIVED_DATA}" \
  -archivePath "${ARCHIVE_PATH}" \
  DEVELOPMENT_TEAM="${APPLE_TEAM_ID}" \
  CODE_SIGN_STYLE="${SIGNING_STYLE}" \
  CODE_SIGN_IDENTITY="${SIGNING_IDENTITY}" \
  OTHER_CODE_SIGN_FLAGS="--timestamp --options=runtime" \
  archive

verify_archive_bundle

echo "=== Exporting Developer ID signed KotoMac.app ==="
xcodebuild \
  -exportArchive \
  -archivePath "${ARCHIVE_PATH}" \
  -exportPath "${EXPORT_DIR}" \
  -exportOptionsPlist "${RENDERED_EXPORT_PLIST}"

EXPORTED_APP="${EXPORT_DIR}/KotoMac.app"
if [ ! -d "${EXPORTED_APP}" ]; then
  echo "ERROR: Exported KotoMac.app missing at ${EXPORTED_APP}" >&2
  exit 1
fi

echo "=== Verifying Hardened Runtime code signature ==="
codesign --verify --deep --strict --verbose=2 "${EXPORTED_APP}"
spctl --assess --type execute --verbose=4 "${EXPORTED_APP}" || true

APP_VERSION="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${EXPORTED_APP}/Contents/Info.plist")"
ZIP_PATH="${OUTPUT_DIR}/KotoMac-${APP_VERSION}.zip"
rm -f "${ZIP_PATH}"
ditto -c -k --keepParent "${EXPORTED_APP}" "${ZIP_PATH}"

if [ "${SKIP_NOTARIZE}" -eq 0 ]; then
  echo "=== Submitting to Apple notarization service (xcrun notarytool) ==="
  if [ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]; then
    xcrun notarytool submit "${ZIP_PATH}" --keychain-profile "${NOTARY_KEYCHAIN_PROFILE}" --wait
  elif [ -n "${ASC_API_KEY_PATH:-}" ] && [ -n "${ASC_API_KEY_ID:-}" ] && [ -n "${ASC_API_ISSUER_ID:-}" ]; then
    xcrun notarytool submit "${ZIP_PATH}" \
      --key "${ASC_API_KEY_PATH}" \
      --key-id "${ASC_API_KEY_ID}" \
      --issuer "${ASC_API_ISSUER_ID}" \
      --wait
  else
    echo "ERROR: Set NOTARY_KEYCHAIN_PROFILE or (ASC_API_KEY_PATH + ASC_API_KEY_ID + ASC_API_ISSUER_ID), or pass --skip-notarize" >&2
    exit 1
  fi

  echo "=== Stapling notarization ticket ==="
  xcrun stapler staple "${EXPORTED_APP}"
  xcrun stapler validate "${EXPORTED_APP}"
  rm -f "${ZIP_PATH}"
  ditto -c -k --keepParent "${EXPORTED_APP}" "${ZIP_PATH}"
fi

if [ "${CREATE_DMG}" -eq 1 ]; then
  DMG_PATH="${OUTPUT_DIR}/KotoMac-${APP_VERSION}.dmg"
  rm -f "${DMG_PATH}"
  hdiutil create -volname "Koto" -srcfolder "${EXPORTED_APP}" -ov -format UDZO "${DMG_PATH}"
  codesign --sign "${SIGNING_IDENTITY}" --timestamp "${DMG_PATH}"
  if [ "${SKIP_NOTARIZE}" -eq 0 ]; then
    if [ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]; then
      xcrun notarytool submit "${DMG_PATH}" --keychain-profile "${NOTARY_KEYCHAIN_PROFILE}" --wait
    else
      xcrun notarytool submit "${DMG_PATH}" \
        --key "${ASC_API_KEY_PATH}" \
        --key-id "${ASC_API_KEY_ID}" \
        --issuer "${ASC_API_ISSUER_ID}" \
        --wait
    fi
    xcrun stapler staple "${DMG_PATH}"
  fi
  echo "Packaged DMG: ${DMG_PATH}"
fi

echo "=== KotoMac Developer ID release artifact ready: ${ZIP_PATH} ==="
