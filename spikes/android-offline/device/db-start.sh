# usage: db-start.sh <data dir name>   — (re)starts PGlite on 55440 with data in data/<name>
. /data/local/tmp/bo/env.sh
[ -f tmp/pg.pid ] && kill $(cat tmp/pg.pid) 2>/dev/null && sleep 1
: > tmp/pg.log
t0=$(now)
nohup ./node $NODE_FLAGS pglite/pg-server.mjs --port 55440 --data $PWD/data/$1 --max 8 > tmp/pg.log 2>&1 &
echo $! > tmp/pg.pid
for i in $(seq 1 1200); do grep -q ready tmp/pg.log 2>/dev/null && break; sleep 0.05; done
echo "PGlite start: $(( $(now) - t0 )) ms wall"; cat tmp/pg.log; rss $(cat tmp/pg.pid)
