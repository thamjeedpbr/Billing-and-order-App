#!/usr/bin/env bash
# Runs in CI after `BUILD_TARGET=node next build`: packs the standalone server into dist/billing.tgz for release.sh.
#   billing/server.js + node_modules   Next.js standalone (pnpm's relative symlinks kept — resolving them breaks module lookup)
#   billing/.next/static, public       assets (nginx serves .next/static itself, from shared/static)
#   billing/deploy/vps                 these scripts, so rollback.sh is on the server
set -euo pipefail
[ -f .next/standalone/server.js ] || { echo "no .next/standalone/server.js — build with BUILD_TARGET=node"; exit 1; }
rm -rf dist && mkdir -p dist/billing/.next dist/billing/deploy
cp -a .next/standalone/. dist/billing/
cp -r .next/static dist/billing/.next/static
[ -d public ] && cp -r public dist/billing/public
cp -r deploy/vps dist/billing/deploy/vps
# the server's settings come from /etc/billing/billing.env only
find dist/billing -maxdepth 1 -name '.env*' -delete
git rev-parse HEAD > dist/billing/REVISION
tar -C dist -czf dist/billing.tgz billing
du -sh dist/billing dist/billing.tgz
