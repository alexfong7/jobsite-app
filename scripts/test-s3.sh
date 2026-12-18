#!/usr/bin/env bash
# Runs the API test suite against an S3-compatible server (SeaweedFS in Docker), the way staging
# uses Backblaze B2: signed links, private bucket, Content-MD5 integrity checks.
# Usage: scripts/test-s3.sh            (needs Docker and the local database: npm run db:start)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CFG="$ROOT/.data/s3"; mkdir -p "$CFG"
cat > "$CFG/s3.json" <<'JSON'
{"identities":[{"name":"app","credentials":[{"accessKey":"bt_test_key","secretKey":"bt_test_secret_0123456789"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
JSON
if ! docker ps --format '{{.Names}}' | grep -qx bt-s3; then
  docker rm -f bt-s3 >/dev/null 2>&1 || true
  docker run -d --name bt-s3 --network host -v "$CFG:/cfg" chrislusf/seaweedfs:latest \
    server -dir=/data -s3 -s3.port=8333 -s3.config=/cfg/s3.json -ip=127.0.0.1 >/dev/null
  for _ in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:8333/ && break; sleep 1; done
  sleep 3
fi
cd "$ROOT/apps/api"
node --input-type=module -e "
import { S3Client, CreateBucketCommand } from '@aws-sdk/client-s3';
const s3 = new S3Client({ region: 'us-east-1', endpoint: 'http://127.0.0.1:8333', forcePathStyle: true, credentials: { accessKeyId: 'bt_test_key', secretAccessKey: 'bt_test_secret_0123456789' } });
for (const b of ['bt-test', 'bt-files', 'bt-backups']) await s3.send(new CreateBucketCommand({ Bucket: b })).catch(() => {});
"
TEST_STORAGE=s3 npx vitest run "$@"
