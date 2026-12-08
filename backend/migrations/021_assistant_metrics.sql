-- Hourly operational aggregates only. No raw text, user/session/owner identifiers.
CREATE TABLE IF NOT EXISTS assistant_metric_buckets (
 bucket TIMESTAMPTZ NOT NULL,
 metric TEXT NOT NULL CHECK(metric ~ '^assistant\.[a-z0-9_.]{1,54}$'),
 value DOUBLE PRECISION NOT NULL CHECK(value>=0 AND value<'Infinity'::double precision),
 PRIMARY KEY(bucket,metric)
);
