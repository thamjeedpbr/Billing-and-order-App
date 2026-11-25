#!/usr/bin/env bash
# Put the previous release (or a named one) back, one instance at a time. On the VPS:
#   bash /var/www/billing/current/deploy/vps/rollback.sh            # the release before the current one
#   bash rollback.sh 20261104120000-34452b2                          # a specific folder under releases/
# release.sh keeps two releases (the live one and the one before it), so "the release before" is the other folder.
set -euo pipefail
APP=${BILLING_APP_DIR:-/var/www/billing}
SUDO=; [ "$(id -u)" -eq 0 ] || SUDO="sudo -n"
CUR=$(readlink -f "$APP/current")
if [ -n "${1:-}" ]; then TARGET=$APP/releases/$1
else TARGET=$(ls -1dt "$APP"/releases/*/ 2>/dev/null | sed 's#/$##' | while read -r d; do readlink -f "$d"; done | grep -vxF "$CUR" | head -1 || true); fi
[ -n "$TARGET" ] && [ -d "$TARGET" ] || { echo "no such release: ${TARGET:-(none before $(basename "$CUR"))}"; ls -1t "$APP/releases"; exit 1; }

echo "==> $(basename "$CUR") → $(basename "$TARGET")"
# its pages ask for its own build files: make sure they are in the folder nginx serves (they may have been cleaned)
# (a copy that fails, e.g. on a full disk, must not stop the roll back: set -e)
if [ -d "$TARGET/.next/static" ]; then
  nice -n 19 ionice -c3 $SUDO cp -r "$TARGET/.next/static/." "$APP/shared/static/" || echo "!! couldn't copy $(basename "$TARGET")'s build files — rolling back anyway"
fi
$SUDO ln -sfn "$TARGET" "$APP/current.new" && $SUDO mv -Tf "$APP/current.new" "$APP/current"
for p in 3101 3102; do
  $SUDO systemctl restart "billing@$p"
  for _ in $(seq 1 40); do curl -fsS -m 3 "http://127.0.0.1:$p/api/health" >/dev/null 2>&1 && break; sleep 1; done
  echo "    billing@$p: $(curl -fsS -m 3 "http://127.0.0.1:$p/api/health" 2>/dev/null || echo DOWN)"
done
