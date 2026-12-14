#!/usr/bin/env bash

set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ -z ${DOCKER_HOST:-} ]] || { printf 'Use a local Docker context for the synthetic drill.\n' >&2; exit 1; }
endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
[[ $endpoint == unix://* ]] || { printf 'Use a local Docker socket.\n' >&2; exit 1; }
command -v age-keygen >/dev/null
command -v age >/dev/null

tmp=$(mktemp -d)
project=vector-dr-${tmp##*.}
project=${project,,}
export VECTOR_BACKEND_ENV_FILE="$tmp/backend.env" VECTOR_POSTGRES_DB=vector_dr_source
export VECTOR_FRONTEND_PORT=0 VECTOR_BUILD_REVISION
VECTOR_BUILD_REVISION=$(git rev-parse HEAD)
export POSTGRES_PASSWORD SESSION_PROOF_SECRET ASSISTANT_OOD_TOKEN
POSTGRES_PASSWORD=$(openssl rand -hex 24)
SESSION_PROOF_SECRET=$(openssl rand -hex 32)
ASSISTANT_OOD_TOKEN=$(openssl rand -hex 32)
export AI_API_KEY= AI_API_BASE_URL= VECTOR_REQUIRE_LIVE_AI=false
cat > "$tmp/backend.env" <<'ENV'
ASSISTANT_ENABLED=false
ASSISTANT_OOD_MODE=rules
AUTH_REGISTRATION_ENABLED=false
ENV
touch "$tmp/compose.env"
compose() { docker compose --env-file "$tmp/compose.env" --file compose.yml --project-name "$project" "$@"; }
cleanup() {
  local result=$?
  if ((result != 0)); then
    compose ps -a >&2 || true
    compose logs --tail 35 >&2 || true
  fi
  compose down --volumes --remove-orphans >&2 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT

compose build migrate ood frontend
compose up -d --wait --wait-timeout 60 postgres
compose exec -T postgres createdb -U vector vector_dr_target
mkdir -p "$tmp/old-migrations" "$tmp/bin" "$tmp/backups"
# Build the source through 022, then exercise the actual pending migration after restore.
for migration in backend/migrations/0{01..22}_*.sql; do
  install -m 644 "$migration" "$tmp/old-migrations/"
done
chmod 755 "$tmp/old-migrations"
compose run --rm --no-deps -v "$tmp/old-migrations:/app/migrations:ro" migrate
compose run --rm --no-deps -e CONFIRM_CATALOG_SYNC=data_freeze_1_json_v1 migrate node scripts/sync-hybrid-catalog.mjs --apply
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U vector -d vector_dr_source < infrastructure/postgres/synthetic-fixture.sql

# PostgreSQL clients from the same 18.7 image, executed only inside the synthetic DB.
export VECTOR_DR_PROJECT="$project" VECTOR_DR_ENV_FILE="$tmp/compose.env"
export PGSERVICEFILE="$tmp/pg_service.conf" PGSSLMODE=disable VECTOR_BACKUP_SCOPE=synthetic VECTOR_BACKUP_RETENTION_DAYS=1
cat > "$PGSERVICEFILE" <<'INI'
[source]
host=/var/run/postgresql
user=vector
dbname=vector_dr_source
[target]
host=/var/run/postgresql
user=vector
dbname=vector_dr_target
INI
compose exec -T postgres sh -c 'cat > /tmp/vector-dr-service.conf' < "$PGSERVICEFILE"
for client in psql pg_dump pg_restore; do
  cat > "$tmp/bin/$client" <<'SH'
#!/usr/bin/env bash
exec docker compose --env-file "$VECTOR_DR_ENV_FILE" --file compose.yml --project-name "$VECTOR_DR_PROJECT" exec -T \
  -e "PGSERVICE=$PGSERVICE" -e PGSERVICEFILE=/tmp/vector-dr-service.conf postgres "${0##*/}" "$@"
SH
  chmod +x "$tmp/bin/$client"
done
export PATH="$tmp/bin:$PATH"
age-keygen -o "$tmp/recovery.agekey" 2>/dev/null
age-keygen -y "$tmp/recovery.agekey" > "$tmp/recipients"
backup=$(PGSERVICE=source infrastructure/postgres/backup.sh "$tmp/backups" "$tmp/recipients" synthetic-pg18)
PGSERVICE=target infrastructure/postgres/restore.sh "$backup" "$tmp/recovery.agekey" vector_dr_target
infrastructure/postgres/compare.sh source target
if PGSERVICE=target infrastructure/postgres/restore.sh "$backup" "$tmp/recovery.agekey" vector_dr_target; then
  printf 'Restore must reject a populated database.\n' >&2
  exit 1
fi
printf 'Synthetic encrypted archive. '
sed -n 's/^bytes=/bytes=/p' "$backup/manifest.txt"
sha256sum_file=$(<"$backup/SHA256SUMS")
printf 'Synthetic SHA-256 %s\n' "${sha256sum_file%% *}"

export VECTOR_POSTGRES_DB=vector_dr_target
compose up -d --no-build --wait --wait-timeout 240
curl --fail --silent --show-error --max-time 10 "http://$(compose port frontend 3001)/api/health" |
  node --input-type=module -e '
    import assert from "node:assert/strict";
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const health = JSON.parse(Buffer.concat(chunks));
    assert.equal(health.database, "connected");
    assert.equal(health.revision, process.env.VECTOR_BUILD_REVISION);
    assert.equal(health.readiness.generationWorker, "external-process");
    assert.equal(health.readiness.sessionProofConfigured, true);
    assert.equal(health.aiConfigured, false);
  '
curl --fail --silent --show-error --max-time 10 -o /dev/null "http://$(compose port frontend 3001)/"
curl --fail --silent --show-error --max-time 10 "http://$(compose port frontend 3001)/api/demo/students" |
  node --input-type=module -e '
    import assert from "node:assert/strict";
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const demo = JSON.parse(Buffer.concat(chunks));
    assert.equal(demo.count, 15);
  '
[[ $(compose exec -T postgres psql -X -qAt -U vector -d vector_dr_target -c "SELECT filename FROM schema_migrations ORDER BY filename DESC LIMIT 1") == "$(basename "$(ls backend/migrations/*.sql | tail -1)")" ]]
[[ $(compose exec -T postgres psql -X -qAt -U vector -d vector_dr_target -c "SELECT count(*) FROM professions") == 152 ]]
[[ $(compose exec -T postgres psql -X -qAt -U vector -d vector_dr_target -c "SELECT count(*) FROM education_routes WHERE session_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'") == 1 ]]
compose restart worker
compose exec -T worker node --experimental-strip-types scripts/worker-health.ts
[[ $(compose exec -T postgres psql -X -qAt -U vector -d vector_dr_target -c "SELECT status FROM generation_jobs WHERE id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'") == completed ]]
printf 'Compose smoke passed: five services, isolated recovery, pending migrations, catalog, frontend proxy and worker restart.\n'
