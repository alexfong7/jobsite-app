#!/usr/bin/env bash
# Local PostgreSQL for development. No Docker required (docker-compose.yml is an alternative).
# Usage: scripts/db.sh start|stop|reset|status
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PGBIN="${PGBIN:-$(dirname "$(command -v pg_ctl)")}"
DATA="$ROOT/.data/pg"
PORT="${PGPORT:-54329}"
LOG="$ROOT/.data/pg.log"

# PostgreSQL refuses to run as root; use the postgres OS user when we are root.
as_pg() { if [ "$(id -u)" = "0" ]; then runuser -u postgres -- "$@"; else "$@"; fi; }

init() {
  mkdir -p "$ROOT/.data"
  if [ ! -f "$DATA/PG_VERSION" ]; then
    mkdir -p "$DATA"; [ "$(id -u)" = "0" ] && chown -R postgres "$ROOT/.data"
    as_pg "$PGBIN/initdb" -D "$DATA" -U postgres --auth=trust -E UTF8 >/dev/null
    echo "listen_addresses = '127.0.0.1'" >> "$DATA/postgresql.conf"
    echo "port = $PORT" >> "$DATA/postgresql.conf"
  fi
}
start() {
  init
  if as_pg "$PGBIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then echo "postgres already running on $PORT"; else
    [ "$(id -u)" = "0" ] && touch "$LOG" && chown postgres "$LOG"
    as_pg "$PGBIN/pg_ctl" -D "$DATA" -l "$LOG" -w start >/dev/null; echo "postgres started on $PORT"; fi
  bootstrap
}
bootstrap() {
  # Two roles: owner (runs migrations, owns tables) and app (no ownership, no BYPASSRLS).
  as_pg "$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -qtA -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='jobsite_owner') THEN CREATE ROLE jobsite_owner LOGIN PASSWORD 'jobsite_owner_dev'; END IF;
  ALTER ROLE jobsite_owner CREATEDB; -- like a hosted database owner: lets the restore drill make a scratch database
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='jobsite_app') THEN CREATE ROLE jobsite_app LOGIN PASSWORD 'jobsite_app_dev' NOSUPERUSER NOBYPASSRLS; END IF;
END $$;
SELECT 'CREATE DATABASE jobsite OWNER jobsite_owner' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='jobsite')\gexec
SELECT 'CREATE DATABASE jobsite_test OWNER jobsite_owner' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='jobsite_test')\gexec
SQL
}
stop() { as_pg "$PGBIN/pg_ctl" -D "$DATA" -m fast stop >/dev/null 2>&1 && echo "postgres stopped" || echo "postgres not running"; }
case "${1:-}" in
  start) start ;;
  stop) stop ;;
  status) as_pg "$PGBIN/pg_ctl" -D "$DATA" status ;;
  reset) stop; rm -rf "$DATA"; start ;;
  *) echo "usage: $0 start|stop|reset|status"; exit 1 ;;
esac
