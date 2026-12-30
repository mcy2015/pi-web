#!/usr/bin/env bash
# Rebuild "Pi Web Server.app" (packaging/macos) and swap it into /Applications
# in one step, replacing the older bundle named "Pi Web.app". This is the
# app-era replacement for the old service upgrade
# (`npm i -g @mcy2015/pi-web && launchctl kickstart ...`): launchd is retired,
# the fork's Mac app serves 30141 (2026-12-19, docs/fork-upstream-touchpoints.md).
#
#   scripts/update-mac-app.sh              # bundle the PUBLISHED @mcy2015/pi-web
#                                          # at this checkout's version (path A)
#   scripts/update-mac-app.sh --local      # bundle THIS working tree via npm pack
#                                          # (path B; runs a production build first)
#   scripts/update-mac-app.sh --no-restart # build + install, do not restart the app
#   ARCH=x64 scripts/update-mac-app.sh      # build for Intel (default: arm64)
#
# Version numbers are NOT touched here: --local relies on build-app.sh's
# payload-id timestamp to invalidate the runtime cache; publishing a version is
# scripts/release-fork.sh's job (the only sanctioned place that bumps and runs a
# production build). --local runs its own production build for the tarball only.
#
# The swap+restart runs as a detached launchd job, NOT in this shell: if the
# person upgrading is chatting inside a pi-web session, that session is a child
# of the running app, and killing the app from here would kill the script
# mid-swap. The detached job survives and finishes the swap; the chat drops, as
# expected when the service restarts. nodejs.org is SNI-flaky on this network,
# so the Node.js runtime the app bundles is fetched with a mirror fallback and
# cached in ~/.cache/pi-web-mac-app.
set -euo pipefail

cd "$(dirname "$0")/.."
repo="$(pwd)"

LOCAL=0
RESTART=1
for a in "$@"; do
  case "$a" in
    --local) LOCAL=1 ;;
    --no-restart) RESTART=0 ;;
    -h|--help) sed -n '2,26p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 64 ;;
  esac
done

arch="${ARCH:-arm64}"
case "$arch" in arm64|x64) ;; *) echo "ARCH must be arm64 or x64" >&2; exit 64 ;; esac

node_version="$(tr -d '[:space:]' < packaging/node-version)"
cache="$HOME/.cache/pi-web-mac-app"
node_dir="$cache/node-v$node_version-darwin-$arch"
pkg_name="node-v$node_version-darwin-$arch"

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die()  { printf '\n\033[31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

# ---- the Node.js runtime the app bundles: nodejs.org first, mirror fallback ----
ensure_node() {
  [ -x "$node_dir/bin/node" ] && { note "cached: $node_dir"; return; }
  mkdir -p "$cache"
  local shasums got=""
  shasums="$(mktemp)"
  # checksums: prefer the official file, fall back to the mirror's copy of it.
  for u in "https://nodejs.org/dist/v$node_version/SHASUMS256.txt" \
           "https://registry.npmmirror.com/-/binary/node/v$node_version/SHASUMS256.txt"; do
    if curl -fsSL --max-time 30 "$u" -o "$shasums" 2>/dev/null; then got="$u"; break; fi
  done
  [ -n "$got" ] || { rm -f "$shasums"; die "cannot fetch SHASUMS256.txt from nodejs.org or the mirror"; }
  case "$got" in
    *nodejs.org*) note "checksums: official nodejs.org" ;;
    *) note "checksums: mirror copy (nodejs.org unreachable) — the mirror mirrors the official file" ;;
  esac
  for u in "https://nodejs.org/dist/v$node_version/$pkg_name.tar.gz" \
           "https://registry.npmmirror.com/-/binary/node/v$node_version/$pkg_name.tar.gz"; do
    note "trying $u"
    if curl -fsSL --max-time 300 "$u" -o "$cache/$pkg_name.tar.gz" 2>/dev/null \
       && ( cd "$cache" && grep " $pkg_name.tar.gz\$" "$shasums" | shasum -a 256 -c - >/dev/null 2>&1 ); then
      tar -xzf "$cache/$pkg_name.tar.gz" -C "$cache"
      rm -f "$cache/$pkg_name.tar.gz" "$shasums"
      note "Node.js $node_version ready"
      return
    fi
  done
  rm -f "$cache/$pkg_name.tar.gz" "$shasums"
  die "no Node.js $node_version passed sha256 from nodejs.org or the mirror"
}

