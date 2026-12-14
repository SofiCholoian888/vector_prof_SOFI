export type DbQuery = (
  sql: string,
  params?: unknown[]
) => Promise<{
  rowCount: number | null;
  rows: Array<Record<string, unknown>>;
}>;

export const LATEST_RECOMMENDATION_SQL = `SELECT
  id,
  session_id,
  summary,
  hypotheses,
  trial_ids,
  next_step,
  pathways,
  model_name,
  created_at,
  ai_payload,
  generation_mode,
  prompt_version,
  catalog_version,
  config_version,
  (SELECT school_grade FROM profiles WHERE profiles.session_id = recommendations.session_id) AS school_grade
FROM recommendations
WHERE session_id = $1
ORDER BY created_at DESC
LIMIT 1`;

export const ROUTE_BOUND_RECOMMENDATION_SQL = `SELECT
  id,
  session_id,
  summary,
  hypotheses,
  trial_ids,
  next_step,
  pathways,
  model_name,
  created_at,
  ai_payload,
  generation_mode,
  prompt_version,
  catalog_version,
  config_version
FROM recommendations
WHERE session_id = $1
  AND $2::timestamptz IS NOT NULL
  AND created_at < COALESCE(
    (SELECT MIN(submitted_at) FROM diagnostics WHERE session_id = $1 AND submitted_at > $2),
    'infinity'::timestamptz
  )
ORDER BY created_at DESC
LIMIT 1`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function publicJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readPayload(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return isRecord(value) ? value : {};
}

function hasSofiData(row: Record<string, unknown>, payload: Record<string, unknown>): boolean {
  return (
    Object.keys(payload).length > 0 ||
    row.generation_mode != null ||
    row.prompt_version != null ||
    row.catalog_version != null ||
    row.config_version != null
  );
}

function readGeneration(
  payload: Record<string, unknown>,
  row: Record<string, unknown>
): Record<string, unknown> | undefined {
  const stored = isRecord(payload.generation) ? payload.generation : null;
  const mode = stored?.mode ?? row.generation_mode;
  if (!stored && mode !== "llm" && mode !== "retrieval_only") {
    return undefined;
  }

  const generation: Record<string, unknown> = stored ? { ...stored } : {};
  if (mode === "llm" || mode === "retrieval_only") {
    generation.mode = mode;
  }
  if (!("promptVersion" in generation) || generation.promptVersion == null) {
    generation.promptVersion = row.prompt_version ?? null;
  }
  if (!("catalogVersion" in generation) || generation.catalogVersion == null) {
    generation.catalogVersion = row.catalog_version ?? null;
  }
  if (!("configVersion" in generation) || generation.configVersion == null) {
    generation.configVersion = row.config_version ?? null;
  }
  return generation;
}

function readInterestTags(payload: Record<string, unknown>): unknown[] {
  if (Array.isArray(payload.interestTags)) return payload.interestTags;
  if (Array.isArray(payload.interest_tags)) return payload.interest_tags;
  return [];
}

export function sofiPublicFields(row: Record<string, unknown>): Record<string, unknown> {
  const payload = readPayload(row.ai_payload);
  if (!hasSofiData(row, payload)) {
    return {};
  }

  const hypotheses = Array.isArray(payload.hypotheses) ? payload.hypotheses : [];
  const unmappedHypotheses = hypotheses.filter((item) => {
    if (!isRecord(item)) return false;
    return item.mapping === "unmapped" || item.mapping === "ambiguous";
  });
  const generation = readGeneration(payload, row);
  const fields: Record<string, unknown> = {
    interestTags: readInterestTags(payload),
    activityIds: Array.isArray(payload.activityIds) ? payload.activityIds : Array.isArray(payload.activity_ids) ? payload.activity_ids : [],
    warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
    disclaimer: typeof payload.disclaimer === "string" ? payload.disclaimer : null,
  };
  if (generation) {
    fields.generation = generation;
  }
  if (unmappedHypotheses.length > 0) {
    fields.unmappedHypotheses = publicJson(unmappedHypotheses);
  }
  return fields;
}

// Old grade-five sessions may contain hypotheses from the previous age policy.
function applyReadAgePolicy(row: Record<string, unknown>): Record<string, unknown> {
  const grade = row.school_grade;
  if (typeof grade !== "number" || grade >= 9) return row;
  if (grade >= 6) {
    function withoutSeniorFields(item: unknown) {
      if (!isRecord(item)) return item;
      const safe = { ...item };
      for (const field of ["salary", "salary_median_rub", "salaryMedianRub", "salary_median_region", "programIds", "program_ids", "catalogRefs"]) {
        delete safe[field];
      }
      if ("programs" in safe) safe.programs = [];
      if ("opportunities" in safe) safe.opportunities = [];
      return safe;
    }
    const payload = readPayload(row.ai_payload);
    return { ...row, pathways: [],
      hypotheses: Array.isArray(row.hypotheses) ? row.hypotheses.map(withoutSeniorFields) : row.hypotheses,
      ai_payload: Array.isArray(payload.hypotheses)
        ? { ...payload, hypotheses: payload.hypotheses.map(withoutSeniorFields) } : row.ai_payload,
    };
  }

  const payload = readPayload(row.ai_payload);
  const legacyGradeFive = grade === 5 && (!isRecord(payload.generation) || payload.generation.tier !== "1-5");
  return {
    ...row,
    hypotheses: [],
    pathways: [],
    ai_payload: Object.keys(payload).length ? { ...payload, hypotheses: [] } : row.ai_payload,
    ...(legacyGradeFive && {
      summary: "Продолжи исследовать свои интересы и знакомиться с занятиями.",
      next_step: "Пройди диагностику заново, чтобы получить направления и занятия для своего класса.",
    }),
  };
}

export function savedRecommendationBody(
  savedRow: Record<string, unknown>,
  trials: unknown[]
) {
  const row = applyReadAgePolicy(savedRow);
  return {
    status: "saved" as const,
    recommendationId: row.id,
    sessionId: row.session_id,
    summary: row.summary,
    hypotheses: row.hypotheses,
    trials: typeof row.school_grade === "number" && row.school_grade <= 5 ? [] : trials,
    nextStep: row.next_step,
    nextStepOptions: row.pathways,
    model: row.model_name,
    createdAt: row.created_at,
    ...sofiPublicFields(row),
  };
}

export function sessionRecommendationBody(savedRow: Record<string, unknown>) {
  const row = applyReadAgePolicy(savedRow);
  return {
    recommendationId: row.id,
    summary: row.summary,
    hypotheses: row.hypotheses,
    nextStep: row.next_step,
    nextStepOptions: row.pathways,
    model: row.model_name,
    createdAt: row.created_at,
    ...sofiPublicFields(row),
  };
}

export async function fetchLatestRecommendation(
  query: DbQuery,
  sessionId: string
) {
  const saved = await query(LATEST_RECOMMENDATION_SQL, [sessionId]);
  return saved.rows[0] ?? null;
}
