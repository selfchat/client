#!/usr/bin/env bash
# Builds selfchat for Android as a signed release APK, ready to install.
#
#   pnpm build:android          # for phones (arm64)
#   pnpm build:android x86_64   # for an emulator
#
# Windows (Git Bash). Needs the Android tools (see android-env.sh). The APK
# is signed with signing/selfchat.jks, made the first time. Keep that folder
# safe and out of Git: a phone only updates to a build signed with the same
# key, and without it people would have to uninstall, losing their account.
set -euo pipefail
source "$(dirname "$0")/android-env.sh"

case "${1:-arm64}" in
  arm64)  RUST=aarch64-linux-android ABI=arm64-v8a TARGET=aarch64 FLAVOR=Arm64 ;;
  x86_64) RUST=x86_64-linux-android  ABI=x86_64    TARGET=x86_64  FLAVOR=X86_64 ;;
  *) echo "Usage: pnpm build:android [arm64|x86_64]"; exit 1 ;;
esac
VERSION="$(node -p 'require(process.argv[1]).version' "$(cygpath -m "$ROOT/package.json")")"
TOOLS="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | tail -1)"
KEY="$A/signing/selfchat.jks" PASSWORD="$A/signing/password.txt"

if [ ! -f "$KEY" ]; then
  mkdir -p "$A/signing"
  node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))' > "$PASSWORD"
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEY" -storetype PKCS12 -storepass:file "$PASSWORD" \
    -alias selfchat -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=selfchat"
fi

# Tauri fails to link the library in on Windows (see copy_library), so an old
# library mustn't pass for a new one.
cd "$ROOT"
rm -f "$CARGO_TARGET_DIR/$RUST/release/libselfchat_app_lib.so"
pnpm tauri android build --apk --split-per-abi --target "$TARGET" || true
rm -rf "$ROOT/src-tauri/gen/android/app/src/main/jniLibs"
copy_library "$RUST" release "$ABI"

cd "$ROOT/src-tauri/gen/android"
./gradlew.bat "assemble${FLAVOR}Release" -x "rustBuild${FLAVOR}Release" -q
UNSIGNED="$(find app/build/outputs/apk -path "*elease*" -iname "*${1:-arm64}*unsigned.apk" | head -1)"
[ -n "$UNSIGNED" ] || { echo "Gradle made no APK."; exit 1; }

mkdir -p "$A/apks"
APK="$A/apks/selfchat-$VERSION-android-${1:-arm64}.apk"
"$TOOLS/zipalign.exe" -f -P 16 4 "$UNSIGNED" "$APK"
"$TOOLS/apksigner.bat" sign --ks "$KEY" --ks-pass "file:$PASSWORD" "$APK"
"$TOOLS/apksigner.bat" verify "$APK"
rm -f "$APK.idsig"
echo "Built $APK"
