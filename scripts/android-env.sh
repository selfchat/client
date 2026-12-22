# Where the Android tools and builds are, for android-dev.sh and
# android-build.sh (Windows, Git Bash). Sourced, not run.
#
# One folder holds everything: ~/.selfchat-android, or SELFCHAT_ANDROID_HOME.
# It can be a link (`mklink /J`) to a folder on a bigger drive, and must be
# one when that folder's name has a space: the SDK's tools break on spaces.
#
#   Sdk/              the Android SDK: platform-tools, emulator, build-tools,
#                     the NDK and a system image
#   android-openssl/  OpenSSL built for Android: aarch64/ and x86_64/
#   avd/              the emulator's phones
#   target/, gradle/  what Rust and Gradle build and download
#   signing/          the key release builds are signed with
#   apks/             finished builds
A="${SELFCHAT_ANDROID_HOME:-$(cygpath -m "$HOME")/.selfchat-android}"
case "$A" in *" "*) echo "The path to the Android folder can't have a space: $A"; exit 1;; esac

SDK="${ANDROID_HOME:-$A/Sdk}"
NDK="${NDK_HOME:-$SDK/ndk/27.2.12479018}"
[ -d "$NDK" ] || { echo "The Android NDK isn't at $NDK. See scripts/android-env.sh."; exit 1; }
export ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK" ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$A/avd}"
export ANDROID_USER_HOME="${ANDROID_USER_HOME:-$A/android-home}" GRADLE_USER_HOME="${GRADLE_USER_HOME:-$A/gradle}"
export NDK_HOME="$NDK" ANDROID_NDK_HOME="$NDK" ANDROID_NDK_ROOT="$NDK" ANDROID_NDK="$NDK"
export CMAKE_MAKE_PROGRAM="${CMAKE_MAKE_PROGRAM:-C:/Strawberry/c/bin/ninja.exe}"
export CARGO_TARGET_DIR="${ANDROID_TARGET_DIR:-$A/target}"
export AARCH64_LINUX_ANDROID_OPENSSL_DIR="${AARCH64_LINUX_ANDROID_OPENSSL_DIR:-$A/android-openssl/aarch64}"
export X86_64_LINUX_ANDROID_OPENSSL_DIR="${X86_64_LINUX_ANDROID_OPENSSL_DIR:-$A/android-openssl/x86_64}"
export OPENSSL_STATIC=1 OPENSSL_NO_VENDOR=1
export PATH="$(cygpath -u "$SDK")/platform-tools:$(cygpath -u "$SDK")/emulator:/c/Strawberry/c/bin:$PATH"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Tauri links the Rust library into the Android project with a symlink, which
# Windows refuses without Developer Mode: copy it instead.
#   copy_library <rust target> <debug|release> <android abi>
copy_library() {
  local so="$CARGO_TARGET_DIR/$1/$2/libselfchat_app_lib.so" libs="$ROOT/src-tauri/gen/android/app/src/main/jniLibs/$3"
  local strip=--strip-debug
  [ "$2" = release ] && strip=--strip-unneeded
  [ -f "$so" ] || { echo "The Rust build failed; see above."; exit 1; }
  mkdir -p "$libs"
  "$NDK/toolchains/llvm/prebuilt/windows-x86_64/bin/llvm-strip.exe" $strip -o "$libs/libselfchat_app_lib.so" "$so"
}
