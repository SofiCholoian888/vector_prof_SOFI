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
demo_project=
export VECTOR_BACKEND_ENV_FILE="$tmp/backend.env" VECTOR_POSTGRES_DB=vector_dr_source
export VECTOR_FRONTEND_PORT=0 VECTOR_BUILD_REVISION
export VECTOR_DR_BUNDLE_MODE=false
overlay=()
if [[ -f manifest.json ]]; then
  VECTOR_BUILD_REVISION=${VECTOR_REHEARSAL_SHA:?Set the reviewed SHA before rehearsal}
  scripts/release.sh import "$VECTOR_BUILD_REVISION"
  release_env=$(scripts/release.sh image-env "$VECTOR_BUILD_REVISION")
  while IFS='=' read -r key value; do
    [[ $key =~ ^VECTOR_(BUILD_REVISION|BUNDLE_(POSTGRES|BACKEND|OOD|FRONTEND)_IMAGE)$ ]]
    export "$key=$value"
  done <<< "$release_env"
  export VECTOR_DR_BUNDLE_MODE=true
  overlay=(--file compose.images.yml)
else
  VECTOR_BUILD_REVISION=$(git rev-parse HEAD)
fi
export POSTGRES_PASSWORD SESSION_PROOF_SECRET ASSISTANT_OOD_TOKEN VECTOR_INGRESS_TOKEN
POSTGRES_PASSWORD=$(openssl rand -hex 24)
SESSION_PROOF_SECRET=$(openssl rand -hex 32)
ASSISTANT_OOD_TOKEN=$(openssl rand -hex 32)
VECTOR_INGRESS_TOKEN=$(openssl rand -hex 32)
export VECTOR_PILOT_NAT_IPS=127.0.0.1,127.0.0.2 VECTOR_PILOT_TRACK_LIMIT=60
export AI_API_KEY= AI_API_BASE_URL= VECTOR_REQUIRE_LIVE_AI=false
cat > "$tmp/backend.env" <<'ENV'
ASSISTANT_ENABLED=false
ASSISTANT_OOD_MODE=rules
AUTH_REGISTRATION_ENABLED=false
ENV
touch "$tmp/compose.env"
compose() { docker compose --env-file "$tmp/compose.env" --file compose.yml "${overlay[@]}" --project-name "$project" "$@"; }
cleanup() {
  local result=$?
  if ((result != 0)); then
    compose ps -a >&2 || true
    compose logs --tail 35 >&2 || true
  fi
  if [[ -n $demo_project ]]; then compose --project-name "$demo_project" down --volumes --remove-orphans >&2 || true; fi
  compose down --volumes --remove-orphans >&2 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT

if [[ $VECTOR_DR_BUNDLE_MODE == true ]]; then
  scripts/release.sh preflight "$VECTOR_BUILD_REVISION" "$tmp/compose.env" "$project"
  demo_project="vector-demo-$project"
  scripts/release.sh demo "$VECTOR_BUILD_REVISION" "$tmp/compose.env" "$demo_project"
  demo_address=$(compose --project-name "$demo_project" port frontend 3001)
  probe_log="$tmp/diagnostics.jsonl"
  for grade in 2 5 7 11; do
    node backend/scripts/check-semantic-server-e2e.mjs \
      --base="http://$demo_address" --expect-sha="$VECTOR_BUILD_REVISION" --synthetic --grade="$grade" \
      --expect-generation=retrieval_only --expect-retrieval=any --out="$probe_log"
  done
fi

if [[ $VECTOR_DR_BUNDLE_MODE == false ]]; then compose build migrate ood frontend; fi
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
overlay=()
if [[ $VECTOR_DR_BUNDLE_MODE == true ]]; then overlay=(--file compose.images.yml); fi
exec docker compose --env-file "$VECTOR_DR_ENV_FILE" --file compose.yml "${overlay[@]}" --project-name "$VECTOR_DR_PROJECT" exec -T \
  -e "PGSERVICE=$PGSERVICE" -e PGSERVICEFILE=/tmp/vector-dr-service.conf postgres "${0##*/}" "$@"
SH
  chmod +x "$tmp/bin/$client"
done
export PATH="$tmp/bin:$PATH"
age-keygen -o "$tmp/recovery.agekey" 2>/dev/null
age-keygen -y "$tmp/recovery.agekey" > "$tmp/recipients"
backup=$(PGSERVICE=source infrastructure/postgres/backup.sh "$tmp/backups" "$tmp/recipients" synthetic-pg18)
export VECTOR_PG_TARGET_CONTAINER VECTOR_PG_TARGET_DATABASE=vector_dr_target
VECTOR_PG_TARGET_CONTAINER=$(compose ps -q postgres)
PGSERVICE=vector_compose_target infrastructure/postgres/restore.sh "$backup" "$tmp/recovery.agekey" vector_dr_target
infrastructure/postgres/compare.sh source vector_compose_target
if PGSERVICE=vector_compose_target infrastructure/postgres/restore.sh "$backup" "$tmp/recovery.agekey" vector_dr_target; then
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
curl --fail --silent --show-error --max-time 10 -o /dev/null "http://$(compose port frontend 3001)/about"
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
[[ $(compose exec -T postgres psql -X -qAt -U vector -d vector_dr_target -c "SELECT count(*) FROM personal_route_selections WHERE session_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' AND item_key='unknown:dr-step'") == 1 ]]
compose restart worker
compose exec -T worker node --experimental-strip-types scripts/worker-health.ts
[[ $(compose exec -T postgres psql -X -qAt -U vector -d vector_dr_target -c "SELECT status FROM generation_jobs WHERE id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'") == completed ]]
printf 'Compose smoke passed: five services, isolated recovery, pending migrations, catalog, frontend proxy and worker restart.\n'
if [[ ${VECTOR_RUN_MIXED_PERF:-false} == true ]]; then
  node --experimental-strip-types infrastructure/performance-mixed-stand.mjs
fi

if [[ $VECTOR_DR_BUNDLE_MODE == true ]]; then
  scripts/release.sh smoke "$VECTOR_BUILD_REVISION" "$tmp/compose.env" "$project"
  fingerprint_sql="SELECT count(*) || ':' || count(DISTINCT id) FROM education_routes"
  before=$(compose exec -T postgres psql -X -qAt -U vector -d vector_dr_target -c "$fingerprint_sql")
  scripts/release.sh stop-app "$VECTOR_BUILD_REVISION" "$tmp/compose.env" "$project" "$VECTOR_BUILD_REVISION"
  [[ -z $(compose ps --status running --quiet frontend backend worker ood) ]]
  [[ $(compose exec -T postgres psql -X -qAt -U vector -d vector_dr_target -c "$fingerprint_sql") == "$before" ]]
  compose up -d --no-build --pull never --wait --wait-timeout 240
  scripts/release.sh smoke "$VECTOR_BUILD_REVISION" "$tmp/compose.env" "$project"
  mkdir -p test-results/bundle-rehearsal
  install -m 644 "$probe_log" test-results/bundle-rehearsal/diagnostics.jsonl
  printf '{"sha":"%s","archives":"verified_and_imported","restore":"verified","migrations":"verified","readiness":"verified","preCutoverRollback":"verified","databaseVolume":"retained","freshDemo":"verified","diagnostics":[2,5,7,11]}\n' \
    "$VECTOR_BUILD_REVISION" > test-results/bundle-rehearsal/result.json
fi

if [[ -n ${VECTOR_RELEASE_OUTPUT:-} ]]; then
  [[ $VECTOR_DR_BUNDLE_MODE == false && ${VECTOR_RUN_MIXED_PERF:-false} == true ]]
  image_ids=()
  for service in postgres backend ood frontend; do
    container=$(compose ps -q "$service")
    [[ -n $container ]]
    image_ids+=("$(docker inspect --format '{{.Image}}' "$container")")
  done
  infrastructure/release/build-bundle.sh "$VECTOR_RELEASE_OUTPUT" "$VECTOR_BUILD_REVISION" "${image_ids[@]}"
fi
