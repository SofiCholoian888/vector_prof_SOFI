// Полный E2E-прогон против развёрнутого API: сессия → анкета → генерация →
// сохранённая рекомендация. Проверяет именно рабочий маршрут приложения,
// а не отдельный embedding API.
//
// Запуск из backend:
//   E2E_CONFIRM_REMOTE_WRITES=true node scripts/check-semantic-server-e2e.mjs \
//     --base=https://<approved-host> --expect-sha=<release-sha> --grade=11 --profile=15 \
//     --expect-retrieval=semantic --expect-generation=llm \
//     --out=audit-results/semantic/server-semantic-e2e.jsonl
//
// Скрипт не отключает проверку владения сессией: cookie выдаёт сервер.
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { assertAuthorizedTestTarget } from "./live-api-client.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Map(
  process.argv.slice(2).filter((arg) => arg.startsWith("--")).map((arg) => {
    const [key, value = "true"] = arg.replace(/^--/, "").split("=");
    return [key, value];
  })
);

if (!args.has("base")) throw new Error("Specify an authorized test origin with --base.");
const target = new URL(args.get("base"));
if (target.pathname !== "/" || target.search || target.hash) throw new Error("Specify the test origin without a path.");
const base = target.origin;
assertAuthorizedTestTarget(target.href);
const expectedSha = args.get("expect-sha");
if (!expectedSha || !/^[0-9a-f]{40}$/.test(expectedSha)) throw new Error("Specify the reviewed --expect-sha.");
const grade = Number(args.get("grade") ?? 11);
const profileId = Number(args.get("profile") ?? 15);
const synthetic = args.get("synthetic") === "true";
if (!Number.isInteger(grade) || grade < 1 || grade > 11) throw new Error("Grade must be between 1 and 11.");
const expectRetrieval = args.get("expect-retrieval") ?? null;
const expectGeneration = args.get("expect-generation") ?? null;
const expectModel = args.get("expect-model");
const outFile = args.get("out") ? path.resolve(root, args.get("out")) : null;
const waitTimeoutMs = Number(args.get("timeout") ?? 180000);

const students = JSON.parse(fs.readFileSync(path.join(root, "data/mock_students_data.json"), "utf8"));
const catalog = JSON.parse(fs.readFileSync(path.join(root, "data/export/navigator.json"), "utf8"));
const catalogIds = new Set(catalog.professions.map((profession) => profession.profession_id));
const catalogVersion = catalog.meta?.version ?? null;

const jar = new Map();
const trace = [];
const startedAt = Date.now();

function cookieHeader() {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

function absorbCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  for (const item of raw) {
    const [pair] = item.split(";");
    const index = pair.indexOf("=");
    if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
}

async function call(step, method, route, { body, headers = {}, expectStatus = [200, 202] } = {}) {
  const started = Date.now();
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(jar.size > 0 ? { cookie: cookieHeader() } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error",
    signal: AbortSignal.timeout(60000),
  });
  absorbCookies(response);
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 300) }; }
  const record = {
    step,
    method,
    route,
    httpStatus: response.status,
    durationMs: Date.now() - started,
    ...(json && typeof json === "object" && "error" in json ? { error: json.error } : {}),
  };
  trace.push(record);
  if (!expectStatus.includes(response.status)) {
    throw new Error(`${step}: HTTP ${response.status}`);
  }
  return { status: response.status, json, headers: response.headers };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const sessionId = randomUUID();
const requestId = randomUUID();
const evidence = {
  environment: base,
  checkedAtUtc: new Date().toISOString(),
  testProfileId: synthetic ? null : profileId,
  grade,
  steps: trace,
};

