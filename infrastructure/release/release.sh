#!/usr/bin/env bash
set -euo pipefail
umask 077
bundle=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$bundle"

die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# -ge 2 ]] || die 'Usage: release.sh ACTION SHA [ENV_FILE PROJECT [ARGUMENTS]]'
action=$1
sha=$2
shift 2
meta=$(python3 scripts/manifest.py metadata "$bundle" "$sha")
platform=${meta%%$'\n'*}
declare -A image ids digests archives sizes
while IFS=$'\t' read -r role ref id digest archive bytes; do
  image[$role]=$ref ids[$role]=$id digests[$role]=$digest archives[$role]=$archive sizes[$role]=$bytes
done <<< "${meta#*$'\n'}"
roles=(postgres backend ood frontend)

verify_files() { python3 scripts/manifest.py verify "$bundle" "$sha" runtime; }
if [[ $action == verify ]]; then verify_files; exit; fi

export VECTOR_BUILD_REVISION="$sha"
export VECTOR_BUNDLE_POSTGRES_IMAGE="${image[postgres]}" VECTOR_BUNDLE_BACKEND_IMAGE="${image[backend]}"
export VECTOR_BUNDLE_OOD_IMAGE="${image[ood]}" VECTOR_BUNDLE_FRONTEND_IMAGE="${image[frontend]}"
if [[ $action == image-env ]]; then
  for key in VECTOR_BUILD_REVISION VECTOR_BUNDLE_POSTGRES_IMAGE VECTOR_BUNDLE_BACKEND_IMAGE VECTOR_BUNDLE_OOD_IMAGE VECTOR_BUNDLE_FRONTEND_IMAGE; do
    printf '%s=%s\n' "$key" "${!key}"
  done
  exit
fi

[[ -z ${DOCKER_HOST:-} && $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix://* ]] ||
  die 'Run on the approved host using its local Docker context.'
[[ $(docker version --format '{{.Server.Os}}/{{.Server.Arch}}') == "$platform" ]] || die "Image platform is $platform."
engine_version=$(docker compose version --short)
[[ $engine_version =~ ^v?([0-9]+)\.([0-9]+)\.([0-9]+) ]] || die 'Docker Compose version could not be determined.'
major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]}
(( major > 2 || (major == 2 && (minor > 24 || (minor == 24 && patch >= 4))) )) ||
  die 'Docker Compose 2.24.4 or newer is required for the image-only overlay.'

