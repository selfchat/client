#!/usr/bin/env bash
# selfchat on an Android emulator, in dev mode: the app's screens load live
# from the dev server (`pnpm dev:browser`), so a change to the UI shows on
# the phone at once; only Rust changes need this script again.
#
#   pnpm dev:browser            # in another terminal, first
#   bash scripts/android-dev.sh # starts the emulator if needed, builds, installs, opens
#
# Windows (Git Bash). Needs, once: the Android SDK with an emulator and an
# x86_64 system image, an AVD, the NDK, and OpenSSL built for Android
# (see the paths below; change them with environment variables).
set -euo pipefail

SDK="${ANDROID_HOME:-D:/Android/Sdk}"
NDK="${NDK_HOME:-$SDK/ndk/27.2.12479018}"
AVD="${SELFCHAT_AVD:-selfchat-phone}"
export ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK" ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-D:/Android/avd}"
export NDK_HOME="$NDK" ANDROID_NDK_HOME="$NDK" ANDROID_NDK_ROOT="$NDK" ANDROID_NDK="$NDK"
export CMAKE_MAKE_PROGRAM="${CMAKE_MAKE_PROGRAM:-C:/Strawberry/c/bin/ninja.exe}"
export CARGO_TARGET_DIR="${ANDROID_TARGET_DIR:-D:/selfchat-target-android}"
export X86_64_LINUX_ANDROID_OPENSSL_DIR="${X86_64_LINUX_ANDROID_OPENSSL_DIR:-D:/android-openssl/x86_64}"
export OPENSSL_STATIC=1 OPENSSL_NO_VENDOR=1
export PATH="$SDK/platform-tools:$SDK/emulator:/c/Strawberry/c/bin:$PATH"
ADB="$SDK/platform-tools/adb.exe"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# The emulator, unless one is running.
if ! "$ADB" devices | grep -q "^emulator-.*device$"; then
  "$SDK/emulator/emulator.exe" -avd "$AVD" -no-boot-anim -no-snapshot-save >/dev/null 2>&1 &
  "$ADB" wait-for-device
  until [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 2; done
fi

# The phone reaches the dev server as its own localhost:1420. The dev server
# may listen on IPv6 only; a small forwarder covers IPv4.
"$ADB" reverse tcp:1420 tcp:1420 >/dev/null
if ! curl -s -o /dev/null http://127.0.0.1:1420/; then
  node -e 'const n=require("net");n.createServer(c=>{const s=n.connect(1420,"::1");c.pipe(s).pipe(c);c.on("error",()=>s.destroy());s.on("error",()=>c.destroy())}).listen(1420,"127.0.0.1")' &
fi

# Build the Rust side in dev mode. Tauri then tries to link the library in
# with a symlink, which Windows refuses without Developer Mode: copy it.
cd "$ROOT"
pnpm tauri android dev "$AVD" --host 127.0.0.1 --no-dev-server-wait --no-watch --config '{"build":{"beforeDevCommand":""}}' || true
SO="$CARGO_TARGET_DIR/x86_64-linux-android/debug/libselfchat_app_lib.so"
[ -f "$SO" ] || { echo "The Rust build failed; see above."; exit 1; }
LIBS="$ROOT/src-tauri/gen/android/app/src/main/jniLibs/x86_64"
mkdir -p "$LIBS"
"$NDK/toolchains/llvm/prebuilt/windows-x86_64/bin/llvm-strip.exe" --strip-debug -o "$LIBS/libselfchat_app_lib.so" "$SO"

cd "$ROOT/src-tauri/gen/android"
./gradlew.bat installX86_64Debug -x rustBuildX86_64Debug -q
"$ADB" shell am force-stop app.selfchat
"$ADB" shell am start -n app.selfchat/.MainActivity >/dev/null
echo "selfchat is open on the emulator. UI changes load live; run this again after Rust changes."
