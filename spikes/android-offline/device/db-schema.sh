. /data/local/tmp/bo/env.sh
cd schema
t0=$(now)
DATABASE_URL=$U DESKTOP_MIGRATIONS_DIR=$PWD/drizzle DESKTOP_NODE=P1 ../node boot.cjs 2>&1 | tail -2
echo "schema (39 migrations + custom SQL + permissions): $(( $(now) - t0 )) ms"
DATABASE_URL=$U DATABASE_DIRECT_URL=$U SEED_ADMIN_AUTH_USER_ID=11111111-1111-4111-8111-111111111111 ../node ../tools/seed.cjs 2>&1 | tail -1
rss $(cat ../tmp/pg.pid)
