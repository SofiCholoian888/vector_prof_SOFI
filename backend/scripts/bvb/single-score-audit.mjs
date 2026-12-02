import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { bvbScaleGroups, readBvbScales } from "../../lib/ai/bvb-import.ts";
import { BVB_PROMPT_VERSION } from "../../lib/ai/bvb-interpretation.ts";
import { prepareBvbProfile, runBvbAssessment } from "../../lib/ai/bvb-profile-adapter.ts";
import { gatewayEndpoint, readChatGateway, readEmbeddingsGateway } from "../../lib/ai/gateway-env.ts";
import { completeGolden } from "../../tests/fixtures/bvb/profiles.ts";

const out = process.argv[2];
if (!out) throw new Error("Specify an output directory");
const gradeArg = process.argv.find((arg) => arg.startsWith("--grades="));
const grades = gradeArg ? [...new Set(gradeArg.slice(9).split(",").map(Number))] : [6, 7, 8, 9, 10, 11];
if (grades.some((grade) => !Number.isInteger(grade) || grade < 6 || grade > 11)) throw new Error("Use grades 6 through 11");
const maximumOnly = process.argv.includes("--maxima-only");
const scoreRef = process.argv.find((arg) => arg.startsWith("--ref="))?.slice(6);
const workers = Number(process.env.BVB_AUDIT_WORKERS ?? 4);
if (!Number.isInteger(workers) || workers < 1 || workers > 12) throw new Error("BVB_AUDIT_WORKERS must be between 1 and 12");
const municipality = "Екатеринбург";
process.env.USE_MOCK_EMBEDDINGS = "false";
process.env.EMBEDDING_QUERY_MODE = "plain";
const chat = readChatGateway(process.env);
const embedding = readEmbeddingsGateway(process.env);
mkdirSync(out, { recursive: true });

const manifest = {
  commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  chatModel: chat?.model ?? null,
  embeddingModel: embedding?.model ?? null,
  embeddingQueryMode: "plain",
  interpretationPrompt: BVB_PROMPT_VERSION,
  fixture: "Six anonymized golden imports with fixed synthetic clarifications",
  highest: "Highest within each independent scale; includes every tied maximum",
  hypotheses: "Leader is rank 1; additional primary positions are ranks 2–3; alternatives start at rank 4",
  limitation: "Measures behavior after masking. Stability and valid references alone do not establish relevance or adequacy.",
  sha256: Object.fromEntries(["data/catalog.index.json", "data/export/navigator.json", "prompts/manifest.json",
    "tests/fixtures/bvb/golden-imports.json", "tests/fixtures/bvb/profiles.ts"].map((path) =>
    [path, createHash("sha256").update(readFileSync(path)).digest("hex")])),
  grades, maximumOnly, ...(scoreRef === undefined ? {} : { scoreRef }), workers,
};
function write(name, value) { writeFileSync(`${out}/${name}.json`, JSON.stringify(value, null, 2) + "\n"); }
function append(name, value) { appendFileSync(`${out}/${name}.jsonl`, JSON.stringify(value) + "\n"); }
const profiles = grades.map((grade) => ({ grade, source: completeGolden(grade) }));
const pairs = profiles.flatMap(({ grade, source }) => {
  if (prepareBvbProfile(source, municipality).readiness !== "ready") throw new Error(`Incomplete baseline ${grade}`);
  return bvbScaleGroups.flatMap((group) => {
    const fields = readBvbScales(source, group);
    if (fields.some(({ value }) => value == null)) throw new Error(`Missing golden score ${grade} ${group}`);
    const max = Math.max(...fields.map(({ value }) => value));
    return fields.map(({ key, ref, value }) => ({ grade, group, key, ref, value, highest: value === max }));
  });
}).filter(({ highest, ref }) => (!maximumOnly || highest) && (scoreRef === undefined || ref === scoreRef))
  .sort((a, b) => Number(b.highest) - Number(a.highest));
if (!pairs.length) throw new Error("No matching scores for the selected grades and filters");
write("design", pairs);

