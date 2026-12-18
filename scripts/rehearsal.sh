#!/usr/bin/env bash
# Local staging rehearsal: the production image, configured like Render staging, against
#   - its own PostgreSQL 16 server (port 54330) whose owner is NOT a superuser, as on Render,
#   - an S3-compatible server (SeaweedFS in Docker) standing in for Backblaze B2,
#   - a SIMULATED WorkOS (apps/api/test/fake-workos.ts) standing in for AuthKit.
# Runs the pre-deploy step, starts the server on http://localhost:10000, and can run the
# staging end-to-end test, a backup and a restore drill.
#
# Usage: scripts/rehearsal.sh up | e2e | backup | drill | down
# Needs: Docker, the image (docker build -t buildtandem:rehearsal .), PostgreSQL 16 binaries.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE="$ROOT/.data/rehearsal"; mkdir -p "$STATE"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PGDATA="$STATE/pg"; PGPORT=54330
IMAGE="${IMAGE:-buildtandem:rehearsal}"
as_pg() { if [ "$(id -u)" = "0" ]; then runuser -u postgres -- "$@"; else "$@"; fi; }

# Random secrets, made once per rehearsal (Render generates its own).
secret() { [ -f "$STATE/$1" ] || openssl rand -base64 36 | tr -d '\n' > "$STATE/$1"; cat "$STATE/$1"; }

env_file() {
  cat > "$STATE/env" <<EOF
NODE_ENV=production
DEPLOY_ENV=staging
PUBLIC_ORIGIN=http://localhost:10000
PORT=10000
DATABASE_ADMIN_URL=postgres://bt_owner:$(secret owner_pw | tr '/+' '_-')@127.0.0.1:$PGPORT/buildtandem
APP_DB_PASSWORD=$(secret app_db_pw)
DATABASE_SSL=off
SESSION_SECRET=$(secret session)
FILE_SIGNING_SECRET=$(secret files)
DEVICE_KEY_SECRET=$(secret device)
DEVICE_KEY_ID=k1
BACKUP_ENCRYPTION_KEY=$(secret backup)
AUTH_MODE=workos
WORKOS_CLIENT_ID=client_fake_rehearsal
WORKOS_API_KEY=sk_test_fake_rehearsal_key_000000000000
WORKOS_API_BASE=http://127.0.0.1:8790
ALLOWED_EMAILS=@rehearsal.test
STORAGE_DRIVER=s3
S3_ENDPOINT=http://127.0.0.1:8333
S3_REGION=us-east-1
S3_BUCKET=bt-staging-files
S3_ACCESS_KEY_ID=bt_test_key
S3_SECRET_ACCESS_KEY=bt_test_secret_0123456789
BACKUP_S3_BUCKET=bt-staging-backups
BACKUP_S3_ACCESS_KEY_ID=bt_test_key
BACKUP_S3_SECRET_ACCESS_KEY=bt_test_secret_0123456789
RENDER_GIT_COMMIT=$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo rehearsal)
EOF
}

db_up() {
  if [ ! -f "$PGDATA/PG_VERSION" ]; then
    mkdir -p "$PGDATA"; [ "$(id -u)" = "0" ] && chown -R postgres "$STATE"
    as_pg "$PGBIN/initdb" -D "$PGDATA" -U postgres --auth=trust -E UTF8 >/dev/null
    printf "listen_addresses = '127.0.0.1'\nport = $PGPORT\n" >> "$PGDATA/postgresql.conf"
  fi
  as_pg "$PGBIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1 || as_pg "$PGBIN/pg_ctl" -D "$PGDATA" -l "$STATE/pg.log" -w start >/dev/null
  # Like a hosted database: one owner login that is not a superuser.
  "$PGBIN/psql" -h 127.0.0.1 -p $PGPORT -U postgres -qtA -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='bt_owner') THEN
    CREATE ROLE bt_owner LOGIN NOSUPERUSER CREATEDB CREATEROLE NOBYPASSRLS PASSWORD '$(secret owner_pw | tr '/+' '_-')';
  END IF;
END \$\$;
SELECT 'CREATE DATABASE buildtandem OWNER bt_owner' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='buildtandem')\gexec
SQL
}

s3_up() {
  CFG="$ROOT/.data/s3"; mkdir -p "$CFG"
  echo '{"identities":[{"name":"app","credentials":[{"accessKey":"bt_test_key","secretKey":"bt_test_secret_0123456789"}],"actions":["Admin","Read","Write","List","Tagging"]}]}' > "$CFG/s3.json"
  if ! docker ps --format '{{.Names}}' | grep -qx bt-s3; then
    docker rm -f bt-s3 >/dev/null 2>&1 || true
    docker run -d --name bt-s3 --network host -v "$CFG:/cfg" chrislusf/seaweedfs:latest server -dir=/data -s3 -s3.port=8333 -s3.config=/cfg/s3.json -ip=127.0.0.1 >/dev/null
    for _ in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:8333/ && break; sleep 1; done; sleep 3
  fi
  (cd "$ROOT/apps/api" && node --input-type=module -e "
import { S3Client, CreateBucketCommand } from '@aws-sdk/client-s3';
const s3 = new S3Client({ region: 'us-east-1', endpoint: 'http://127.0.0.1:8333', forcePathStyle: true, credentials: { accessKeyId: 'bt_test_key', secretAccessKey: 'bt_test_secret_0123456789' } });
for (const b of ['bt-staging-files', 'bt-staging-backups']) await s3.send(new CreateBucketCommand({ Bucket: b })).catch(() => {});
")
}

workos_up() {
  if ! curl -s -o /dev/null http://127.0.0.1:8790/; then
    (cd "$ROOT" && setsid nohup npx tsx apps/api/test/fake-workos.ts > "$STATE/fake-workos.log" 2>&1 < /dev/null &)
    for _ in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:8790/ && break; sleep 1; done
  fi
}

ops() { docker run --rm --network host --env-file "$STATE/env" "$IMAGE" node dist/ops.mjs "$@"; }

case "${1:-}" in
  up)
    db_up; s3_up; workos_up; env_file
    echo "== pre-deploy (as Render runs it before every deploy)"; ops predeploy
    docker rm -f bt-staging >/dev/null 2>&1 || true
    docker run -d --name bt-staging --network host --env-file "$STATE/env" "$IMAGE" >/dev/null
    for _ in $(seq 1 30); do curl -sf http://localhost:10000/api/health >/dev/null && break; sleep 1; done
    curl -s http://localhost:10000/api/health; echo; echo "staging rehearsal running on http://localhost:10000" ;;
  e2e) cd "$ROOT" && E2E_BASE_URL=http://localhost:10000 npx playwright test --trace off --config e2e/staging.config.ts ;;
  backup) env_file; ops backup && ops verify-backup ;;
  drill) env_file; ops restore-drill ;;
  ops) shift; env_file; ops "$@" ;;
  down)
    docker rm -f bt-staging >/dev/null 2>&1 || true
    pkill -f "fake-workos.ts" 2>/dev/null || true
    as_pg "$PGBIN/pg_ctl" -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
    echo "rehearsal stopped (S3 container bt-s3 left running; docker rm -f bt-s3 to remove)" ;;
  *) echo "usage: $0 up|e2e|backup|drill|ops <cmd>|down"; exit 1 ;;
esac
