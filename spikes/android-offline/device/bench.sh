. /data/local/tmp/bo/env.sh
P=$(cat tmp/pg.pid)
mem() { awk '/VmRSS|VmHWM|VmSwap|RssAnon|RssFile/{printf "%s %d MB  ", $1, $2/1024} END{print ""}' /proc/$P/status; }
echo "before: $(mem)"
( while kill -0 $P 2>/dev/null; do awk '/VmRSS/{r=$2} /VmSwap/{s=$2} END{print int(r/1024), int(s/1024)}' /proc/$P/status; sleep 0.5; done > tmp/mem.trace ) &
T=$!
SPIKE_DB=$U BILLS=${1:-60} ./node tools/bench.cjs > tmp/bench.out 2>&1
kill $T 2>/dev/null
tail -12 tmp/bench.out
echo "after:  $(mem)"
echo "rss MB samples (rss swap): $(tr '\n' ';' < tmp/mem.trace | cut -c1-400)"
grep -E 'MemAvailable|SwapTotal|SwapFree' /proc/meminfo | tr '\n' ' '; echo
