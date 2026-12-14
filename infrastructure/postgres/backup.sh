#!/usr/bin/env bash

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

[[ $# == 3 ]] || die 'Usage: backup.sh APPROVED_DIRECTORY AGE_RECIPIENTS_FILE SOURCE_LABEL'
destination=$(realpath -e -- "$1")
recipients=$(realpath -e -- "$2")
label=$3
[[ -d $destination && -w $destination ]] || die 'Approved destination must already be mounted and writable.'
[[ -s $recipients && $label =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$ ]] || die 'Set a public age recipients file and an opaque source label.'
[[ ${VECTOR_BACKUP_SCOPE:-} =~ ^(production|synthetic)$ ]] || die 'Set VECTOR_BACKUP_SCOPE explicitly.'
[[ ${VECTOR_BACKUP_RETENTION_DAYS:-} =~ ^[1-9][0-9]{0,3}$ ]] || die 'Set the approved VECTOR_BACKUP_RETENTION_DAYS.'
[[ $(stat -c '%a' "$destination") == 700 ]] || die 'Destination must grant access only to its owner (0700).'
repo_root=$(realpath -- "$(dirname "${BASH_SOURCE[0]}")/../..")
[[ $destination != "$repo_root" && $destination != "$repo_root/"* ]] || die 'Backup directory must be outside the repository.'

require_pg_service
major=$(pg_major)
require_client_major pg_dump "$major"
server=$(pg_query -c 'SHOW server_version')
created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
expires=$(date -u -d "$created + ${VECTOR_BACKUP_RETENTION_DAYS} days" +%Y-%m-%dT%H:%M:%SZ)
pending=$(mktemp -d "$destination/.vector-backup.XXXXXXXX")
trap 'rm -rf -- "$pending"' EXIT

# Keep connection details, database errors and all unencrypted rows out of stdout and stderr.
if ! pg_client pg_dump --dbname="$(pg_connection)" -w --format=custom --lock-wait-timeout=5s 2>/dev/null |
  age --encrypt --recipients-file "$recipients" -o "$pending/database.dump.age"; then
  die 'Backup failed; check PostgreSQL access and the encryption recipient in the approved environment.'
fi
[[ -s $pending/database.dump.age ]] || die 'Encrypted archive is empty.'
(
  cd "$pending"
  sha256sum database.dump.age > SHA256SUMS
  sha256sum --check --status SHA256SUMS
) || die 'Could not verify the archive checksum.'
{
  printf 'scope=%s\nsource=%s\ncreated_at=%s\nexpires_at=%s\n' "$VECTOR_BACKUP_SCOPE" "$label" "$created" "$expires"
  printf 'postgresql_major=%s\nserver_version=%s\nclient=%s\nformat=custom+age\n' "$major" "$server" "$(pg_dump --version)"
  printf 'bytes=%s\n' "$(stat -c '%s' "$pending/database.dump.age")"
  printf '\ntables (inventory captured after dump; pause schema changes during backup)\n'
  pg_query -c "SELECT quote_ident(schemaname)||'.'||quote_ident(tablename) FROM pg_tables
    WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1"
  printf '\nextensions\n'
  pg_query -c 'SELECT extname, extversion FROM pg_extension ORDER BY extname'
  printf '\nschema_migrations\n'
  pg_query -c "SELECT CASE WHEN to_regclass('public.schema_migrations') IS NULL THEN 'false' ELSE 'true' END" |
    { read -r has_history; if [[ $has_history == true ]]; then
      pg_query -c "SELECT filename FROM public.schema_migrations ORDER BY filename"
    fi; }
} > "$pending/manifest.txt"
finish="$destination/vector-${label}-$(date -u +%Y%m%dT%H%M%SZ)-${pending##*.}"
mv -T -- "$pending" "$finish"
printf '%s\n' "$finish"
