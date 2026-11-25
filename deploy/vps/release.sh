#!/usr/bin/env bash
# Runs ON the VPS, called by the self-update (update-runner.mjs, after it built the bundle) or by CI
# (.github/workflows/ci.yml → deploy-vps, with a bundle built on the GitHub runner).
#   release.sh <bundle.tgz> <git sha>
# Unpacks into releases/<time>-<sha>, points `current` at it, restarts billing@3101 then billing@3102 (each must pass
# /api/health before the next one goes), and puts everything back if one fails. After a successful release it keeps
# the live release and the one that was live before it (for rollback.sh) — nothing older — and deletes the bundle.
set -euo pipefail
TGZ=${1:?bundle}; REV=${2:?sha}
APP=${BILLING_APP_DIR:-/var/www/billing}
PORTS=(3101 3102)
SUDO=; [ "$(id -u)" -eq 0 ] || SUDO="sudo -n"
low() { nice -n 19 ionice -c3 "$@"; }   # disk work at idle priority so Quikpair doesn't feel it

REL=$APP/releases/$(date +%Y%m%d%H%M%S)-${REV:0:7}
# `current` must be a link the deploy owns; a folder made by hand there is set aside (never deleted) and isn't a rollback target
if [ -d "$APP/current" ] && [ ! -L "$APP/current" ]; then
  echo "==> $APP/current is a plain folder, not a release link — moving it to current.manual-$(date +%s)"
  $SUDO mv "$APP/current" "$APP/current.manual-$(date +%s)"
fi
PREV=; [ -L "$APP/current" ] && PREV=$(readlink -f "$APP/current")
echo "==> Release ${REV:0:7} → $REL"

$SUDO mkdir -p "$REL"
low $SUDO tar -xzf "$TGZ" -C "$REL" --strip-components=1 --no-same-owner
$SUDO mkdir -p "$REL/.next/cache" && $SUDO chown billing:billing "$REL/.next/cache"
# build files are content-hashed: merge them into the shared folder nginx serves (old pages keep finding theirs)
low $SUDO cp -r "$REL/.next/static/." "$APP/shared/static/"

switch() { $SUDO ln -sfn "$1" "$APP/current.new" && $SUDO mv -Tf "$APP/current.new" "$APP/current"; }
healthy() {
  for _ in $(seq 1 40); do
    curl -fsS -m 3 "http://127.0.0.1:$1/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

switch "$REL"
restarted=()
for p in "${PORTS[@]}"; do
  echo "==> Restart billing@$p"
  $SUDO systemctl restart "billing@$p"
  restarted+=("$p")
  if ! healthy "$p"; then
    echo "!! billing@$p failed its health check — last log lines:"
    $SUDO journalctl -u "billing@$p" -n 40 --no-pager || true
    if [ -n "$PREV" ] && [ -d "$PREV" ]; then
      echo "==> Rolling back to $(basename "$PREV")"
      # its build files are kept by the clean-up below, but make sure (a release from before that rule)
      # Never let this copy stop the rollback (set -e): a full disk is a likely reason the release failed at all.
      if [ -d "$PREV/.next/static" ]; then
        low $SUDO cp -r "$PREV/.next/static/." "$APP/shared/static/" || echo "!! couldn't copy $(basename "$PREV")'s build files — rolling back anyway"
      fi
      switch "$PREV"
      for q in "${restarted[@]}"; do $SUDO systemctl restart "billing@$q"; done
      $SUDO rm -rf "$REL"
    else
      # first deploy: nothing to go back to — stop rather than crash-loop (usually /etc/billing/billing.env isn't filled in)
      for q in "${PORTS[@]}"; do $SUDO systemctl stop "billing@$q" || true; done
    fi
    exit 1
  fi
done

echo "==> Clean up"
# Keep exactly two releases: this one and the one that was live before it (what rollback.sh goes back to). Chosen by
# name, not by folder date: after a rollback the newest folder is the release that was rolled back FROM, and keeping
# it by date would delete the good one.
LIVE=$(readlink -f "$APP/current")
for old in "$APP"/releases/*/; do
  [ -d "$old" ] || continue
  old=$(readlink -f "$old")
  [ "$old" = "$LIVE" ] || [ "$old" = "$PREV" ] || { echo "    removing $(basename "$old")"; $SUDO rm -rf "$old"; }
done
# Build files: keep what the two kept releases use (a rollback finds its pages' files), and for a day anything else,
# so a browser tab still open on an older build can load its chunks. Everything else goes.
KEEPLIST=$(mktemp)
for r in "$LIVE" "$PREV"; do
  [ -n "$r" ] && [ -d "$r/.next/static" ] && (cd "$r/.next/static" && find . -type f) >> "$KEEPLIST"
done
LC_ALL=C sort -u -o "$KEEPLIST" "$KEEPLIST"
(cd "$APP/shared/static" && low $SUDO find . -type f -mmin +1440) | LC_ALL=C sort | LC_ALL=C comm -23 - "$KEEPLIST" | while read -r f; do
  $SUDO rm -f "$APP/shared/static/$f"
done
rm -f "$KEEPLIST"
low $SUDO find "$APP/shared/static" -mindepth 1 -type d -empty -delete
rm -f "$TGZ"
echo "==> Live: ${REV:0:7}"
