#!/usr/bin/env bash
# One-time setup of the billing app on the Quikpair VPS. Run as root from a checkout (or a copy) of deploy/vps:
#   scp -r deploy/vps quikpair:/tmp/billing-setup && ssh quikpair 'bash /tmp/billing-setup/setup.sh erp.quikpair.com'
# Safe to re-run. Touches nothing of Quikpair: its own user, its own Node copy (/opt/billing-node — the system node and
# PHP are left alone), its own systemd slice/units and its own nginx site file. nginx is only reloaded after `nginx -t`.
set -euo pipefail
DOMAIN=${1:?usage: setup.sh <domain, e.g. erp.quikpair.com>}
HERE=$(cd "$(dirname "$0")" && pwd)
APP=/var/www/billing
NODE_DIR=/opt/billing-node
[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }

echo "==> user 'billing'"
id billing >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /usr/sbin/nologin billing

echo "==> folders"
mkdir -p "$APP/releases" "$APP/shared/static" /etc/billing
chown root:root "$APP" "$APP/releases" "$APP/shared" "$APP/shared/static"

echo "==> Node.js 22 in $NODE_DIR (private copy)"
if ! "$NODE_DIR/bin/node" -v 2>/dev/null | grep -q '^v22\.'; then
  case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) echo "unsupported arch $(uname -m)"; exit 1 ;; esac
  BASE=https://nodejs.org/dist/latest-v22.x
  TMP=$(mktemp -d)
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  FILE=$(grep -oE "node-v22\.[0-9.]+-linux-$ARCH\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c -)
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  tar -xJf "$TMP/$FILE" -C "$NODE_DIR" --strip-components=1
  rm -rf "$TMP"
fi
"$NODE_DIR/bin/node" -v

echo "==> environment file"
if [ ! -f /etc/billing/billing.env ]; then
  install -m 0640 -o root -g billing "$HERE/billing.env.example" /etc/billing/billing.env
  echo "    created /etc/billing/billing.env — FILL IN the empty values before the first deploy"
else
  echo "    /etc/billing/billing.env exists — left as is"
fi

echo "==> systemd slice + units + job timer"
install -m 0644 "$HERE/billing.slice" /etc/systemd/system/billing.slice
install -m 0644 "$HERE/billing@.service" /etc/systemd/system/billing@.service
install -m 0644 "$HERE/billing-cron.service" /etc/systemd/system/billing-cron.service
install -m 0644 "$HERE/billing-cron.timer" /etc/systemd/system/billing-cron.timer
install -D -m 0755 "$HERE/run-cron.sh" /usr/local/lib/billing/run-cron.sh
install -m 0644 "$HERE/billing-keepalive.service" /etc/systemd/system/billing-keepalive.service
install -m 0644 "$HERE/billing-keepalive.timer" /etc/systemd/system/billing-keepalive.timer
install -D -m 0755 "$HERE/run-keepalive.sh" /usr/local/lib/billing/run-keepalive.sh
systemctl daemon-reload
# started by the first deploy (there is no release to run yet); enabled so they come back after a reboot
systemctl enable billing@3101 billing@3102 >/dev/null
# light jobs every 5 minutes, from this machine (replaces the Cloudflare billing-cron Worker's schedule)
systemctl enable --now billing-cron.timer >/dev/null
# every night: `select 1` on every database (control, each business, each log database) — docs/12 §4
systemctl enable --now billing-keepalive.timer >/dev/null

echo "==> self-update (Super admin › Updates, \`billing-update\`; deploy/vps/UPDATES.md)"
command -v git >/dev/null || { echo "    installing git"; apt-get install -y git >/dev/null; }
# builds run as their own user: it can read the code it fetched, not the app's settings or the running releases
id billing-build >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/billing-build --shell /usr/sbin/nologin billing-build
install -d -m 0750 -o billing-build -g billing-build /var/lib/billing-build /var/lib/billing-build/.ssh
if [ ! -f /var/lib/billing-build/.ssh/id_ed25519 ]; then
  runuser -u billing-build -- ssh-keygen -q -t ed25519 -N "" -C "billing-update@$(hostname)" -f /var/lib/billing-build/.ssh/id_ed25519
fi
# the spool: the app (user billing) may only drop a request into inbox/; status, logs and history are root's
install -d -m 0755 -o root -g root /var/lib/billing-update /var/lib/billing-update/logs
install -d -m 0770 -o root -g billing /var/lib/billing-update/inbox
[ -f /etc/billing/update.env ] || install -m 0600 -o root -g root "$HERE/update.env.example" /etc/billing/update.env
install -D -m 0755 "$HERE/update-runner.mjs" /usr/local/lib/billing/update-runner.mjs
install -m 0755 "$HERE/billing-update" /usr/local/bin/billing-update
install -m 0644 "$HERE/billing-update.service" /etc/systemd/system/billing-update.service
install -m 0644 "$HERE/billing-update.path" /etc/systemd/system/billing-update.path
systemctl daemon-reload
systemctl enable --now billing-update.path >/dev/null

echo "==> Chrome for the e-invoice PDF (Saudi bills)"
bash "$HERE/install-chrome.sh" || echo "    not set up — everything else works; run deploy/vps/install-chrome.sh again later"

echo "==> nginx site ($DOMAIN)"
if [ -d /etc/nginx/sites-available ]; then
  SITE=/etc/nginx/sites-available/billing
  sed "s/__DOMAIN__/$DOMAIN/g" "$HERE/nginx-billing.conf" > "$SITE.new"
  # keep certbot's HTTPS edits on a re-run: only write the file the first time
  if [ -f "$SITE" ]; then rm "$SITE.new"; echo "    $SITE exists — left as is"; else mv "$SITE.new" "$SITE"; fi
  ln -sfn "$SITE" /etc/nginx/sites-enabled/billing
  nginx -t && systemctl reload nginx
else
  echo "    no /etc/nginx/sites-available — add deploy/vps/nginx-billing.conf to your nginx config by hand"
fi

echo "==> companies' own web addresses (docs/45)"
bash "$HERE/install-domains.sh" || echo "    not set up yet — run deploy/vps/install-domains.sh after the main address has HTTPS"

cat <<EOF

Done. Next:
  1. Fill in /etc/billing/billing.env (DATABASE_URL, SUPABASE_SERVICE_ROLE_KEY, JOB_RUNNER_SECRET, DB_CRED_KEY, DEPLOYMENT_LICENCE …)
  2. Point DNS for $DOMAIN at this server, then:  certbot --nginx -d $DOMAIN
  3. Updates — either:
     a. from this server (no GitHub Actions minutes): add this key to GitHub › the repository › Settings › Deploy keys
        (read-only), check BILLING_REPO in /etc/billing/update.env, then  sudo billing-update  (or Super admin › Updates):
$(sed 's/^/          /' /var/lib/billing-build/.ssh/id_ed25519.pub)
     b. from CI: add the GitHub secrets VPS_SSH_HOST / VPS_SSH_USER / VPS_SSH_KEY (and VPS_SSH_PORT if not 22), push to main.
EOF
