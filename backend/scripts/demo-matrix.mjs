// Closed input: only the 15 checked-in synthetic profiles. Never accepts HTTP,
// student answers, session data, alternate fixture paths or database IDs.
import { randomUUID } from "node:crypto";
import { mkdtempSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import students from "../data/mock_students_data.json" with { type: "json" };
import manifest from "../prompts/manifest.json" with { type: "json" };
import { prepareSofiInput } from "../lib/sofi-adapter.ts";
import { runSofiPipeline } from "../lib/sofi-pipeline.ts";
import { OpenAICompatibleClient } from "../lib/ai/llm/openaiCompatible.ts";
import { readChatGateway } from "../lib/ai/gateway-env.ts";

const live = process.argv.includes("--live");
const trace = process.argv.includes("--raw-demo");
// The managed Codex demo environment also supports lower-case secret aliases.
if (live && process.env.api_key && process.env.base_url && !readChatGateway(process.env)) {
  process.env.LLM_BASE_URL = process.env.base_url;
  process.env.LLM_API_KEY = process.env.api_key;
  process.env.LLM_MODEL = "GigaChat-3-Lightning";
}
const gateway = readChatGateway(process.env);
if (live && !gateway) throw new Error("Live run requires chat gateway configuration");
if (trace && !live) throw new Error("--raw-demo requires --live");
if (!live) delete process.env.LLM_EMBEDDINGS_MODEL;
process.env.REQUIRE_FREEZE_CATALOG = "true";
const file = trace ? join(mkdtempSync(join(tmpdir(), "vector-demo-")), "responses.jsonl") : null;
if (file) console.error("Private demo trace:", file);

function record(response, meta) {
  if (!file) return;
  const usage = {};
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
    const value = response.usage?.[key];
    if (Number.isSafeInteger(value) && value >= 0) usage[key] = value;
  }
  const raw = response.text;
  const secrets = Object.entries(process.env)
    .filter(([k, v]) => /KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL/i.test(k) && v?.length >= 5)
    .map(([, v]) => v);
  const unsafe = raw.length > 65536 || secrets.some(s => raw.includes(s))
    || /bearer\s|api[_-]?key|password|token\s*[:=]|https?:|@|(?:\d[ ()+-]*){10}|[\w-]{40,}/i.test(raw);
  const finish = ["stop", "length", "content_filter", "tool_calls", "blacklist"].includes(response.finishReason)
    ? response.finishReason : null;
  appendFileSync(file, JSON.stringify({ ...meta, finish_reason: finish, usage,
    raw: unsafe ? null : raw, withheld: unsafe }) + "\n", { mode: 0o600 });
}

// Offline contract check: abstain first, then answer only from supplied links.
function simulated(input, attempt) {
  const junior = input.student.tier === "1-4";
  const base = { schema_version: "1.0.0", status: "ok", summary: "Изучи направления.",
    next_step: "Попробуй небольшое задание.", warnings: [] };
  if (junior) {
    const interest_tags = input.industries.filter(i => i.evidence_refs?.length).slice(0, 3)
      .map(({industry_id, evidence_refs}) => ({ industry_id, evidence_refs, tag: "Интересы", why: "Это связано с твоими ответами." }));
    return { ...base, status: interest_tags.length ? "ok" : "no_match", interest_tags, activity_ids: [] };
  }
  const senior = input.student.tier === "9-11";
  const hypotheses = attempt === 1 ? [] : input.candidates.filter(c => c.evidence_refs.length).slice(0, 5)
    .map(({profession_id, industry_id, evidence_refs}) => ({
      profession_id, industry_id, evidence_refs: evidence_refs.slice(0, 2), match_strength: "weak",
      why: "Изучи задачи этой профессии.", activity_links: [], trial_ids: [],
      what_to_try: "Познакомься с работой специалиста.", ...(senior ? { program_ids: [], watch_out: "" } : {}),
    }));
  return { ...base, status: hypotheses.length ? "ok" : "no_match", industries: [], hypotheses,
    ...(senior ? { path_note: "" } : {}) };
}

if (students.length !== 15 || new Set(students.map(s => s.student_id)).size !== 15) throw new Error("Unexpected fixtures");
for (const student of students) {
  const prepared = prepareSofiInput({
    profile: { schoolGrade: student.grade, municipality: student.city },
    diagnosticAnswers: Object.entries(student.answers).map(([questionId, answer]) =>
      ({ questionId, answer, questionnaire: student.questionnaire_name })),
  });
  for (const retrievalOnly of [true, false]) {
    const request_id = randomUUID();
    let attempt = 0;
    const issues = [];
    const client = {
      async chat(messages, options) {
        attempt++;
        const input = JSON.parse(messages[1].content);
        if (!live) return { text: JSON.stringify(simulated(input, attempt)), latencyMs: 1 };
        const response = await new OpenAICompatibleClient().chat(messages, options);
        record(response, { request_id, demo: student.student_id, attempt,
          prompt_version: manifest[input.student.tier].prompt });
        return response;
      },
    };
    const result = await runSofiPipeline({ prepared, professions: [] }, { retrievalOnly, client,
      onGeneration(event) {
        if (event.status === "response") issues.push(event.errors.map(e =>
          String(e).match(/^(?:summary|low_signal|no_match|next_step|path_note|industries|interest_tags|hypotheses|warnings|activity_ids)(?:\[\d+\])?/u)?.[0] ?? "other"));
      },
    });
    const h = result.hypotheses ?? [];
    const tags = result.interest_tags?.length ?? 0;
    const activities = result.activity_ids?.length ?? 0;
    const policy = student.grade <= 5 ? !h.length && tags > 0 && activities > 0
      : h.length === 5 && new Set(h.map(x => x.profession_id)).size === h.length &&
        h.every(x => x.evidence_refs?.length && (student.grade >= 9 || !x.program_ids?.length));
    const requested = retrievalOnly ? "retrieval_only" : "llm";
    const modeMatched = requested === result.generation.mode;
    const pass = policy && modeMatched;
    console.log(JSON.stringify({ request_id, demo: student.student_id, grade: student.grade,
      requested, actual: result.generation.mode, policy, modeMatched, simulated: !live && !retrievalOnly, attempt,
      hypotheses: h.length, tags, activities, issues, retrieval: result.generation.retrievalMode,
      validated: result.generation.diagnostics.validatedHypotheses, reason: result.generation.diagnostics.fallbackReason, pass }));
    if (!pass) process.exitCode = 1;
  }
}
