#!/usr/bin/env bash
# Runs ON the VPS, called by CI (.github/workflows/ci.yml → deploy-vps) with a bundle built on the GitHub runner —
# nothing is built here, so a deploy costs Quikpair a few seconds of disk work, not minutes of CPU/RAM.
#   release.sh <bundle.tgz> <git sha>
# Unpacks into releases/<time>-<sha>, points `current` at it, restarts billing@3101 then billing@3102 (each must pass
# /api/health before the next one goes), and puts everything back if one fails. Keeps the live release and the one
# before it (for rollback.sh) — nothing older.
set -euo pipefail
TGZ=${1:?bundle}; REV=${2:?sha}
APP=/var/www/billing
PORTS=(3101 3102)
KEEP=2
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
# shellcheck disable=SC2012
ls -1dt "$APP"/releases/*/ | tail -n +$((KEEP + 1)) | while read -r old; do
  [ "$(readlink -f "$old")" = "$(readlink -f "$APP/current")" ] || $SUDO rm -rf "$old"
done
# chunks no release has written in 7 days (the cp above refreshes the live ones' dates)
low $SUDO find "$APP/shared/static" -type f -mtime +7 -delete
low $SUDO find "$APP/shared/static" -mindepth 1 -type d -empty -delete
rm -f "$TGZ"
echo "==> Live: ${REV:0:7}"
