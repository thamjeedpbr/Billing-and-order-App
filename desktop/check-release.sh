#!/usr/bin/env bash
# Is every file of a desktop release here? Run before publishing (desktop-release.yml): check-release.sh <dir> <version>
# A release without latest.yml / latest-mac.yml stops installed apps from finding updates (0.2.74 first went out Mac-only).
set -euo pipefail
DIR="$1"; V="$2"; BAD=0
miss() { echo "::error::$1"; BAD=1; }
for F in "Quikpair-ERP-Setup-$V.exe" "Quikpair-ERP-Setup-$V.exe.blockmap" latest.yml latest-mac.yml "Quikpair-ERP-$V.apk" \
  "Quikpair-ERP-$V-mac-"{arm64,x64}.{dmg,zip}{,.blockmap}; do
  [ -s "$DIR/$F" ] || miss "missing from the release: $F"
done
# the update feeds must name this version and only files that are here
for F in latest.yml latest-mac.yml; do
  [ -s "$DIR/$F" ] || continue
  tr -d '\r' < "$DIR/$F" | grep -qxF "version: $V" || miss "$F is not for version $V"
  while read -r U; do [ -s "$DIR/$U" ] || miss "$F names a file that isn't here: $U"; done \
    < <(tr -d '\r' < "$DIR/$F" | sed -n 's/^ *- url: *//p')
done
if [ "$BAD" = 1 ]; then
  echo "::error::Nothing was published. Use \"Re-run all jobs\" (not \"Re-run failed jobs\", which can leave out files built in an earlier attempt)."
  exit 1
fi
echo "All files of $V are here."
