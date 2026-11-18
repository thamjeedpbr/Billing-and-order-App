# usage: app-start.sh — full start as the tablet would do it: database, schema check, app server (the 2026-11-06 desktop build)
. /data/local/tmp/bo/env.sh
SECRET=${SECRET:?set SECRET to any throwaway value (the app server needs one)}
export NODE_FLAGS="--liftoff-only"
[ -f tmp/srv.pid ] && kill $(cat tmp/srv.pid) 2>/dev/null
[ -f tmp/pg.pid ] && kill $(cat tmp/pg.pid) 2>/dev/null
sleep 1; : > tmp/pg.log; : > tmp/srv.log
T0=$(now)
nohup ./node $NODE_FLAGS pglite/pg-server.mjs --port 55440 --data $PWD/data/srv --max 8 > tmp/pg.log 2>&1 &
echo $! > tmp/pg.pid
for i in $(seq 1 2400); do grep -q ready tmp/pg.log 2>/dev/null && break; sleep 0.05; done
T1=$(now)
(cd server && DATABASE_URL=$U DESKTOP_MIGRATIONS_DIR=$PWD/drizzle DESKTOP_NODE=P1 ../node boot.cjs 2>&1 | tail -1)
T2=$(now)
cd server/app
NODE_ENV=production APP_RUNTIME=desktop PORT=3317 HOSTNAME=127.0.0.1 DATABASE_URL=$U APP_SECRET=$SECRET JOB_RUNNER_SECRET=$SECRET DESKTOP_DATA_DIR=/data/local/tmp/bo/home NEXT_TELEMETRY_DISABLED=1 nohup ../../node server.js > ../../tmp/srv.log 2>&1 &
echo $! > ../../tmp/srv.pid
cd ../..
../bo/node -e "(async()=>{for(let i=0;i<600;i++){try{const r=await fetch('http://127.0.0.1:3317/api/health');if(r.ok){console.log(await r.text());return}}catch{}await new Promise(r=>setTimeout(r,50))}console.log('server did not answer');process.exit(1)})()"
T3=$(now)
echo "database open: $((T1-T0)) ms | schema check: $((T2-T1)) ms | server answering: $((T3-T2)) ms | TOTAL: $((T3-T0)) ms"
./node -e "(async()=>{for(const p of ['/','/login','/setup','/setup']){const t=performance.now();const r=await fetch('http://127.0.0.1:3317'+p,{redirect:'manual'});const b=await r.text();console.log(p,'->',r.status,r.headers.get('location')||'',b.length,'bytes',Math.round(performance.now()-t),'ms')}})()"
echo "database: $(rss $(cat tmp/pg.pid))"; echo "server:   $(rss $(cat tmp/srv.pid))"
grep -ciE 'error' tmp/srv.log; tail -3 tmp/srv.log
