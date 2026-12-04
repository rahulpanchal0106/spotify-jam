#!/usr/bin/env bash
# Build the release APK — one command.
#
#   cd mobile && bash scripts/build-apk.sh
#
# Why the copy: this workspace sits under a deep Windows path, and once CMake
# generates its object paths the autolinked modules blow past the 260-character
# limit ("ninja: error: Stat(...): Filename longer than 260 characters"). Java
# resolves subst drives back to the real path, so the only reliable fix is to
# build from a genuinely short directory — %TEMP%\jam-apk\mobile.
#
# Output: mobile/dist/spotify-jam-<version>-arm64.apk
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version="$(node -p "require('$(cygpath -m "$here" 2>/dev/null || echo "$here")/app.json').expo.version" 2>/dev/null || echo 1.0.0)"

export JAVA_HOME="${JAVA_HOME:-/c/Program Files/Java/jdk-17.0.12}"
export ANDROID_HOME="${ANDROID_HOME:-$LOCALAPPDATA/Android/Sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
# Node 22 is needed only for the gradle -> expo export:embed step; putting it on
# PATH for npm breaks nvm4w's npm shim, so it is exported just before Gradle.
NODE22_DIR="/c/Users/rahul/AppData/Local/nvm/v22.20.0"
export NODE_OPTIONS=

build_root="${JAM_BUILD_DIR:-$LOCALAPPDATA/Temp/jam-apk}"
build="$build_root/mobile"
mkdir -p "$build_root"

echo "== copying sources to $build"
MSYS2_ARG_CONV_EXCL='*' robocopy "$(cygpath -w "$here")" "$(cygpath -w "$build")" \
  /E /R:1 /W:1 /NFL /NDL /NJH /NJS \
  /XD node_modules "android\\app\\build" "android\\build" "android\\.gradle" "android\\app\\.cxx" dist \
  > /dev/null 2>&1 || true
[ -f "$build/package.json" ] || { echo "copy failed: $build/package.json missing" >&2; exit 1; }

echo "== installing dependencies"
cd "$build"
# The temp copy keeps its node_modules between builds, so "only install when the
# folder is missing" shipped stale modules after a dependency was added (e.g.
# @expo/vector-icons) and Metro failed with "Unable to resolve module". Track the
# lockfile hash inside node_modules and reinstall whenever it changes.
lock_hash="$(sha1sum package-lock.json 2>/dev/null | cut -d' ' -f1)"
if [ ! -d node_modules ] || [ "$(cat node_modules/.jam-lock-hash 2>/dev/null)" != "$lock_hash" ]; then
  npm install --omit=dev --no-audit --no-fund
  printf '%s' "$lock_hash" > node_modules/.jam-lock-hash
fi

# Patch expo-audio: disable ExoPlayer's live playback speed control, which
# speeds up the track to chase an imagined live edge on our progressive stream.
echo "== patching expo-audio (disable live speed-up)"
expodir="node_modules/expo-audio/android/src/main/java/expo/modules/audio"
mkdir -p "$expodir"
cat > "$expodir/NoLiveSpeedControl.kt" <<'EOF'
package expo.modules.audio

import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.LivePlaybackSpeedControl

@UnstableApi
class NoLiveSpeedControl : LivePlaybackSpeedControl {
  override fun setLiveConfiguration(liveConfiguration: MediaItem.LiveConfiguration) {}
  override fun setTargetLiveOffsetOverrideUs(offsetUs: Long) {}
  override fun notifyRebuffer() {}
  override fun getAdjustedPlaybackSpeed(currentLiveOffsetUs: Long, targetLiveOffsetUs: Long): Float = 1.0f
  override fun getTargetLiveOffsetUs(): Long = 0L
}
EOF
ak="node_modules/expo-audio/android/src/main/java/expo/modules/audio/AudioPlayer.kt"
if ! grep -q "setLivePlaybackSpeedControl" "$ak"; then
  perl -0pi -e 's/    \.build\(\),\n  appContext = appContext,/    .setLivePlaybackSpeedControl(NoLiveSpeedControl())\n    .build(),\n  appContext = appContext,/' "$ak"
fi

# The perl anchor above depends on expo-audio's source layout. If a dependency
# bump changes it, the substitution silently does nothing and the shipped APK
# goes back to speeding the stream up to chase the live edge - fail loudly.
if ! grep -q "setLivePlaybackSpeedControl" "$ak"; then
  echo "error: the expo-audio live-speed patch did not apply (AudioPlayer.kt changed upstream)." >&2
  echo "       Fix the patch in scripts/build-apk.sh before shipping this APK." >&2
  exit 1
fi

printf 'sdk.dir=%s\n' "$(cygpath -m "$ANDROID_HOME")" > android/local.properties

if [ ! -f "$build/credentials/keystore.properties" ]; then
  echo "warning: credentials/keystore.properties missing — the APK will use the debug key" >&2
fi

echo "== building"
cd android
export PATH="$NODE22_DIR:$PATH"
./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a "$@"

apk="$build/android/app/build/outputs/apk/release/app-release.apk"
[ -f "$apk" ] || { echo "build finished but $apk is missing" >&2; exit 1; }

mkdir -p "$here/dist"
out="$here/dist/spotify-jam-$version-arm64.apk"
cp "$apk" "$out"
echo ""
echo "APK:  $out"
ls -lh "$out" | awk '{print "size: "$5}'
