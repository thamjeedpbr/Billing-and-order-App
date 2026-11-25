#!/bin/sh
# Nightly keep-alive, for billing-keepalive.service (installed as /usr/local/lib/billing/run-keepalive.sh): asks the app
# to run `select 1` on every database (control, each business's own, each log database) so none pauses for being idle.
# The secret goes to curl on stdin (-K -), never on its command line where `ps` would show it.
[ -n "${JOB_RUNNER_SECRET:-}" ] || { echo "JOB_RUNNER_SECRET is not set in /etc/billing/billing.env" >&2; exit 1; }
for p in 3101 3102; do
  if printf 'header = "Authorization: Bearer %s"\n' "$JOB_RUNNER_SECRET" | curl -sS -m 280 -X POST -K - -w '\nHTTP %{http_code}\n' "http://127.0.0.1:$p/api/cron/keepalive" | tee /dev/stderr | grep -q '^HTTP 200$'; then
    exit 0
  fi
done
exit 1