# ---- what to bundle ----
tarball=""
# --local's tarball is a means, not a product: however the run ends (a failed step, Ctrl-C,
# --no-restart), it does not stay in the checkout. Left behind it is an untracked file, and
# release-fork.sh refuses to release from a tree that is not clean.
cleanup_tarball() {
  if [ -n "$tarball" ] && [ -f "$tarball" ]; then rm -f "$tarball"; fi
}
trap cleanup_tarball EXIT
if [ "$LOCAL" = 1 ]; then
  step "[1/4] production build of this working tree (npm pack needs a production .next)"
  [ -z "$(git status --porcelain)" ] || note "working tree has uncommitted changes — bundled as-is (--local does not require a clean tree)"
  npm run build
  step "[2/4] npm pack"
  tarball="$repo/$(npm pack --silent | tail -1)"
  # release the production .next so a later `npm run dev` is not polluted (AGENTS.md).
  rm -rf .next
  note "tarball: ${tarball##*/} (repo .next cleaned)"
else
  step "[1/4] bundling the published @mcy2015/pi-web@$(node -p "require('$repo/package.json').version")"
  note "publish a new npm version first (scripts/release-fork.sh) to actually change what this fetches"
fi

step "[*] Node.js runtime the app will bundle"
ensure_node

step "[3/4] build Pi Web Server.app ($arch)"
export NODE_DIR="$node_dir" ARCH="$arch"
[ -n "$tarball" ] && export PI_WEB_TARBALL="$tarball"
packaging/macos/build-app.sh

built_app="$repo/packaging/macos/out/Pi Web Server.app"
[ -d "$built_app" ] || die "build produced no app at: $built_app"

if [ "$RESTART" = 0 ]; then
  step "[4/4] --no-restart: leaving the running app alone"
  note "new app at: $built_app"
  note "install later: pkill -f 'Pi Web.*app/Contents/MacOS/PiWeb'; rm -rf '/Applications/Pi Web.app' '/Applications/Pi Web Server.app'; cp -R '$built_app' /Applications/; open -a '/Applications/Pi Web Server.app'"
  printf '\n\033[32mBuilt (not installed): %s\033[0m\n' "$built_app"
  exit 0
fi

# ---- swap+restart, detached from this process tree ----
step "[4/4] swap into /Applications and restart (detached; a pi-web chat here will drop)"
helper="/tmp/pi-web-update-restart.$(id -u).sh"
cat > "$helper" <<EOF
#!/bin/bash
pkill -f 'Pi Web.app/Contents/MacOS/PiWeb' 2>/dev/null || true
pkill -f 'Pi Web Server.app/Contents/MacOS/PiWeb' 2>/dev/null || true
sleep 2
rm -rf "/Applications/Pi Web.app" "/Applications/Pi Web Server.app"
cp -R "$built_app" "/Applications/Pi Web Server.app"
# wait for 30141 to free (the old server to release it) before relaunching.
for i in 1 2 3 4 5 6 7 8 9 10; do
  curl -s -m 1 -o /dev/null http://127.0.0.1:30141/ || break
  sleep 1
done
open -a "/Applications/Pi Web Server.app"
launchctl remove com.mcy.piweb-update-restart 2>/dev/null || true
EOF
chmod +x "$helper"
launchctl remove com.mcy.piweb-update-restart 2>/dev/null || true
launchctl submit -l com.mcy.piweb-update-restart -- /bin/bash "$helper"

printf '\n\033[32mSwap scheduled.\033[0m The app restarts in a few seconds; the first launch\ncopies the new runtime (~10-20s), then http://127.0.0.1:30141 is live.\n'
printf 'This pi-web session (if any) will drop — that is expected. Reopen in the browser.\n'
[ "$LOCAL" = 1 ] && note "bundled THIS working tree (uncommitted included); not an npm release."
