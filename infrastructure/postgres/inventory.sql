BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DATESTYLE TO ISO, YMD;
SET LOCAL INTERVALSTYLE TO postgres;
SET LOCAL extra_float_digits TO 3;
SET LOCAL lock_timeout TO '5s';

SELECT extname, extversion FROM pg_extension ORDER BY extname COLLATE "C";
SELECT table_schema, table_name, ordinal_position, column_name, data_type, udt_schema, udt_name, is_nullable,
       column_default, is_identity, is_generated, generation_expression, collation_name
  FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema')
 ORDER BY table_schema COLLATE "C", table_name COLLATE "C", ordinal_position;
SELECT connamespace::regnamespace::text, conrelid::regclass::text, conname, convalidated,
       pg_get_constraintdef(oid)
  FROM pg_constraint WHERE connamespace::regnamespace::text NOT IN ('pg_catalog','information_schema')
 ORDER BY 1, 2, 3;
SELECT schemaname, tablename, indexname, indexdef, indisvalid, indisready
  FROM pg_indexes JOIN pg_class ON relname = indexname
  JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace AND nspname = schemaname
  JOIN pg_index ON indexrelid = pg_class.oid
 WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1, 2, 3;
SELECT format('SELECT %L, count(*), encode(sha256(convert_to(coalesce(string_agg(h, %L ORDER BY h COLLATE "C"), %L), %L)), %L) FROM (SELECT encode(sha256(convert_to(to_jsonb(row_data)::text, %L)), %L) AS h FROM %I.%I AS row_data) t',
       schemaname || '.' || tablename, '', '', 'UTF8', 'hex', 'UTF8', 'hex', schemaname, tablename)
  FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1
\gexec
SELECT format('SELECT %L, last_value, is_called FROM %I.%I', schemaname || '.' || sequencename, schemaname, sequencename)
  FROM pg_sequences WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1
\gexec
COMMIT;
