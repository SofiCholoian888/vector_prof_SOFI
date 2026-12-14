-- BE-07/08. Импорт «Билет в будущее» хранится отдельно от анкеты diagnostics.
-- PDF не сохраняется. Удаление сессии уносит импорт каскадом.
-- Номер 017: в main уже есть 015_assistant_ownership_usage и 016_account_deletion.
-- PR #19 влит: sessions.account_id ссылается на accounts ON DELETE CASCADE.
-- Удаление аккаунта уносит сессию, а сессия — строки bvb_imports.

CREATE TABLE IF NOT EXISTS bvb_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  confirmed_grade SMALLINT CHECK (confirmed_grade BETWEEN 6 AND 11),
  grade_provenance TEXT NOT NULL CHECK (grade_provenance IN ('confirmed_by_user', 'school_system', 'unknown')),
  source_system TEXT NOT NULL DEFAULT 'bilet_v_budushchee' CHECK (source_system = 'bilet_v_budushchee'),
  extraction_status TEXT NOT NULL CHECK (extraction_status IN ('parsed', 'partial', 'manual_review_required', 'failed')),
  assessment_type TEXT,
  profile JSONB NOT NULL,
  clarification_status TEXT NOT NULL DEFAULT 'pending' CHECK (clarification_status IN ('pending', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bvb_imports_session_created
  ON bvb_imports(session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bvb_import_clarification_answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES bvb_imports(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  answer JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (import_id, question_id)
);
