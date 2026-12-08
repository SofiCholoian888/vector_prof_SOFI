-- Отправка PDF-отчёта на подтверждённую почту владельца.
-- Аддитивно: прежние таблицы не изменяются.
-- Письмо и сам PDF в таблицу не пишутся.
-- Номер 018: 001–016 уже применены в main и здесь не меняются.
-- 017 оставлен для 017_bvb_imports.sql (PR #24). Эта таблица от него не зависит.

CREATE TABLE IF NOT EXISTS report_email_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  route_id UUID NOT NULL REFERENCES education_routes(id) ON DELETE CASCADE,
  request_id UUID NOT NULL,
  route_version INTEGER NOT NULL CHECK (route_version >= 1),
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  UNIQUE (account_id, request_id)
);

CREATE INDEX IF NOT EXISTS report_email_deliveries_route_idx
  ON report_email_deliveries (route_id);
