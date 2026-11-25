#!/bin/sh
# Nightly keep-alive, for billing-keepalive.service (installed as /usr/local/lib/billing/run-keepalive.sh): asks the app
# to run `select 1` on every database (control, each business's own, each log database) so none pauses for being idle.
# The secret goes to curl on stdin (-K -), never on its command line where `ps` would show it. The reply is printed
# (stdout → the journal: journalctl -u billing-keepalive); under systemd there is no /dev/stderr to tee to.
[ -n "${JOB_RUNNER_SECRET:-}" ] || { echo "JOB_RUNNER_SECRET is not set in /etc/billing/billing.env" >&2; exit 1; }
for p in 3101 3102; do
  out=$(printf 'header = "Authorization: Bearer %s"\n' "$JOB_RUNNER_SECRET" | curl -sS -m 280 -X POST -K - -w '\nHTTP %{http_code}' "http://127.0.0.1:$p/api/cron/keepalive" 2>&1)
  echo "$out"
  case "$out" in *"HTTP 200") exit 0 ;; *"HTTP 503") exit 1 ;; esac # 503: the app answered, a database didn't — no retry
done
exit 1
