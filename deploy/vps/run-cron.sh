#!/bin/sh
# One run of the light job queue, for billing-cron.service (installed as /usr/local/lib/billing/run-cron.sh).
# Calls this machine's own /api/cron; tries the second instance when the first is restarting (deploys roll them).
# The secret goes to curl on stdin (-K -), never on its command line where `ps` would show it.
[ -n "${JOB_RUNNER_SECRET:-}" ] || { echo "JOB_RUNNER_SECRET is not set in /etc/billing/billing.env" >&2; exit 1; }
for p in 3101 3102; do
  if printf 'header = "Authorization: Bearer %s"\n' "$JOB_RUNNER_SECRET" | curl -fsS -m 280 -X POST -K - "http://127.0.0.1:$p/api/cron"; then
    echo
    exit 0
  fi
done
exit 1
