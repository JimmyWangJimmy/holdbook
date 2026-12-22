#!/usr/bin/env bash
# Start only our own private PostgreSQL cluster and application. Requires Linux,
# a non-root user, PostgreSQL tools, Java 21 and Node 22 on PATH, and mvn package.
set -euo pipefail
cd "$(dirname "$0")"
test "$(id -u)" -ne 0
umask 077
export STATE_DIR=$(mktemp -d)
export PGHOST=$STATE_DIR PGPORT=55584 PGUSER=ledger PGDATABASE=postgres
export DB_URL=jdbc:postgresql://127.0.0.1:55584/postgres DB_USER=ledger
export DB_PASSWORD=$(openssl rand -hex 24) LEDGER_TOKEN=$(openssl rand -hex 24)
export PGPASSWORD=$DB_PASSWORD
initdb -D "$STATE_DIR/data" -U ledger -A scram-sha-256 --pwfile=<(echo "$DB_PASSWORD") --locale=C --encoding=UTF8 >"$STATE_DIR/init.log"
pg_ctl -D "$STATE_DIR/data" -l "$STATE_DIR/pg.log" -o "-h 127.0.0.1 -p 55584 -k $STATE_DIR -c shared_buffers=16MB" start
cleanup(){
  if [ -n "${app:-}" ]; then kill "$app" 2>/dev/null || true; wait "$app" || true; fi
  if [ -n "${locker:-}" ];then kill "$locker" 2>/dev/null || true;fi
  pg_ctl -D "$STATE_DIR/data" stop -m fast
}
trap cleanup EXIT
boot(){
  SERVER_ADDRESS=127.0.0.1 SERVER_PORT=18781 java -Xmx192m -jar ../target/holdbook-0.1.0.jar >"$STATE_DIR/boot.log" 2>&1 &
  app=$!
  for i in $(seq 1 60);do
    kill -0 "$app"
    if curl -fs http://127.0.0.1:18781/actuator/health >/dev/null;then return;fi
    sleep 1
  done
  exit 1
}
boot
psql -X -v ON_ERROR_STOP=1 -c 'BEGIN; LOCK TABLE block_journal IN SHARE MODE; SELECT pg_sleep(12); ROLLBACK;' >/dev/null &
locker=$!
waitFor(){
  for i in $(seq 1 60);do
    if [ "$(psql -XAtc "$1")" = t ];then return;fi
    sleep .075
  done
  echo "fault precondition missing";exit 1
}
waitFor "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE relation='block_journal'::regclass AND mode='ShareLock' AND granted)"
node crash-fixture.mjs prepare >"$STATE_DIR/client.log" 2>&1 &
client=$!
waitFor "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'INSERT INTO block_journal%')"
echo 'journal_insert_blocked=true'
start=$(date +%s%3N)
kill -KILL "$app"
wait "$app" 2>/dev/null || true
app=''
wait "$client" || true
boot
echo "health_after_kill_ms=$(( $(date +%s%3N) - start ))"
wait "$locker"; locker=''
node crash-fixture.mjs recover
