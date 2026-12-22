#!/usr/bin/env bash
# selfchat on an Android emulator, in dev mode: the app's screens load live
# from the dev server (`pnpm dev:browser`), so a change to the UI shows on
# the phone at once; only Rust changes need this script again.
#
#   pnpm dev:browser            # in another terminal, first
#   bash scripts/android-dev.sh # starts the emulator if needed, builds, installs, opens
#
# Windows (Git Bash). Needs, once: the Android tools (see android-env.sh) and
# an emulator phone called selfchat-phone (or SELFCHAT_AVD).
set -euo pipefail
source "$(dirname "$0")/android-env.sh"

AVD="${SELFCHAT_AVD:-selfchat-phone}"
ADB="$SDK/platform-tools/adb.exe"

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

# Build the Rust side in dev mode. Tauri fails to link it in on Windows
# (see copy_library), so an old library mustn't pass for a new one.
cd "$ROOT"
rm -f "$CARGO_TARGET_DIR/x86_64-linux-android/debug/libselfchat_app_lib.so"
pnpm tauri android dev "$AVD" --host 127.0.0.1 --no-dev-server-wait --no-watch --config '{"build":{"beforeDevCommand":""}}' || true
copy_library x86_64-linux-android debug x86_64

cd "$ROOT/src-tauri/gen/android"
./gradlew.bat installX86_64Debug -x rustBuildX86_64Debug -q
"$ADB" shell am force-stop app.selfchat
"$ADB" shell am start -n app.selfchat/.MainActivity >/dev/null
echo "selfchat is open on the emulator. UI changes load live; run this again after Rust changes."