async function probe(settings, route, body, read) {
  try {
    const response = await fetch(gatewayEndpoint(settings.baseUrl, route), {
      method: "POST",
      headers: { Authorization: `Bearer ${settings.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: settings.model, ...body }),
      signal: AbortSignal.timeout(20_000),
    });
    return { status: response.status, ok: response.ok && read(await response.json()) };
  } catch (error) {
    return { ok: false, code: error.cause?.code ?? error.name };
  }
}
const preflight = chat && embedding?.model === "EmbeddingsGigaR" ? await Promise.all([
  probe(embedding, "embeddings", { input: ["контроль подключения"] }, (body) => body.data?.[0]?.embedding?.length === 2560),
  probe(chat, "chat/completions", { messages: [{ role: "user", content: "Ответь одним словом." }], max_tokens: 16 },
    (body) => Boolean(body.choices?.[0]?.message?.content)),
]) : null;
if (!preflight?.every(({ ok }) => ok)) {
  write("summary", { ...manifest, status: "blocked", preflight, plannedPairs: pairs.length, scoredPairs: 0 });
  console.error("Live preflight failed. See summary.json.");
  process.exit(1);
}

for (const name of ["runs", "pairs"]) writeFileSync(`${out}/${name}.jsonl`, "");
const baselines = new Map();
const results = [];
async function run(source, grade, variant) {
  const started = Date.now();
  let retrievalRefs;
  const events = [];
  try {
    const tested = await runBvbAssessment(source, {
      municipality, allowPreliminary: true,
      recommendationAudit: {
        onGeneration: ({ data, ...event }) => events.push(event),
        onRetrieval: (retrieval) => { retrievalRefs = retrieval.professionIds; },
      },
    });
    const recommendation = tested.recommendation;
    const generation = recommendation?.generation;
    const evidence = new Set(tested.profile?.dossier.answers.map(({ ref }) => ref));
    const hypotheses = (recommendation?.hypotheses ?? []).map((hypothesis, index) => ({
      rank: index + 1, id: hypothesis.profession_id, name: hypothesis.name, why: hypothesis.why,
      refs: hypothesis.evidence_refs, ungroundedRefs: hypothesis.evidence_refs.filter((ref) => !evidence.has(ref)),
    }));
    return { grade, variant, latencyMs: Date.now() - started, summary: recommendation?.summary,
      hypotheses, retrievalRefs, generation, events,
      live: generation?.retrievalMode === "semantic" && generation?.mode === "llm",
      interpretationMode: tested.interpretation?.status, readiness: tested.readiness, warnings: recommendation?.warnings };
  } catch (error) {
    return { grade, variant, live: false, error: error.name, latencyMs: Date.now() - started, events };
  }
}
function similarity(left, right) {
  const union = new Set([...left, ...right]);
  return union.size ? [...union].filter((id) => left.includes(id) && right.includes(id)).length / union.size : null;
}
function compare(baseline, variant, pair) {
  if (!baseline.live || !variant.live) return { ...pair, comparable: false,
    reason: !baseline.live ? "baseline_not_semantic_llm" : "masked_not_semantic_llm" };
  const full = baseline.hypotheses;
  const masked = variant.hypotheses;
  const ids = (items) => items.map(({ id }) => id);
  return {
    ...pair, comparable: true,
    sameLeader: full[0] && masked[0] ? full[0].id === masked[0].id : null,
    mainJaccard: similarity(ids(full.slice(0, 3)), ids(masked.slice(0, 3))),
    alternativesJaccard: similarity(ids(full.slice(3)), ids(masked.slice(3))),
    topKJaccard: similarity(ids(full), ids(masked)),
    baselineCount: full.length, maskedCount: masked.length,
    maskedRefLeaks: masked.flatMap(({ refs }) => refs).filter((ref) => ref === pair.ref).length,
    unknownRefs: masked.flatMap(({ ungroundedRefs }) => ungroundedRefs).length,
    sharedExplanations: masked.flatMap((current) => {
      const previous = full.find(({ id }) => id === current.id);
      if (!previous) return [];
      return [{ id: current.id, sameText: previous.why === current.why,
        referenceJaccard: similarity(previous.refs, current.refs),
        directlyCitedMaskedScore: previous.refs.includes(pair.ref) }];
    }),
  };
}
async function parallel(items, action) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, workers) }, async () => {
    while (next < items.length) await action(items[next++]);
  }));
}
await parallel(profiles, async ({ grade, source }) => {
  const runResult = await run(source, grade, "full");
  baselines.set(grade, runResult);
  append("runs", runResult);
  console.log(`baseline grade=${grade} live=${runResult.live}`);
});
const sources = new Map(profiles.map(({ grade, source }) => [grade, source]));
function summarise(rows) {
  const comparable = rows.filter(({ comparable }) => comparable);
  const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  return { attempted: rows.length, scored: comparable.length,
    ...Object.fromEntries(["sameLeader", "mainJaccard", "alternativesJaccard", "topKJaccard", "maskedRefLeaks", "unknownRefs"].map((key) => {
      const values = comparable.map((row) => row[key]).filter((value) => value != null).map(Number);
      return [key, { mean: mean(values), denominator: values.length }];
    })) };
}
function updateSummary() {
  write("summary", { ...manifest, preflight, plannedPairs: pairs.length,
    status: results.length === pairs.length ? "finished" : "running",
    all: summarise(results), maxima: summarise(results.filter(({ highest }) => highest)),
    remainingScores: summarise(results.filter(({ highest }) => !highest)),
    byScale: Object.fromEntries(bvbScaleGroups.map((group) => [group, summarise(results.filter((row) => row.group === group))])),
  });
}
updateSummary();
for (const highest of [true, false]) {
  await parallel(pairs.filter((pair) => pair.highest === highest), async (pair) => {
    const source = sources.get(pair.grade);
    const masked = structuredClone(source);
    masked[pair.group][pair.key] = null;
    masked.extraction_status = "partial";
    masked.missing_fields.push(pair.ref.slice(4));
    if (!isDeepStrictEqual(masked.clarification_answers, source.clarification_answers)) throw new Error("Clarifications changed");
    const baseline = baselines.get(pair.grade);
    const trial = await run(masked, pair.grade, pair.ref);
    append("runs", trial);
    results.push(compare(baseline, trial, pair));
    append("pairs", results.at(-1));
    updateSummary();
    console.log(`grade=${pair.grade} masked=${pair.ref} highest=${pair.highest} comparable=${results.at(-1).comparable}`);
  });
}
if (!results.some(({ comparable }) => comparable)) process.exitCode = 1;
