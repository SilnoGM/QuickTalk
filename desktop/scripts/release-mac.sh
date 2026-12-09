#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."

# 三端版本由仓库根 VERSION 统一管理；先校验再打包。
node ../scripts/version.mjs check
PROFILE="${APPLE_KEYCHAIN_PROFILE:-quicktalk-notary}"
IDENTITY="${QT_SIGN_IDENTITY:-Developer ID Application: GUANGDA LI (MPQKFUQU26)}"
VERSION="$(tr -d '[:space:]' < ../VERSION)"
if ! [[ "$PROFILE" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "invalid notary profile: ${PROFILE}" >&2
  exit 1
fi
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "invalid version: ${VERSION}" >&2
  exit 1
fi
if [[ "$IDENTITY" == *$'\n'* ]]; then
  echo "invalid signing identity" >&2
  exit 1
fi
APP_NAME="QuickTalk-千树聊单助手"
DMG="dist/QuickTalk-${VERSION}-arm64.dmg"
ZIP="dist/QuickTalk-${VERSION}-arm64.zip"
MOUNT_DIR="$(mktemp -d /tmp/quicktalk-dmg.XXXXXX)"
ZIP_CHECK_DIR="$(mktemp -d /tmp/quicktalk-zip.XXXXXX)"
MOUNTED=0

cleanup() {
  if [ "$MOUNTED" -eq 1 ]; then
    hdiutil detach "$MOUNT_DIR" >/dev/null 2>&1 || true
  fi
  rmdir "$MOUNT_DIR" >/dev/null 2>&1 || true
  rm -rf "$ZIP_CHECK_DIR"
}
trap cleanup EXIT

echo "== QuickTalk macOS ${VERSION} release =="
echo "profile: ${PROFILE}"
echo "identity: ${IDENTITY}"

if ! xcrun notarytool history --keychain-profile "$PROFILE" >/dev/null 2>&1; then
  echo "notary profile unavailable: ${PROFILE}" >&2
  echo "run: xcrun notarytool store-credentials \"${PROFILE}\" --apple-id <id> --team-id MPQKFUQU26" >&2
  exit 1
fi

npm run typecheck
npm run build
APPLE_KEYCHAIN_PROFILE="$PROFILE" npx electron-builder --mac --arm64 --publish never

if [ ! -f "$DMG" ] || [ ! -f "$ZIP" ]; then
  echo "missing artifacts: $DMG or $ZIP" >&2
  exit 1
fi

echo "== sign DMG =="
codesign \
  --sign "$IDENTITY" \
  --identifier "com.qianshu.quicktalk.dmg" \
  --timestamp \
  --force \
  "$DMG"
codesign --verify --verbose=2 "$DMG"

echo "== notarize DMG =="
xcrun notarytool submit "$DMG" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$DMG"
xcrun stapler validate "$DMG"

echo "== verify app in DMG =="
hdiutil attach -nobrowse -readonly -mountpoint "$MOUNT_DIR" "$DMG" >/dev/null
MOUNTED=1
APP="$MOUNT_DIR/${APP_NAME}.app"
/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist"
xcrun stapler validate "$APP"
spctl -a -vv "$APP"
hdiutil detach "$MOUNT_DIR" >/dev/null
MOUNTED=0

echo "== verify app in ZIP =="
ditto -x -k "$ZIP" "$ZIP_CHECK_DIR"
ZIP_APP="$ZIP_CHECK_DIR/${APP_NAME}.app"
xcrun stapler validate "$ZIP_APP"
spctl -a -vv "$ZIP_APP"

echo "== verify DMG =="
hdiutil verify "$DMG" >/dev/null
spctl -a -t open --context context:primary-signature -vv "$DMG"

# electron-builder 在重签/装订之前就写好了 latest-mac.yml，dmg 的 size/sha512 会失真；
# 按最终文件回写，手工下载才能照清单校验。应用内更新走 zip，不受影响。
node scripts/fix-mac-manifest.mjs
# dmg 的 blockmap 是装订前算的，已与最终文件不匹配；MacUpdater 只对 zip 走差分，直接删掉避免误用。
rm -f "dist/QuickTalk-${VERSION}-arm64.dmg.blockmap"

# 保留 blockmap，应用内更新才能走差分下载。
ARTIFACTS=("$DMG" "$ZIP")
if [ -f "dist/QuickTalk-${VERSION}-x64-setup.exe" ]; then
  ARTIFACTS+=("dist/QuickTalk-${VERSION}-x64-setup.exe")
fi
shasum -a 256 "${ARTIFACTS[@]}" | tee "dist/SHA256SUMS-${VERSION}.txt"

echo "== done =="
echo "$DMG"
echo "$ZIP"