check_image() {
  local role=$1 ref=$2
  [[ $(docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$ref") == "${ids[$role]} $platform" ]] ||
    die "$role image does not match the manifest."
}
check_images() { local role; for role in "${roles[@]}"; do check_image "$role" "${image[$role]}"; done; }
case "$action" in
  import)
    python3 scripts/manifest.py verify "$bundle" "$sha"
    for role in "${roles[@]}"; do
      gzip -dc "${archives[$role]}" | docker image load
      check_image "$role" "${image[$role]}"
    done
    exit
    ;;
  pull-registry|publish-registry)
    [[ $# == 1 && $1 =~ ^[a-z0-9.-]+(:[0-9]+)?/[a-z0-9._/-]+$ && $1 != */ && $1 != *..* ]] ||
      die 'Supply an authorized registry namespace without a scheme or credentials.'
    registry=$1
    verify_files
    for role in "${roles[@]}"; do
      remote="$registry/vector-$role"
      reference="$remote@${digests[$role]}"
      if [[ $action == publish-registry ]]; then
        check_image "$role" "${image[$role]}"
        # A digest already present in the registry needs no tag rewrite.
        if ! docker pull "$reference" >/dev/null 2>&1; then
          tag="$remote:${image[$role]##*:}"
          docker tag "${image[$role]}" "$tag"
          docker push "$tag"
        fi
      fi
      docker pull "$reference"
      check_image "$role" "$reference"
      docker tag "$reference" "${image[$role]}"
    done
    exit
    ;;
esac

[[ $# -ge 2 ]] || die 'Supply the operator-owned environment file and an explicit Compose project.'
env_file=$(realpath -e -- "$1")
project=$2
shift 2
[[ -f $env_file && $project =~ ^[a-z0-9][a-z0-9_-]+$ ]] || die 'Invalid environment file or Compose project.'
compose() { docker compose --env-file "$env_file" --project-name "$project" -f compose.yml -f compose.images.yml "$@"; }
compose config --quiet

db_query() {
  compose exec -T postgres sh -c 'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"' sh "$1"
}
check_schema() {
  local expected
  expected=$(python3 -c 'import json; print(*json.load(open("manifest.json"))["migrations"],sep="\n")')
  [[ $(db_query "SELECT filename FROM schema_migrations ORDER BY filename COLLATE \"C\"") == "$expected" ]] ||
    die 'PostgreSQL does not have the complete migration history for this candidate.'
}
start_db() { compose up --detach --no-build --pull never --wait --wait-timeout 90 postgres; }
set_local_database() {
  local container
  container=$(compose ps -q postgres)
  [[ $container =~ ^[a-f0-9]{64}$ ]] || die 'Select the running PostgreSQL container first.'
  export VECTOR_PG_TARGET_CONTAINER="$container" VECTOR_PG_TARGET_DATABASE
  VECTOR_PG_TARGET_DATABASE=$(compose exec -T postgres printenv POSTGRES_DB)
  [[ $VECTOR_PG_TARGET_DATABASE =~ ^[a-z][a-z0-9_]{0,62}$ && $VECTOR_PG_TARGET_DATABASE != postgres && $VECTOR_PG_TARGET_DATABASE != template* ]] ||
    die 'Set a dedicated PostgreSQL database for this run.'
}
require_quiet_database() {
  [[ -z $(compose ps --status running --quiet backend worker frontend) ]] ||
    die 'Quiesce writers before restoring or migrating.'
}
start_app() {
  check_schema
  compose up --detach --no-build --no-deps --pull never --wait --wait-timeout 120 ood
  compose up --detach --no-build --no-deps --pull never --wait --wait-timeout 180 backend worker
  compose up --detach --no-build --no-deps --pull never --wait --wait-timeout 120 frontend
}
smoke() {
  local address
  address=$(compose port frontend 3001)
  [[ $address =~ ^127\.0\.0\.1:[0-9]+$ ]] || die 'Frontend must bind to loopback.'
  for role in "${roles[@]}" worker; do
    container=$(compose ps -q "$role")
    [[ -n $container ]]
    image_role=$role
    [[ $role != worker ]] || image_role=backend
    [[ $(docker inspect --format '{{.Image}}' "$container") == "${ids[$image_role]}" ]] ||
      die "$role container is running a different image."
  done
  curl --noproxy '*' --fail --silent --show-error --max-time 10 "http://$address/api/health" |
    python3 -c 'import json,sys; p=json.load(sys.stdin); assert p["database"]=="connected" and p["revision"]==sys.argv[1] and p["readiness"]["generationWorker"]=="external-process"' "$sha"
  for path in / /about; do
    curl --noproxy '*' --fail --silent --show-error --max-time 15 -o /dev/null "http://$address$path"
  done
  compose exec -T worker node --experimental-strip-types scripts/worker-health.ts
  printf 'Image IDs, API revision, routes and Worker verified on http://%s\n' "$address"
}

case "$action" in
  preflight)
    verify_files
    printf 'Candidate %s on %s, Compose %s\n' "$sha" "$platform" "$engine_version"
    printf 'Host kernel and architecture: %s\n' "$(uname -sm)"
    docker info --format 'Docker CPUs: {{.NCPU}}; memory bytes: {{.MemTotal}}'
    df -Pk "$bundle"
    compose config --services
    compose config --format json | python3 scripts/preflight.py "${@:-isolated}"
    ;;
  start-db)
    verify_files; check_images; start_db
    ;;
  demo)
    [[ $project == vector-demo-* ]] || die 'Use a distinct project prefixed vector-demo-.'
    verify_files; check_images
    export VECTOR_POSTGRES_DB=vector_demo VECTOR_REQUIRE_LIVE_AI=false AI_API_KEY= AI_API_BASE_URL=
    export VECTOR_BACKEND_ENV_FILE=/dev/null VECTOR_INGRESS_TOKEN= VECTOR_PILOT_NAT_IPS=
    start_db
    compose run --rm --no-deps -T migrate
    compose run --rm --no-deps -T -e CONFIRM_CATALOG_SYNC=data_freeze_1_json_v1 migrate node scripts/sync-hybrid-catalog.mjs --apply
    start_app; smoke
    ;;
  restore-local)
    [[ $# == 3 && $1 == "$sha" ]] || die 'Supply the authorized SHA again, the backup directory and the age identity.'
    verify_files; check_images; require_quiet_database; set_local_database
    VECTOR_BACKUP_SCOPE=production PGSERVICE=vector_compose_target \
      infrastructure/postgres/restore.sh "$2" "$3" "$VECTOR_PG_TARGET_DATABASE"
    ;;
  migrate)
    [[ $# == 3 && $1 == "$sha" && $2 =~ ^[a-zA-Z0-9_-]+$ && $2 != vector_compose_target ]] ||
      die 'Supply the authorized SHA again, the source PostgreSQL service name, and the verified backup directory.'
    verify_files; check_images; require_quiet_database; set_local_database
    backup=$(realpath -e -- "$3")
    [[ $(sed -n 's/^scope=//p' "$backup/manifest.txt") == production ]] || die 'A production backup is required.'
    archived=$(sed -nE 's/^([a-f0-9]{64})  database\.dump\.age$/\1/p' "$backup/SHA256SUMS")
    [[ $archived =~ ^[a-f0-9]{64}$ && -s $backup/database.dump.age ]] || die 'Missing archive or checksum.'
    archive_actual=$(sha256sum "$backup/database.dump.age")
    [[ ${archive_actual%% *} == "$archived" ]] || die 'Backup checksum mismatch.'
    VECTOR_BACKUP_SCOPE=production infrastructure/postgres/compare.sh "$2" vector_compose_target
    compose run --rm --no-deps -T migrate
    check_schema
    ;;
  start-app)
    [[ $# == 1 && $1 == "$sha" ]] || die 'Supply the authorized SHA again after restoring and migrating the working database.'
    verify_files; check_images; start_app; smoke
    ;;
  smoke) check_images; smoke ;;
  stop-app)
    [[ $# == 1 && $1 == "$sha" ]] || die 'Supply the authorized SHA again before stopping services.'
    compose stop frontend backend worker ood
    ;;
  *) die "Unknown action: $action" ;;
esac
