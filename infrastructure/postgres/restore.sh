#!/usr/bin/env bash

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

[[ $# == 3 ]] || die 'Usage: restore.sh BACKUP_DIRECTORY AGE_IDENTITY_FILE EXPECTED_EMPTY_DATABASE'
backup=$(realpath -e -- "$1")
identity=$(realpath -e -- "$2")
target=$3
[[ $target =~ ^[a-z][a-z0-9_]{0,62}$ && $target != postgres && $target != template* ]] || die 'Name a dedicated empty target database.'
[[ -s $backup/database.dump.age && -s $backup/manifest.txt && -s $identity ]] || die 'Encrypted archive, manifest and identity are required.'
[[ ${VECTOR_BACKUP_SCOPE:-} =~ ^(production|synthetic)$ ]] || die 'Set VECTOR_BACKUP_SCOPE explicitly.'
[[ $(sed -n 's/^scope=//p' "$backup/manifest.txt") == "$VECTOR_BACKUP_SCOPE" ]] || die 'Backup scope does not match the restore scope.'
expires=$(sed -n 's/^expires_at=//p' "$backup/manifest.txt")
[[ $expires =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ && $expires > $(date -u +%Y-%m-%dT%H:%M:%SZ) ]] ||
  die 'Archive retention expired or manifest expiry is invalid.'

require_pg_service
[[ $(pg_query -c 'SELECT current_database()') == "$target" ]] || die 'The selected database differs from the expected target.'
major=$(pg_major)
[[ $(sed -n 's/^postgresql_major=//p' "$backup/manifest.txt") == "$major" ]] || die 'Target major does not match the backup.'
require_client_major pg_restore "$major"
# Check exactly one expected file. A checksum manifest cannot select arbitrary files.
expected=$(sed -nE 's/^([a-f0-9]{64})  database\.dump\.age$/\1/p' "$backup/SHA256SUMS")
[[ $expected =~ ^[a-f0-9]{64}$ ]] || die 'Invalid checksum manifest.'
actual=$(sha256sum "$backup/database.dump.age")
[[ ${actual%% *} == "$expected" ]] || die 'Archive checksum mismatch.'
# Drain age to the end before starting a transaction. The second pass streams a fully
# authenticated archive to pg_restore without writing plaintext to disk.
age --decrypt --identity "$identity" "$backup/database.dump.age" > /dev/null || die 'Archive authentication failed.'
[[ $(pg_query -c "
  SELECT count(*) FROM pg_namespace
  WHERE nspname NOT IN ('public', 'information_schema', 'pg_catalog')
    AND nspname NOT LIKE 'pg_%'") == 0 ]] || die 'Target has application schemas.'
[[ $(pg_query -c "
  SELECT (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace)
       + (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace)
       + (SELECT count(*) FROM pg_type WHERE typnamespace = 'public'::regnamespace)") == 0 ]] || die 'Target public schema is not empty.'
if ! age --decrypt --identity "$identity" "$backup/database.dump.age" |
  pg_client pg_restore -w --dbname="$(pg_connection)" --exit-on-error --single-transaction --no-owner --no-acl --no-tablespaces 2>/dev/null; then
  die 'Restore failed. Check extensions, permissions and PostgreSQL logs on the protected target.'
fi
printf 'Restored encrypted archive %s into the selected empty database. Reapply approved role grants before application startup.\n' "$expected"
