cd /data/local/tmp/bo
export LD_LIBRARY_PATH=$PWD/lib HOME=$PWD/home TMPDIR=$PWD/tmp
export U=postgres://postgres:postgres@127.0.0.1:55440/postgres
now() { date +%s%3N; }
rss() { for p in "$@"; do [ -n "$p" ] && awk -v p=$p '/VmRSS|VmHWM/{printf "%s %s %d MB  ", p, $1, $2/1024} END{print ""}' /proc/$p/status 2>/dev/null; done; }
