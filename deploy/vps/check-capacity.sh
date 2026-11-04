#!/usr/bin/env bash
# Read-only capacity check for the shared VPS (Quikpair backend + this app). Changes nothing, installs nothing.
#   scp deploy/vps/check-capacity.sh quikpair:/tmp/ && ssh quikpair 'bash /tmp/check-capacity.sh'
# Samples CPU for SAMPLE_SECONDS (default 60) — run it at a busy hour for a meaningful number.
set -uo pipefail
SAMPLE_SECONDS=${SAMPLE_SECONDS:-60}
# What the billing app is allowed (billing.slice): 1 core, memory capped at 4 GB; it normally uses ~0.5–1 GB.
BILLING_CORES=1
BILLING_EXPECTED_MB=1024
BILLING_MAX_MB=4096

hr() { printf '\n== %s\n' "$1"; }

hr "Machine"
echo "host:     $(hostname)  ($(. /etc/os-release 2>/dev/null; echo "${PRETTY_NAME:-?}"))"
echo "cpu:      $(nproc) cores — $(lscpu 2>/dev/null | awk -F: '/Model name/{gsub(/^ +/,"",$2); print $2; exit}')"
echo "uptime:   $(uptime)"
free -m
swapon --show 2>/dev/null || true
df -h / /var 2>/dev/null | awk 'NR==1 || !seen[$0]++'

CORES=$(nproc)
TOTAL_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
AVAIL_MB=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)

hr "CPU over ${SAMPLE_SECONDS}s (vmstat)"
# us+sy = busy, wa = waiting on disk, st = stolen by the VPS host
vmstat 5 $((SAMPLE_SECONDS / 5 + 1)) | tee /tmp/.vmstat.$$ | tail -n +3 >/dev/null
read -r BUSY WA ST PEAK < <(awk 'NR>3 {b=$13+$14; s+=b; w+=$16; t+=$17; n++; if (b>p) p=b} END {printf "%d %d %d %d", s/n, w/n, t/n, p}' /tmp/.vmstat.$$)
rm -f /tmp/.vmstat.$$
echo "average busy: ${BUSY}%  (peak ${PEAK}%)   io-wait: ${WA}%   steal: ${ST}%"
USED_CORES=$(awk -v b="$BUSY" -v c="$CORES" 'BEGIN{printf "%.1f", b*c/100}')
PEAK_CORES=$(awk -v b="$PEAK" -v c="$CORES" 'BEGIN{printf "%.1f", b*c/100}')
echo "≈ ${USED_CORES} of ${CORES} cores in use on average, ${PEAK_CORES} at peak"

hr "Load average history (1/5/15 min)"
cat /proc/loadavg
if command -v sar >/dev/null 2>&1; then
  echo "-- sar: today's CPU (sysstat)"; sar -u 2>/dev/null | tail -n 8
  echo "-- sar: today's memory";       sar -r 2>/dev/null | tail -n 4
else
  echo "(sysstat not installed — no history; this run's sample is all we have)"
fi

hr "Top programs by CPU and memory (summed over processes)"
ps -eo comm=,pcpu=,rss= | awk '{c[$1]+=$2; m[$1]+=$3; n[$1]++} END {for (k in c) printf "%-22s %4d procs  %6.1f%% cpu  %6d MB\n", k, n[k], c[k], m[k]/1024}' \
  | sort -k4 -nr | head -15

hr "Quikpair stack"
for svc in $(systemctl list-units --type=service --no-legend --state=running 2>/dev/null | awk '{print $1}' | grep -E 'php.*fpm|nginx|apache|mysql|mariadb|postgres|redis|supervisor|horizon|node|pm2' ); do
  printf '%-28s %s\n' "$svc" "$(systemctl show "$svc" -p MemoryCurrent --value 2>/dev/null | awk '{ if ($1 ~ /^[0-9]+$/) printf "%d MB", $1/1048576; else print "" }')"
done
for f in /etc/php/*/fpm/pool.d/*.conf; do
  [ -f "$f" ] || continue
  echo "-- $f"; grep -E '^\s*pm(\.max_children|\.start_servers|\.max_spare_servers)?\s*=' "$f"
done
FPM_AVG=$(ps -C "$(ps -eo comm= | grep -m1 -E '^php-fpm')" -o rss= 2>/dev/null | awk '{s+=$1; n++} END {if (n) printf "%d", s/n/1024}')
[ -n "${FPM_AVG:-}" ] && echo "php-fpm average worker: ${FPM_AVG} MB"

hr "Node.js (system) — the billing app uses its own copy in /opt/billing-node, this is only informational"
command -v node >/dev/null && node -v || echo "no system node"

hr "Ports the billing app wants (3101, 3102)"
for p in 3101 3102; do
  if ss -ltn "sport = :$p" 2>/dev/null | grep -q LISTEN; then echo "  $p: IN USE — pick other ports in deploy/vps/*"; else echo "  $p: free"; fi
done

hr "nginx sites"
ls /etc/nginx/sites-enabled/ 2>/dev/null || ls /etc/nginx/conf.d/ 2>/dev/null || echo "no nginx found"

hr "Verdict"
FREE_CORES=$(awk -v c="$CORES" -v u="$PEAK_CORES" 'BEGIN{printf "%.1f", c-u}')
LEFT_MB=$((AVAIL_MB - BILLING_EXPECTED_MB))
echo "RAM: ${AVAIL_MB} MB available of ${TOTAL_MB} MB; after the billing app (~${BILLING_EXPECTED_MB} MB typical) ≈ ${LEFT_MB} MB left."
echo "CPU: Quikpair peaked at ~${PEAK_CORES} cores in this sample → ${FREE_CORES} cores spare; the billing app is capped at ${BILLING_CORES}."
ok=1
if [ "$LEFT_MB" -lt 1024 ]; then echo "  ✗ less than 1 GB would be left — add swap/RAM or lower php-fpm pm.max_children first."; ok=0; fi
if awk -v f="$FREE_CORES" 'BEGIN{exit !(f < 1)}'; then echo "  ✗ under 1 spare core at peak — Quikpair already uses most of the CPU."; ok=0; fi
if [ "$ST" -gt 10 ]; then echo "  ! ${ST}% CPU steal — the VPS host is oversold; real capacity is lower than nproc says."; fi
if [ "$AVAIL_MB" -lt "$BILLING_MAX_MB" ]; then echo "  ! the 4 GB hard cap is more than is free; it is a ceiling, not a reservation — normal use stays near ${BILLING_EXPECTED_MB} MB."; fi
[ "$ok" -eq 1 ] && echo "  ✓ fits: deploy the billing app here (it runs at lower CPU priority than Quikpair when both are busy)."
