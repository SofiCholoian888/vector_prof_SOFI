import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Both approved Freeze IDs and AN-05 candidate IDs are valid syntax; only Freeze membership authorizes access.
const STEP_ID = /^step_(?:\d{3}|demo_prof_\d{3,4})$/i;
const PROFESSION_ID = /^prof_\d{3,4}$/;
const TRIAL_ID = /^trial_\d{3,4}$/;
const FREEZE_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data/export/navigator.json");

const STEP_FIELDS = [
  "step_id",
  "title",
  "grade_5_8_task",
  "grade_9_11_task",
  "result_artifact",
  "materials",
  "safety_rule",
  "content_origin",
  "verified_educational_resource_url",
] as const;

const LINK_FIELDS = [
  "profession_id",
  "profession_name",
  "step_id",
  "related_existing_trial_id",
  "existing_trial_connection",
  "why_related_not_direct",
  "region_trial_coverage_at_F3",
] as const;

export type GradeBand = "5-8" | "9-11";

export type SelfGuidedStep = {
  step_id: string;
  title: string;
  profession_id: string;
  profession_name: string;
  grade_5_8_task: string;
  grade_9_11_task: string;
  result_artifact: string;
  materials: string;
  safety_rule: string;
  content_origin: string;
  verified_educational_resource_url: string | null;
  related_existing_trial_id: string | null;
  existing_trial_connection: string;
};

type Catalog = {
  steps: SelfGuidedStep[];
  byId: Map<string, SelfGuidedStep>;
  professionIds: Set<string>;
};

type RawRecord = Record<string, unknown>;

function fail(message: string): never {
  throw new Error(`self-guided catalog: ${message}`);
}

