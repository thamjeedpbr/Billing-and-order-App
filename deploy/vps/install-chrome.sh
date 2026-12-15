#!/usr/bin/env bash
# Chrome + Arabic fonts for the e-invoice PDF (src/lib/print/html-pdf.ts). Run as root; setup.sh runs it too. Safe to re-run.
#   bash deploy/vps/install-chrome.sh
# Google's own .deb: Ubuntu's `chromium` is a snap, which can't run inside the app's hardened service. The package adds
# Google's apt source, so `apt upgrade` keeps it current. The app starts Chrome for one PDF at a time and closes it, so
# nothing runs in between; its memory counts against billing.slice. Ends by making a PDF under the app's own limits.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "Google has no Chrome package for $(uname -m): install a Chromium and set PDF_CHROME=<path> in /etc/billing/billing.env"; exit 1; }
CHROME=/opt/google/chrome/chrome
export NEEDRESTART_SUSPEND=1 NEEDRESTART_MODE=l # a shared server: installing this must not restart anyone's services

if [ ! -x "$CHROME" ]; then
  echo "==> Google Chrome"
  TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  chmod 755 "$TMP" # apt reads the file as its own user
  curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o "$TMP/chrome.deb"
  apt-get update -q >/dev/null
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$TMP/chrome.deb" >/dev/null
fi
echo "==> Arabic fonts"
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends fonts-noto-core fontconfig >/dev/null
"$CHROME" --version
echo "    Arabic font: $(fc-match ':lang=ar' family)"

# Chrome's own sandbox needs user namespaces, which Ubuntu 24.04+ allows only to programs with an AppArmor profile:
# Ubuntu ships one for this path (/etc/apparmor.d/chrome). Test it the way the app runs it: same user, same hardening.
echo "==> test PDF, as the app would make it"
systemd-run --quiet --wait --pipe --collect --slice=billing.slice -p User=billing -p Group=billing -p NoNewPrivileges=yes -p PrivateTmp=yes \
  -p ProtectSystem=full -p ProtectHome=yes -p ProtectKernelTunables=yes -p ProtectControlGroups=yes -p RuntimeMaxSec=60 \
  /bin/sh -c 'export HOME=$(mktemp -d) && cd "$HOME" && '"$CHROME"' --headless --disable-gpu --disable-dev-shm-usage --user-data-dir="$HOME/p" --print-to-pdf="$HOME/t.pdf" "data:text/html,<p>invoice</p>" 2>err; head -c 5 t.pdf 2>/dev/null | grep -q %PDF- || { cat err; exit 1; }' \
  && echo "    OK — E-invoice PDF works on this server" \
  || { echo "    FAILED: Chrome could not make a PDF as user 'billing' (see above). The rest of the app is not affected."; exit 1; }
