#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

[[ $# == 6 ]] || { echo "Usage: build-bundle.sh NEW_DIRECTORY GIT_SHA POSTGRES_ID BACKEND_ID OOD_ID FRONTEND_ID" >&2; exit 2; }
out=$(realpath -m "$1")
sha=$2
[[ ! -e $out && $sha =~ ^[0-9a-f]{40}$ && $(git rev-parse HEAD) == "$sha" ]] || {
  echo "Use a fresh output directory and the checked-out SHA." >&2; exit 1;
}
[[ -z ${DOCKER_HOST:-} && $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix://* ]] || {
  echo "The build drill requires a local Docker socket." >&2; exit 1;
}
shift 2
run="${GITHUB_RUN_ID:-local}.${GITHUB_RUN_ATTEMPT:-1}"
[[ $run =~ ^(local|[0-9]+)\.[0-9]+$ ]]
tag="$sha-$run"
mkdir -p "$out"/{images,evidence,config,scripts,docs,infrastructure/postgres,backend/lib,backend/scripts,backend/data/export,backend/migrations}
registry=
inventory=$(mktemp)
cleanup() {
  [[ -z $registry ]] || docker rm -f "$registry" >/dev/null 2>&1 || true
  rm -f -- "$inventory"
}
trap cleanup EXIT

# Test registry transfer on loopback. Nothing is sent to a public registry.
registry=$(docker run --rm --detach -p 127.0.0.1::5000 \
  registry:3.0.0@sha256:6c5666b861f3505b116bb9aa9b25175e71210414bd010d92035ff64018f9457e)
address=$(docker port "$registry" 5000/tcp)
[[ $address =~ ^127\.0\.0\.1:[0-9]+$ ]]
curl --noproxy '*' --fail --silent --show-error --retry 8 --retry-connrefused --retry-delay 1 "http://$address/v2/" >/dev/null

for service in postgres backend ood frontend; do
  id=$1
  shift
  [[ $id =~ ^sha256:[0-9a-f]{64}$ ]]
  platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$id")
  [[ $platform == linux/amd64 || $platform == linux/arm64 ]]
  if [[ $service != postgres ]]; then
    revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$id")
    [[ $revision == "$sha" ]] || { echo "$service revision differs from checkout." >&2; exit 1; }
  fi
  local_ref="vector-$service:$tag"
  registry_ref="$address/vector-$service"
  docker tag "$id" "$local_ref"
  docker tag "$id" "$registry_ref:$tag"
  docker push "$registry_ref:$tag"
  digest=$(curl --noproxy '*' --fail --silent --show-error --head \
    -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
    "http://$address/v2/vector-$service/manifests/$tag" |
    awk 'tolower($1)=="docker-content-digest:" {gsub(/\r/,"",$2); print $2}')
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
  docker pull "$registry_ref@$digest"
  [[ $(docker image inspect --format '{{.Id}}' "$registry_ref@$digest") == "$id" ]]
  archive="images/$service.tar.gz"
  docker image save "$local_ref" | gzip -n -1 > "$out/$archive"
  size=$(docker image inspect --format '{{.Size}}' "$id")
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$service" "$local_ref" "$id" "$digest" "$archive" "$platform" "$size" >> "$inventory"
done

install -m 644 compose.yml infrastructure/release/compose.images.yml "$out/"
install -m 644 infrastructure/release/README-DEPLOY.md infrastructure/release/.env.example "$out/"
install -m 644 infrastructure/release/nginx.conf.example infrastructure/release/backend.env.example "$out/config/"
install -m 755 infrastructure/release/release.sh "$out/scripts/"
install -m 644 infrastructure/release/manifest.py infrastructure/release/preflight.py "$out/scripts/"
install -m 644 docs/MIGRATION.md docs/DISASTER_RECOVERY.md docs/deployment-variables.md docs/release-preflight.md \
  docs/ood-release-gates.md docs/VECTOR-DEPLOYMENT-READINESS.md docs/VECTOR-MIGRATION-ACCEPTANCE.md docs/VECTOR-FINAL-ACCEPTANCE.md "$out/docs/"
install -m 644 backend/docs/API.md "$out/docs/API.md"
install -m 644 backend/migrations/*.sql "$out/backend/migrations/"
install -m 644 backend/lib/session-proof.ts "$out/backend/lib/"
install -m 644 backend/scripts/check-semantic-server-e2e.mjs backend/scripts/live-api-client.mjs "$out/backend/scripts/"
node --input-type=module -e '
  import {readFileSync} from "node:fs";
  const profiles=JSON.parse(readFileSync("backend/data/mock_students_data.json"));
  process.stdout.write(JSON.stringify(profiles.map(({student_id,grade,answers})=>({student_id,grade,answers})))+"\n");
' > "$out/backend/data/mock_students_data.json"
install -m 644 backend/data/export/navigator.json "$out/backend/data/export/"
install -m 755 infrastructure/test-compose.sh "$out/infrastructure/"
install -m 644 infrastructure/{pilot-admission-stand,performance-mixed-stand}.mjs "$out/infrastructure/"
cp -a infrastructure/postgres/. "$out/infrastructure/postgres/"
install -m 644 test-results/mixed-load/report.json "$out/evidence/mixed-load.json"
python3 infrastructure/release/manifest.py create "$out" "$inventory" "$sha" "$tag"
(
  cd "$out"
  find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS
)
python3 "$out/scripts/manifest.py" verify "$out" "$sha"
du -sh "$out"
