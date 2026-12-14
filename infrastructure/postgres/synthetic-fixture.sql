BEGIN;
CREATE TABLE public.dr_sequence_fixture (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY);
INSERT INTO public.dr_sequence_fixture DEFAULT VALUES;
INSERT INTO public.dr_sequence_fixture DEFAULT VALUES;
INSERT INTO accounts (id, email, status, verified_at)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'dr@example.test', 'active', now());
INSERT INTO sessions (id, track_type, account_id)
VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'explore', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
INSERT INTO profiles (session_id, school_grade)
VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 9);
INSERT INTO diagnostics (id, session_id)
VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
INSERT INTO diagnostic_answers (diagnostic_id, question_id, answer)
VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dr1', '["tech"]'::jsonb);
INSERT INTO recommendations (id, session_id, summary, hypotheses)
VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Synthetic recovery fixture', '[]');
INSERT INTO generation_jobs (id, session_id, client_request_id, input_hash, status, recommendation_id)
VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        'ffffffff-ffff-4fff-8fff-ffffffffffff', 'dr-fixture', 'completed', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
UPDATE recommendations SET generation_job_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
WHERE id='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
INSERT INTO education_routes(session_id, profession_key, completed, saved_ids)
VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','prof_004',ARRAY[0,1]::smallint[],ARRAY['dr-step']);
INSERT INTO bvb_imports (session_id, confirmed_grade, grade_provenance, extraction_status, profile)
VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 9, 'confirmed_by_user', 'failed', '{}');
COMMIT;
