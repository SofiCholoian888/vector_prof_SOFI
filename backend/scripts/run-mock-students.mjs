import fs from "node:fs";
import path from "node:path";

import { createLiveApiClient, assertAuthorizedTestTarget } from "./live-api-client.mjs";
import { loadLocalEnv } from "./load-env.mjs";

loadLocalEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const file = path.resolve("data/mock_students_data.json");
const students = JSON.parse(fs.readFileSync(file, "utf8"));
const persist = process.argv.includes("--persist");
const aiLimit = Number(
  (process.argv.find((arg) => arg.startsWith("--ai=")) ?? "--ai=0").slice(5)
);

function toAnswers(student) {
  return Object.entries(student.answers ?? {}).map(([questionId, answer]) => ({
    questionId,
    answer,
  }));
}

const apiClient = createLiveApiClient(BASE);
const api = apiClient.request;
const fixtureFile = process.env.E2E_CLARIFICATIONS_FILE;
const clarificationsByStudent = fixtureFile ? JSON.parse(fs.readFileSync(fixtureFile, "utf8")) : {};
if (persist) assertAuthorizedTestTarget(BASE);
if (!Number.isInteger(aiLimit) || aiLimit < 0 || aiLimit > students.length) throw new Error("Invalid --ai limit");
if (aiLimit > 0 && !persist) throw new Error("--ai requires --persist");
if (aiLimit > 0 && !fixtureFile) throw new Error("Provide approved synthetic six-answer fixtures with E2E_CLARIFICATIONS_FILE");

console.log(`Mock students file: ${students.length} records`);
console.log("Clarifications come only from the supplied synthetic test fixture.");

if (!persist) {
  console.log("Compatibility-only mode. Use --persist to write new sessions via API.");
  console.log("Use --persist --ai=15 with an approved clarification fixture for all profiles.");
}

const summary = [];

if (persist) {
  const health = await api("GET", "/api/health", crypto.randomUUID());
  if (health.status !== 200) {
    console.error(`API is not healthy at ${BASE} (HTTP ${health.status})`);
    process.exit(1);
  }
}

let aiUsed = 0;

for (const student of students) {
  const answers = toAnswers(student);
  const row = {
    studentId: student.student_id,
    grade: student.grade,
    answerCount: answers.length,
    persist: "skipped",
    reload: "skipped",
    ai: "skipped",
  };

  if (persist) {
    const sessionId = crypto.randomUUID();
    const track = await api("POST", "/api/track/select", sessionId, {
      trackType: "explore", schoolGrade: student.grade, demoStudentId: student.student_id,
    });
    const diagnostic = await api("POST", "/api/diagnostic/submit", sessionId, {
      answers,
    });
    const latest = await api("GET", "/api/diagnostic/latest", sessionId);
    const reloadedCount = latest.json?.answers?.length ?? 0;
    row.persist = track.status === 200 && diagnostic.status === 201 ? "saved" : `HTTP ${diagnostic.status}`;
    row.reload =
      latest.status === 200 && reloadedCount === answers.length
        ? `ok:${reloadedCount}`
        : `mismatch:${reloadedCount}/${answers.length}`;

    const wantAi = aiLimit > 0 && aiUsed < aiLimit;
    if (wantAi && row.persist === "saved") {
      const clarifications = clarificationsByStudent[String(student.student_id)];
      if (!Array.isArray(clarifications) || clarifications.length !== 6 || new Set(clarifications.map(x => x.questionId)).size !== 6) {
        row.ai = "missing_six_answer_fixture";
      } else {
        const saved = await api("POST", "/api/clarification/submit", sessionId, { answers: clarifications });
        if (saved.status !== 201 || saved.json?.savedAnswers !== 6) {
          row.ai = "clarification_HTTP_" + saved.status;
        } else {
          const generate = await apiClient.generate(sessionId);
          row.elapsedMs = generate.elapsedMs;
          if ([200, 201].includes(generate.status)) {
            const stored = await api("GET", "/api/recommendations", sessionId);
            const hypotheses = Array.isArray(stored.json?.hypotheses) ? stored.json.hypotheses : [];
            row.hypotheses = hypotheses.length;
            row.mode = stored.json?.generation?.mode ?? null;
            row.model = stored.json?.model ?? null;
            row.ai = stored.status === 200 && stored.json?.recommendationId === generate.json?.recommendationId
              ? "generated_and_reloaded" : "generated_reload_failed";
          } else row.ai = "HTTP_" + generate.status;
        }
      }
      aiUsed += 1;
    }
  }

  summary.push(row);
  console.log(
    `student ${row.studentId} grade ${row.grade} answers ${row.answerCount} persist=${row.persist} reload=${row.reload} ai=${row.ai} hypotheses=${row.hypotheses ?? "-"} mode=${row.mode ?? "-"} model=${row.model ?? "-"} elapsedMs=${row.elapsedMs ?? "-"}`
  );
}

const persistOk = summary.filter((item) => item.persist === "saved").length;
const reloadOk = summary.filter((item) => String(item.reload).startsWith("ok:")).length;
const aiOk = summary.filter((item) => item.ai === "generated_and_reloaded").length;

console.log("");
console.log(`Persisted: ${persistOk}/${students.length}`);
console.log(`Reloaded from PostgreSQL: ${reloadOk}/${students.length}`);
console.log(`AI generated and reloaded: ${aiOk}`);

if (persist && (reloadOk !== students.length || aiOk !== aiLimit)) {
  process.exit(1);
}