function record(value: unknown, label: string): RawRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} is not an object`);
  return value as RawRecord;
}

function sameKeys(value: RawRecord, expected: readonly string[], label: string) {
  const keys = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (keys.length !== wanted.length || keys.some((key, index) => key !== wanted[index])) {
    fail(`${label} fields are ${keys.join(",")}`);
  }
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(`${label} is empty`);
  return value;
}

function optionalUrl(value: unknown, label: string): string | null {
  if (value == null) return null;
  if (typeof value === "string" && /^https?:\/\//i.test(value)) return value;
  fail(`${label} is not an http(s) url or null`);
}

export function parseSelfGuidedCatalog(input: unknown): Catalog {
  const parsed = record(input, "freeze");
  const steps = Array.isArray(parsed.self_guided_steps) ? parsed.self_guided_steps : fail("self_guided_steps is missing");
  const links = Array.isArray(parsed.profession_first_steps) ? parsed.profession_first_steps : fail("profession_first_steps is missing");
  const professions = Array.isArray(parsed.professions) ? parsed.professions : fail("professions is missing");
  const trials = Array.isArray(parsed.trials) ? parsed.trials : fail("trials is missing");
  const professionIds = new Set(professions.map((item) => text(record(item, "profession").profession_id, "profession.profession_id")));
  const trialIds = new Set(trials.map((item) => text(record(item, "trial").trial_id, "trial.trial_id")));
  const byStep = new Map<string, SelfGuidedStep>();

  const stepById = new Map<string, RawRecord>();
  for (const item of steps) {
    const row = record(item, "self_guided_step");
    sameKeys(row, STEP_FIELDS, `step ${String(row.step_id)}`);
    const stepId = text(row.step_id, "step_id");
    if (!STEP_ID.test(stepId) || stepId !== stepId.toLowerCase()) fail(`step id ${stepId} is not a supported step ID`);
    if (stepById.has(stepId)) fail(`duplicate step ${stepId}`);
    stepById.set(stepId, row);
  }

  for (const item of links) {
    const row = record(item, "profession_first_step");
    sameKeys(row, LINK_FIELDS, `link ${String(row.step_id)}`);
    const stepId = text(row.step_id, "link.step_id");
    const professionId = text(row.profession_id, "link.profession_id");
    const trialId = row.related_existing_trial_id == null ? null : text(row.related_existing_trial_id, "link.related_existing_trial_id");
    const source = stepById.get(stepId);
    if (!source) fail(`link ${stepId} has no self_guided_step`);
    if (!PROFESSION_ID.test(professionId) || !professionIds.has(professionId)) fail(`link profession ${professionId} is unknown`);
    if (trialId != null && (!TRIAL_ID.test(trialId) || !trialIds.has(trialId))) fail(`link trial ${trialId} is unknown`);
    if (byStep.has(stepId)) fail(`step ${stepId} is linked more than once`);
    byStep.set(stepId, {
      step_id: stepId,
      title: text(source.title, `${stepId}.title`),
      profession_id: professionId,
      profession_name: text(row.profession_name, `${stepId}.profession_name`),
      grade_5_8_task: text(source.grade_5_8_task, `${stepId}.grade_5_8_task`),
      grade_9_11_task: text(source.grade_9_11_task, `${stepId}.grade_9_11_task`),
      result_artifact: text(source.result_artifact, `${stepId}.result_artifact`),
      materials: text(source.materials, `${stepId}.materials`),
      safety_rule: text(source.safety_rule, `${stepId}.safety_rule`),
      content_origin: text(source.content_origin, `${stepId}.content_origin`),
      verified_educational_resource_url: optionalUrl(source.verified_educational_resource_url, `${stepId}.verified_educational_resource_url`),
      related_existing_trial_id: trialId,
      existing_trial_connection: text(row.existing_trial_connection, `${stepId}.existing_trial_connection`),
    });
  }

  for (const stepId of stepById.keys()) {
    if (!byStep.has(stepId)) fail(`step ${stepId} has no profession link`);
  }

  return { steps: [...byStep.values()], byId: byStep, professionIds };
}

let cached: Catalog | null = null;

export function selfGuidedCatalog(): Catalog {
  if (!cached) cached = parseSelfGuidedCatalog(JSON.parse(readFileSync(FREEZE_PATH, "utf8")));
  return cached;
}

export function findSelfGuidedStep(stepId: string): SelfGuidedStep | null {
  return selfGuidedCatalog().byId.get(stepId.toLowerCase()) ?? null;
}

export type SelfGuidedView = {
  step_id: string;
  title: string;
  profession_id: string;
  profession_name: string;
  result_artifact: string;
  materials: string;
  safety_rule: string;
  content_origin: string;
  verified_educational_resource_url: string | null;
  related_existing_trial_id: string | null;
  existing_trial_connection: string;
  grade_5_8_task?: string;
  grade_9_11_task?: string;
  grade_band?: GradeBand;
  task?: string;
};

function view(step: SelfGuidedStep, band: GradeBand | null): SelfGuidedView {
  const base = {
    step_id: step.step_id,
    title: step.title,
    profession_id: step.profession_id,
    profession_name: step.profession_name,
    result_artifact: step.result_artifact,
    materials: step.materials,
    safety_rule: step.safety_rule,
    content_origin: step.content_origin,
    verified_educational_resource_url: step.verified_educational_resource_url,
    related_existing_trial_id: step.related_existing_trial_id,
    existing_trial_connection: step.existing_trial_connection,
  };
  if (!band) return { ...base, grade_5_8_task: step.grade_5_8_task, grade_9_11_task: step.grade_9_11_task };
  return { ...base, grade_band: band, task: band === "5-8" ? step.grade_5_8_task : step.grade_9_11_task };
}

export function parseGrade(value: string | null): { ok: true; band: GradeBand | null } | { ok: false; error: "invalid_grade" | "grade_not_supported" } {
  if (value == null || value === "") return { ok: true, band: null };
  if (value === "5-8" || value === "6-8") return { ok: true, band: "5-8" };
  if (value === "9-11") return { ok: true, band: value };
  if (!/^(?:[1-9]|1[0-1])$/.test(value)) return { ok: false, error: "invalid_grade" };
  const grade = Number(value);
  if (grade >= 6 && grade <= 8) return { ok: true, band: "5-8" };
  if (grade >= 9 && grade <= 11) return { ok: true, band: "9-11" };
  return { ok: false, error: "grade_not_supported" };
}

function professionFilter(professionId: string | null): { ok: true; professionId: string | null } | { ok: false; status: 400 | 404; error: "invalid_profession_id" | "profession_not_found" } {
  if (professionId == null || professionId === "") return { ok: true, professionId: null };
  if (!PROFESSION_ID.test(professionId)) return { ok: false, status: 400, error: "invalid_profession_id" };
  if (!selfGuidedCatalog().professionIds.has(professionId)) return { ok: false, status: 404, error: "profession_not_found" };
  return { ok: true, professionId };
}

export function listSelfGuidedSteps(input: { professionId?: string | null; grade?: string | null }) {
  const grade = parseGrade(input.grade ?? null);
  if (!grade.ok) return { status: 400 as const, body: { error: grade.error } };
  const profession = professionFilter(input.professionId ?? null);
  if (!profession.ok) return { status: profession.status, body: { error: profession.error } };
  const data = selfGuidedCatalog().steps
    .filter((step) => profession.professionId == null || step.profession_id === profession.professionId)
    .map((step) => view(step, grade.band));
  return { status: 200 as const, body: { data, count: data.length, source: "freeze" as const } };
}

export function readSelfGuidedStep(stepId: string, input: { professionId?: string | null; grade?: string | null }) {
  if (!STEP_ID.test(stepId)) return { status: 400 as const, body: { error: "invalid_step_id" } };
  const grade = parseGrade(input.grade ?? null);
  if (!grade.ok) return { status: 400 as const, body: { error: grade.error } };
  const profession = professionFilter(input.professionId ?? null);
  if (!profession.ok) return { status: profession.status, body: { error: profession.error } };
  const step = findSelfGuidedStep(stepId);
  if (!step || (profession.professionId != null && step.profession_id !== profession.professionId)) {
    return { status: 404 as const, body: { error: "step_not_found" } };
  }
  return { status: 200 as const, body: { data: view(step, grade.band), source: "freeze" as const } };
}

export function prepareSavedSteps(
  professionKey: string,
  saved: string[],
): { ok: true; saved: string[] } | { ok: false; error: "unknown_step" | "step_requires_profession" | "step_profession_mismatch" | "duplicate_saved_id" } {
  const next: string[] = [];
  const seen = new Set<string>();
  for (const originalId of saved) {
    const id = professionKey === "none"
      ? originalId.toLowerCase().replace(/^prog_/, "program:prog_") : originalId;
    if (!STEP_ID.test(id)) {
      const key = id.toLowerCase();
      if (seen.has(key)) {
        if (professionKey === "none") continue;
        return { ok: false, error: "duplicate_saved_id" };
      }
      seen.add(key);
      next.push(id);
      continue;
    }
    const step = findSelfGuidedStep(id);
    if (!step) return { ok: false, error: "unknown_step" };
    if (professionKey !== "none" && !PROFESSION_ID.test(professionKey)) return { ok: false, error: "step_requires_profession" };
    if (professionKey !== "none" && step.profession_id !== professionKey) return { ok: false, error: "step_profession_mismatch" };
    if (seen.has(step.step_id)) return { ok: false, error: "duplicate_saved_id" };
    seen.add(step.step_id);
    next.push(step.step_id);
  }
  return { ok: true, saved: next };
}

/** Resolve only existing catalog UUIDs for validation; the persisted route key stays unchanged. */
export async function prepareSavedStepsForRoute(
  query: (sql: string, params: unknown[]) => Promise<{rows: Record<string, unknown>[]}>,
  professionKey: string,
  saved: string[],
): Promise<ReturnType<typeof prepareSavedSteps>> {
  const needsStep = saved.some(id => STEP_ID.test(id));
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!needsStep || !uuid.test(professionKey)) return prepareSavedSteps(professionKey, saved);
  const result = await query("SELECT graph_profession_id FROM professions WHERE id = $1::uuid", [professionKey]);
  const graphId = result.rows.length === 1 ? result.rows[0].graph_profession_id : null;
  if (typeof graphId !== "string") return { ok: false, error: "step_requires_profession" };
  return prepareSavedSteps(graphId, saved);
}
