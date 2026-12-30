#!/usr/bin/env bash
# Is every file of a desktop release here? Run before publishing (desktop-release.yml): check-release.sh <dir> <version> <windows|mac>
# (windows = the Windows files and the tablet APK; the Mac files are published after them, on their own).
# A release without latest.yml / latest-mac.yml stops installed apps from finding updates (0.2.74 first went out Mac-only).
set -euo pipefail
DIR="$1"; V="$2"; BAD=0
case "$3" in
  windows) FEED=latest.yml; FILES=("Quikpair-ERP-Setup-$V.exe" "Quikpair-ERP-Setup-$V.exe.blockmap" "Quikpair-ERP-$V.apk") ;;
  mac) FEED=latest-mac.yml; FILES=("Quikpair-ERP-$V-mac-"{arm64,x64}.{dmg,zip}{,.blockmap}) ;;
  *) echo "::error::windows or mac?"; exit 1 ;;
esac
miss() { echo "::error::$1"; BAD=1; }
for F in "$FEED" "${FILES[@]}"; do
  [ -s "$DIR/$F" ] || miss "missing from the release: $F"
done
# the update feed must name this version and only files that are here
if [ -s "$DIR/$FEED" ]; then
  tr -d '\r' < "$DIR/$FEED" | grep -qxF "version: $V" || miss "$FEED is not for version $V"
  while read -r U; do [ -s "$DIR/$U" ] || miss "$FEED names a file that isn't here: $U"; done \
    < <(tr -d '\r' < "$DIR/$FEED" | sed -n 's/^ *- url: *//p')
fi
if [ "$BAD" = 1 ]; then
  echo "::error::The $3 files were not published. Use \"Re-run all jobs\" (not \"Re-run failed jobs\", which can leave out files built in an earlier attempt)."
  exit 1
fi
echo "All $3 files of $V are here."