try {
  const health = await call("health", "GET", "/api/health");
  if (health.json?.revision !== expectedSha) throw new Error("Server revision differs from the accepted package.");
  if (health.json?.database !== "connected") throw new Error("Database is unavailable.");
  if (expectGeneration === "llm" && (!health.json?.aiConfigured || !health.json?.readiness?.embeddingsConfigured)) {
    throw new Error("The live chat or embedding Gateway is unconfigured.");
  }
  evidence.serverHealth = {
    status: health.json?.status ?? null,
    database: health.json?.database ?? null,
    revision: health.json?.revision ?? null,
    generationWorker: health.json?.readiness?.generationWorker ?? null,
    aiConfigured: health.json?.aiConfigured ?? null,
    embeddingsConfigured: health.json?.readiness?.embeddingsConfigured ?? null,
    sessionProofEnforced: health.json?.readiness?.sessionProofEnforced ?? null,
  };

  const questionnaire = await call("questions", "GET", `/api/diagnostic/questions?grade=${grade}`);
  const questions = (questionnaire.json?.questionnaire?.blocks ?? []).flatMap((block) => block.questions ?? []);
  const allowed = new Map(questions.map((question) => [question.id, new Set(question.options ?? [])]));

  const student = students.find((item) => item.student_id === profileId);
  if (!synthetic && student?.grade !== grade) throw new Error("Fixture grade does not match the requested grade.");
  const answers = synthetic ? questions.map(({id, options}) => ({
    questionId: id,
    answer: Array.isArray(options) && options.length ? [options[0]] : "Синтетический ответ стенда",
  })) : Object.entries(student.answers)
    .filter(([questionId]) => allowed.has(questionId))
    .map(([questionId, answer]) => {
      const options = allowed.get(questionId);
      const values = Array.isArray(answer) ? answer : [answer];
      if (values.some((value) => typeof value !== "string" || !value.trim() || options.size && !options.has(value))) {
        throw new Error(`Ответ профиля отсутствует в действующей анкете: ${questionId}`);
      }
      return values.length ? { questionId, answer: values } : null;
    })
    .filter(Boolean);
  if (!questions.length || answers.length !== questions.length || (!synthetic && answers.length !== Object.keys(student.answers).length)) {
    throw new Error("Не все вопросы анкеты совпали с тестовым профилем");
  }
  evidence.answersSent = answers.length;

  await call("track_select", "POST", "/api/track/select", {
    body: { trackType: grade <= 5 ? "explore" : "interests", schoolGrade: grade },
    headers: { "X-Session-ID": sessionId },
  });
  evidence.proofCookieIssued = jar.has("vector_session_proof_" + sessionId.replaceAll("-", ""));

  await call("diagnostic_submit", "POST", "/api/diagnostic/submit", {
    body: { answers },
    headers: { "X-Session-ID": sessionId },
    expectStatus: [200, 201],
  });

  const clarification = await call("clarification_questions", "GET", `/api/clarification/questions?grade=${grade}`);
  // Fixed synthetic choices for the six school questions, independent of their display order.
  const choices = { agent_q1_likes: "tech", agent_q2_work_style: "team", agent_q3_tasks: "hands_on",
    agent_q4_experience: "prog", agent_q5_format: "offline", agent_q6_constraints: "free_only" };
  const clarifications = clarification.json.data.map((question) => {
    const value = choices[question.question_id];
    if (!question.options.some((option) => option.value === value)) throw new Error("Unrecognized clarification option");
    return { questionId: question.question_id, answer: [value] };
  });
  if (new Set(clarifications.map((item) => item.questionId)).size !== 6 || clarifications.length !== 6) {
    throw new Error("Expected six distinct clarification questions");
  }
  await call("clarification_submit", "POST", "/api/clarification/submit", {
    body: { answers: clarifications }, headers: { "X-Session-ID": sessionId }, expectStatus: [201],
  });
  const latest = await call("diagnostic_latest", "GET", "/api/diagnostic/latest", {
    headers: { "X-Session-ID": sessionId },
    expectStatus: [200],
  });
  evidence.answersStored = latest.status === 200
    ? (latest.json?.answers?.length ?? latest.json?.data?.answers?.length ?? null)
    : null;

  const sortedAnswers = (items) => [...items].sort((a, b) => a.questionId.localeCompare(b.questionId));
  evidence.clarificationsStored = latest.json?.clarification?.answers?.length ?? 0;
  if (!isDeepStrictEqual(sortedAnswers(answers), sortedAnswers(latest.json?.answers ?? [])) ||
      !isDeepStrictEqual(sortedAnswers(clarifications), sortedAnswers(latest.json?.clarification?.answers ?? []))) {
    throw new Error("Stored diagnostic or clarification answers differ from submitted input");
  }

  const generateStarted = Date.now();
  const generate = await call("generate", "POST", "/api/recommendations/generate", {
    body: {},
    headers: { "X-Session-ID": sessionId, "Idempotency-Key": requestId },
    // Синхронная генерация отвечает 201, очередь — 202.
    expectStatus: [200, 201, 202],
  });
  evidence.generateHttpStatus = generate.status;
  evidence.jobStatus = generate.json?.jobStatus ?? (generate.status === 202 ? "pending" : "completed");

  let final = generate.json;
  let polls = 0;
  while (generate.status === 202 && polls < 60) {
    polls += 1;
    const retryAfterMs = Number(final?.retryAfterMs ?? 2000);
    await sleep(Math.min(Math.max(retryAfterMs, 1000), 10000));
    const job = await call(`job_poll_${polls}`, "GET", `/api/recommendations/jobs/${requestId}`, {
      headers: { "X-Session-ID": sessionId },
      expectStatus: [200, 202, 404],
    });
    if (job.status === 404) throw new Error("Generation job not found");
    final = job.json;
    evidence.jobStatus = job.json?.jobStatus ?? evidence.jobStatus;
    if (job.status === 200 || job.json?.jobStatus === "completed" || job.json?.jobStatus === "failed") break;
    if (Date.now() - generateStarted > waitTimeoutMs) break;
  }
  evidence.generationDurationMs = Date.now() - generateStarted;
  evidence.polls = polls;

  const saved = await call("recommendations_get", "GET", "/api/recommendations", {
    headers: { "X-Session-ID": sessionId },
    expectStatus: [200],
  });
  const savedBody = saved.json;

  const hypotheses = (savedBody?.hypotheses ?? final?.hypotheses ?? []).map((item) => ({
    professionId: item.profession_id ?? item.professionId ?? null,
    catalogProfessionId: item.catalogProfessionId ?? item.catalog_profession_id ?? item.profession_id ?? null,
    name: item.name ?? null,
  }));
  const generation = savedBody?.generation ?? final?.generation ?? {};

  evidence.recommendationId = savedBody?.recommendationId ?? final?.recommendationId ?? null;
  evidence.catalogVersion = generation.catalogVersion ?? null;
  evidence.retrievalMode = generation.retrievalMode ?? null;
  evidence.generationMode = generation.mode ?? null;
  evidence.hypothesisCount = hypotheses.length;
  evidence.model = savedBody?.model ?? final?.model ?? null;
  evidence.catalogProfessionIds = hypotheses.map((item) => item.catalogProfessionId);
  const activityIds = (savedBody?.activities ?? []).map(item=>item.id);
  evidence.activities = activityIds.length;
  evidence.warnings = savedBody?.warnings ?? final?.warnings ?? [];
  evidence.status = savedBody?.status ?? final?.status ?? null;

  const problems = [];
  if (evidence.serverHealth.sessionProofEnforced && !evidence.proofCookieIssued) problems.push("no_proof_cookie");
  if (expectRetrieval !== "any" && evidence.retrievalMode !== (expectRetrieval ?? "semantic")) problems.push(`retrieval_mode=${evidence.retrievalMode}`);
  if (evidence.catalogVersion !== (catalogVersion ?? "data_freeze_1_json_v1")) {
    problems.push(`catalog_version=${evidence.catalogVersion}`);
  }
  if (!final?.recommendationId || !savedBody?.recommendationId || !isDeepStrictEqual(
    (final.hypotheses ?? []).map((item) => [item.catalogProfessionId, item.reason]),
    (savedBody.hypotheses ?? []).map((item) => [item.catalogProfessionId, item.reason])
  ) || final.summary !== savedBody.summary) problems.push("persistence_mismatch");
  if (!evidence.recommendationId) problems.push("no_recommendation_id");
  if (grade <= 5 && hypotheses.length) problems.push("elementary_professions");
  if (grade > 5 && hypotheses.length === 0) problems.push("empty_hypotheses");
  const unknown = evidence.catalogProfessionIds.filter((id) => !catalogIds.has(id));
  if (unknown.length) problems.push(`unknown_profession_ids=${unknown.join(",")}`);
  if (new Set(evidence.catalogProfessionIds).size !== evidence.catalogProfessionIds.length) {
    problems.push("duplicate_professions");
  }
  if (expectGeneration && evidence.generationMode !== expectGeneration) {
    problems.push(`generation_mode=${evidence.generationMode}`);
  }
  if (expectModel && evidence.model !== expectModel) problems.push("configured_model_mismatch");
  if (grade <= 5) {
    if (new Set(activityIds).size !== activityIds.length) problems.push("duplicate_activities");
    for (const id of activityIds) {
      const item = catalog.trials.find(record=>record.trial_id===id);
      if (!item || grade + 6 < (item.age_min ?? 0) || grade + 6 > (item.age_max ?? 18)) {
        problems.push("invalid_junior_activity");
      }
    }
  }
  if (final?.recommendationId && savedBody?.recommendationId && final.recommendationId !== savedBody.recommendationId) {
    problems.push("recommendation_id_mismatch");
  }

  evidence.problems = problems;
  evidence.verdict = problems.length === 0 ? "PASS" : "FAIL";
  evidence.durationMs = Date.now() - startedAt;

  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.appendFileSync(outFile, `${JSON.stringify(evidence)}\n`);
  }
  console.log(JSON.stringify(evidence, null, 2));
  process.exit(problems.length === 0 ? 0 : 1);
} catch (error) {
  evidence.verdict = "FAIL";
  evidence.error = error instanceof Error ? error.message : "unknown";
  evidence.durationMs = Date.now() - startedAt;
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.appendFileSync(outFile, `${JSON.stringify(evidence)}\n`);
  }
  console.error(JSON.stringify(evidence, null, 2));
  process.exit(1);
}
