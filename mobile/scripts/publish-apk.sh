#!/usr/bin/env bash
# Publish the built APK as a permanent download link (GitHub Releases).
#
#   cd mobile
#   bash scripts/publish-apk.sh --create-repo   # first time: makes the repo, pushes, releases
#   bash scripts/publish-apk.sh                 # later: just adds the new APK to a release
#
# Requires the GitHub CLI (`gh`) logged in: `gh auth login`.
# The repo is public by design — a private repo's download links need a GitHub
# login, which defeats the point of a link you can text to someone. The keystore
# and .env files are git-ignored, so nothing secret is published.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root="$(cd "$here/.." && pwd)"
version="$(node -p "require('$(cygpath -m "$here" 2>/dev/null || echo "$here")/app.json').expo.version")"
apk="$here/dist/spotify-jam-$version-arm64.apk"
repo_name="${REPO_NAME:-spotify-jam}"

command -v gh >/dev/null || { echo "install GitHub CLI first: winget install GitHub.cli" >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "run 'gh auth login' first" >&2; exit 1; }

if [ ! -f "$apk" ]; then
  echo "No APK yet at $apk" >&2
  echo "Build it first:  bash scripts/build-apk.sh" >&2
  exit 1
fi

cd "$root"

if [ "${1:-}" = "--create-repo" ]; then
  if [ ! -d .git ]; then
    echo "== git init"
    git init -q -b main
  fi
  git add -A
  git commit -qm "Spotify Jam $version" || echo "(nothing new to commit)"
  if gh repo view "$repo_name" >/dev/null 2>&1; then
    echo "== remote repo exists, pushing"
    git remote get-url origin >/dev/null 2>&1 || git remote add origin "$(gh repo view "$repo_name" --json url -q .url).git"
    git push -u origin main
  else
    echo "== creating public repo $repo_name"
    gh repo create "$repo_name" --public --source=. --push \
      --description "Private 2-person synced Spotify jam: Windows host relays audio, Android guest listens"
  fi
fi

if ! git remote get-url origin >/dev/null 2>&1; then
  echo "This folder is not a GitHub repo yet. Run once:" >&2
  echo "  bash scripts/publish-apk.sh --create-repo" >&2
  exit 1
fi

repo="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
tag="v$version"
asset="spotify-jam-$version-arm64.apk"

if gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
  echo "== release $tag exists, replacing the APK"
  gh release upload "$tag" "$apk#$asset" --repo "$repo" --clobber
else
  echo "== creating release $tag"
  gh release create "$tag" "$apk#$asset" --repo "$repo" \
    --title "Spotify Jam $version" \
    --notes "Android app (arm64). Install it, then open the join link your host shares."
fi

url="$(gh release view "$tag" --repo "$repo" --json assets -q ".assets[] | select(.name==\"$asset\") | .url")"
echo ""
echo "Permanent install link:"
echo "  $url"
echo ""
echo "Share that link (or a QR of it). It stays valid until you delete the release."
