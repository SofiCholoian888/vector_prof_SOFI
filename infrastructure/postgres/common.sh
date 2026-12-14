#!/usr/bin/env bash

set -euo pipefail
umask 077

die() { printf '%s\n' "$*" >&2; exit 1; }

local_compose_target() {
  [[ ${PGSERVICE:-} == vector_compose_target && -n ${VECTOR_PG_TARGET_CONTAINER:-} ]]
}

pg_client() {
  local client=$1
  shift
  if local_compose_target; then
    [[ $VECTOR_PG_TARGET_CONTAINER =~ ^[a-f0-9]{64}$ && ${VECTOR_PG_TARGET_DATABASE:-} =~ ^[a-z][a-z0-9_]{0,62}$ ]] ||
      die 'Use the explicit Compose container and dedicated database.'
    [[ -z ${DOCKER_HOST:-} && $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix://* ]] ||
      die 'The Compose target requires a local Docker socket.'
    docker exec -i --user postgres "$VECTOR_PG_TARGET_CONTAINER" "$client" "$@"
  else
    "$client" "$@"
  fi
}

pg_connection() {
  if local_compose_target; then
    printf 'dbname=%s user=vector host=/var/run/postgresql' "$VECTOR_PG_TARGET_DATABASE"
  else
    printf 'service=%s' "$PGSERVICE"
    if [[ $VECTOR_BACKUP_SCOPE == production ]]; then
      printf ' sslmode=verify-full'
    fi
  fi
}

pg_query() {
  pg_client psql --dbname="$(pg_connection)" -X -w -qAt -v ON_ERROR_STOP=1 "$@"
}

require_pg_service() {
  if local_compose_target; then
    [[ $(pg_query -c 'SELECT inet_server_addr() IS NULL') == t ]] ||
      die 'The selected target did not use a local PostgreSQL socket.'
    if [[ $VECTOR_BACKUP_SCOPE == synthetic ]]; then
      [[ $VECTOR_PG_TARGET_DATABASE =~ ^vector_dr_[a-z0-9_]+$ ]] || die 'Synthetic restore requires vector_dr_*.'
    fi
    return
  fi
  [[ ${PGSERVICE:-} =~ ^[a-zA-Z0-9_-]+$ && -f ${PGSERVICEFILE:-} ]] || die 'Set PGSERVICE and PGSERVICEFILE for the selected database.'
  [[ -z ${PGPASSWORD:-} ]] || die 'Use a private passfile, not PGPASSWORD.'
  if [[ $VECTOR_BACKUP_SCOPE == synthetic ]]; then
    [[ $(pg_query -c "
      SELECT current_database() ~ '^vector_dr_[a-z0-9_]+$'
        AND (inet_server_addr() IS NULL OR inet_server_addr() <<= '127.0.0.0/8' OR inet_server_addr() = '::1')
    ") == t ]] || die 'Synthetic mode requires a local vector_dr_* database.'
  else
    [[ ${PGSSLMODE:-} == verify-full ]] || die 'Production backup and restore require PGSSLMODE=verify-full.'
    [[ $(pg_query -c 'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()') == t ]] || die 'Verified TLS connection required.'
  fi
}

pg_major() {
  local version
  version=$(pg_query -c 'SHOW server_version_num')
  printf '%s\n' "$((version / 10000))"
}

require_client_major() {
  local client=$1 major=$2 version
  version=$(pg_client "$client" --version)
  [[ $version =~ \)\ $major(\.|\ ) ]] || die "$client must match PostgreSQL major $major."
}
