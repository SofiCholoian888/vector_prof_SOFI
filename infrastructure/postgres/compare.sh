#!/usr/bin/env bash

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

[[ $# == 2 && $1 != "$2" ]] || die 'Usage: compare.sh SOURCE_SERVICE TARGET_SERVICE (quiescent databases, before migrations)'
[[ ${VECTOR_BACKUP_SCOPE:-} =~ ^(production|synthetic)$ ]] || die 'Set VECTOR_BACKUP_SCOPE explicitly.'

inventory() {
  export PGSERVICE=$1
  require_pg_service
  # The connection ends after the snapshot. No row text or per-row hash leaves PostgreSQL.
  pg_query < "$(dirname "${BASH_SOURCE[0]}")/inventory.sql"
}
# Keep comparison details inside this process. No identifiers or hashes of user rows
# are returned to the caller, including on mismatch.
before=$(inventory "$1") || die 'Could not read the source inventory.'
after=$(inventory "$2") || die 'Could not read the target inventory.'
[[ -n $before && $before == "$after" ]] || die 'Source and target differ. Inspect the protected inventories before cutover.'
printf 'Identical inventories. Tables, data, extensions, constraints, indexes and sequences checked.\n'
