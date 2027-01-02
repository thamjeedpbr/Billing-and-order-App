#!/usr/bin/env bash
# Companies' own web addresses (docs/45). Run as root from deploy/vps, once the release that has /api/cron/addresses is
# live; setup.sh runs it too. Safe to re-run. Adds its own nginx file only; the other sites are not touched.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }
command -v certbot >/dev/null || { echo "certbot is not installed"; exit 1; }
[ -f /etc/letsencrypt/options-ssl-nginx.conf ] || { echo "run certbot --nginx for the main address first"; exit 1; }
install -D -m 0644 "$HERE/nginx-billing-app.conf" /etc/nginx/snippets/billing-app.conf
install -D -m 0755 "$HERE/domains-runner.mjs" /usr/local/lib/billing/domains-runner.mjs
install -m 0644 "$HERE/billing-domains.service" /etc/systemd/system/billing-domains.service
install -m 0644 "$HERE/billing-domains.timer" /etc/systemd/system/billing-domains.timer
[ -f /etc/billing/cloudflare.env ] || install -m 0600 -o root -g root "$HERE/cloudflare.env.example" /etc/billing/cloudflare.env
systemctl daemon-reload
systemctl enable --now billing-domains.timer >/dev/null
echo "Addresses are set up every 3 minutes. Log: journalctl -u billing-domains -n 30"
