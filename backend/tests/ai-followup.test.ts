import assert from "node:assert/strict";
import test from "node:test";

import { generateValidatedResponse } from "../lib/ai/generate.ts";
import { buildPrompt } from "../lib/ai/prompts.ts";
import type { ValidationContext } from "../lib/ai/validate.ts";
import { prepareSofiInput } from "../lib/sofi-adapter.ts";
import { runSofiPipeline } from "../lib/sofi-pipeline.ts";

const context: ValidationContext = {
  tier: "9-11",
  catalogProfessionIds: new Set(["prof_001"]),
  candidateProfessionIds: new Set(["prof_001"]),
  industryIds: new Set(["ind_001"]),
  answerRefs: new Set(["A1"]),
  candidateEvidenceRefs: { prof_001: new Set(["A1"]) },
  professionIndustryById: { prof_001: "ind_001" },
  candidateTrialIds: { prof_001: new Set(["trial_024"]) },
  candidateProgramIds: { prof_001: new Set() },
  activityTypes: new Set(),
};

const why = "Интерес к ремонту механизмов можно проверить на практике. Инженер-механик ищет причины поломок оборудования.";
const longSeniorSummary = [
  "Тебе интересно разбираться, как устроены механизмы, искать причины поломок и проверять свои догадки на практике, поэтому стоит присмотреться к задачам, связанным с ремонтом оборудования.",
  "Попробуй изучить схему знакомого устройства.",
].join(" ");
const payload = {
  schema_version: "1.0.0", status: "ok", summary: "Тебе интересно, как устроены механизмы.",
  next_step: "Рассмотри схему станка.", warnings: [],
  path_note: "Очень ".repeat(30) + "длинная рекомендация.",
  industries: [{ industry_id: "ind_001", why: "Поддерживает интерес.", evidence_refs: [] }],
  hypotheses: [{
    profession_id: "prof_001", industry_id: "ind_001", why, evidence_refs: ["A1"],
    activity_links: [{ type: "trial_099", evidence_refs: ["A1"] }],
    match_strength: "moderate", what_to_try: "Найди узлы на чертеже.",
    trial_ids: ["trial_024", "trial_999"], program_ids: ["prog_999"], watch_out: "",
  }],
};

test("prompt hashes validate with platform-specific line endings", async () => {
  for (const tier of ["1-5", "6-8", "9-11"] as const) {
    assert.ok((await buildPrompt(tier)).length > 0);
  }
});

test("a transient chat timeout gets a second attempt within the deadline without exposing invalid links", async () => {
  let calls = 0;
  const generated = await generateValidatedResponse({
    async chat() {
      if (++calls === 1) throw new Error("LLM_FAILED_ALL_ATTEMPTS: ECONNABORTED");
      return { text: JSON.stringify(payload), latencyMs: 1 };
    },
  }, [], context, Date.now() + 10000);
  const data = generated.validation.data;
  assert.equal(generated.attempts, 2);
  assert.ok("hypotheses" in data && "path_note" in data);
  assert.equal(data.hypotheses[0].why, why);
  assert.deepEqual(data.hypotheses[0].trial_ids, ["trial_024"]);
  assert.deepEqual(data.hypotheses[0].program_ids, []);
  assert.deepEqual(data.hypotheses[0].activity_links, []);
  assert.deepEqual(data.industries, []);
  assert.equal(data.path_note, "");
});

test("optional metadata repair does not make unsupported evidence valid", async () => {
  const answer = { ...payload, hypotheses: [{ ...payload.hypotheses[0], evidence_refs: ["A99"] }] };
  await assert.rejects(generateValidatedResponse({
    async chat() {
      return { text: JSON.stringify(answer), latencyMs: 1 };
    },
  }, [], context, Date.now() + 10000), /LLM_VALIDATION_FAILED.*A99/);
});

test("the senior pipeline retains grounded output if a retry cannot add supported hypotheses", async () => {
  const prepared = prepareSofiInput({
    profile: { schoolGrade: 10, municipality: "Екатеринбург" },
    diagnosticAnswers: [
      { questionId: "future_direction", answer: "Хочу проектировать механизмы" },
      { questionId: "tasks", answer: "Хочу попробовать отремонтировать оборудование" },
    ],
  });
  let calls = 0;
  const result = await runSofiPipeline({ prepared, professions: [] }, {
    client: {
      async chat(messages) {
        calls++;
        const { candidates } = JSON.parse(messages[1].content) as {
          candidates: Array<{ profession_id: string; industry_id: string; evidence_refs: string[] }>;
        };
        const candidate = candidates.find(({ profession_id }) => profession_id === "prof_001");
        assert.ok(candidate?.evidence_refs.length);
        const { profession_id, industry_id, evidence_refs } = candidate;
        const response = {
          ...payload,
          summary: longSeniorSummary,
          path_note: "",
          industries: [],
          hypotheses: [{ ...payload.hypotheses[0], profession_id, industry_id, evidence_refs,
            activity_links: [], trial_ids: [], program_ids: [] }],
        };
        return { text: JSON.stringify(response), latencyMs: 1 };
      },
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.generation?.mode, "llm");
  assert.equal(result.generation?.attempts, 2);
  assert.equal(result.summary, longSeniorSummary);
  assert.equal(result.hypotheses?.[0]?.why, why);
  assert.ok(result.warnings?.includes("summary_sentence_too_long"));
});

test("a long senior summary never masks a fabricated evidence reference", async () => {
  const answer = { ...payload, summary: longSeniorSummary, path_note: "", industries: [],
    hypotheses: [{ ...payload.hypotheses[0], evidence_refs: ["A99"] }] };
  await assert.rejects(generateValidatedResponse({
    async chat() { return { text: JSON.stringify(answer), latencyMs: 1 }; },
  }, [], context, Date.now() + 10000), (error: Error) => {
    assert.match(error.message, /LLM_VALIDATION_FAILED.*выдуманный ref A99/);
    assert.doesNotMatch(error.message, /предложение превышает/);
    return true;
  });
});

test("retrieval fallback reports both rejected chat attempts", async () => {
  const prepared = prepareSofiInput({
    profile: { schoolGrade: 9, municipality: "Екатеринбург" },
    diagnosticAnswers: [
      { questionId: "future_direction", answer: "Хочу проектировать механизмы" },
      { questionId: "tasks", answer: "Хочу попробовать отремонтировать оборудование" },
    ],
  });
  let calls = 0;
  const result = await runSofiPipeline({ prepared, professions: [] }, {
    client: { async chat() { calls++; return { text: "{}", latencyMs: 1 }; } },
  });
  assert.equal(calls, 2);
  assert.equal(result.generation?.mode, "retrieval_only");
  assert.equal(result.generation?.attempts, 2);
});

test("lexical fallback ranks a changed interest above the repeated generic answer", async (t) => {
  t.mock.method(console, "log", () => {});
  const oldModel = process.env.LLM_EMBEDDINGS_MODEL;
  const oldMock = process.env.USE_MOCK_EMBEDDINGS;
  delete process.env.LLM_EMBEDDINGS_MODEL;
  process.env.USE_MOCK_EMBEDDINGS = "false";
  t.after(() => {
    if (oldModel === undefined) delete process.env.LLM_EMBEDDINGS_MODEL;
    else process.env.LLM_EMBEDDINGS_MODEL = oldModel;
    if (oldMock === undefined) delete process.env.USE_MOCK_EMBEDDINGS;
    else process.env.USE_MOCK_EMBEDDINGS = oldMock;
  });
  const pairs = [
    ["Хочу проектировать механизмы, ремонтировать станки и разбираться в оборудовании", "ind_001"],
    ["Хочу создавать логотипы, макеты книг и оформление плакатов", "ind_012"],
    ["Хочу выращивать сельскохозяйственные растения, изучать плодородие и повышать урожайность", "ind_015"],
    ["Хочу измерять загрязнение воды и воздуха и проводить экологический мониторинг", "ind_016"],
  ];
  for (const [interest, expected] of pairs) {
    const prepared = prepareSofiInput({
      profile: { schoolGrade: 8, municipality: "Екатеринбург" },
      diagnosticAnswers: [
        { questionId: "future_direction", answer: interest },
        { questionId: "tasks", answer: "Хочу попробовать реальную задачу и обсудить, что получилось" },
      ],
    });
    const result = await runSofiPipeline({ prepared, professions: [] }, { retrievalOnly: true });
    assert.equal(result.generation?.retrievalMode, "lexical");
    const hypothesis = result.hypotheses?.[0] as { industry_id: string } | undefined;
    assert.equal(hypothesis?.industry_id, expected);
  }
});

test("age-specific schemas reject professions in grade five and education routes or salary in grades six to eight", async () => {
  const { validateResponse } = await import("../lib/ai/validate.ts");
  const { getRecommendationResponseFormat } = await import("../lib/ai/output-json-schema.ts");
  const middle = { ...context, tier: "6-8" as const };
  const { program_ids, watch_out, ...hypothesis } = payload.hypotheses[0];
  const { path_note, ...base } = payload;
  const valid = { ...base, industries: [], hypotheses: [{ ...hypothesis, trial_ids: [], activity_links: [] }] };
  assert.equal(validateResponse(JSON.stringify(valid), middle).success, true);
  assert.equal(validateResponse(JSON.stringify({ ...valid, hypotheses: [...valid.hypotheses, ...valid.hypotheses] }), middle).success, false);
  assert.equal(validateResponse(JSON.stringify({ ...valid, hypotheses: [{ ...valid.hypotheses[0], program_ids: [] }] }), middle).success, false);
  assert.equal(validateResponse(JSON.stringify({ ...valid, next_step: "Узнай об университете и заработке." }), middle).success, false);
  const junior = { ...context, tier: "1-5" as const };
  const { hypotheses, industries, ...common } = valid;
  const interests = { ...common, status: "no_match", interest_tags: [], activity_ids: [] };
  assert.equal(validateResponse(JSON.stringify(interests), junior).success, true);
  assert.equal(validateResponse(JSON.stringify({ ...interests, hypotheses }), junior).success, false);
  const middleFormat = getRecommendationResponseFormat("6-8").json_schema.schema.properties as Record<string, { maxItems?: number }>;
  assert.equal(middleFormat.hypotheses.maxItems, 5);
});

test("duplicate LLM entries are collapsed without fabricating a replacement", async () => {
  const clean = { ...payload, path_note: "", industries: [] };
  const generated = await generateValidatedResponse({
    async chat() {
      return { text: JSON.stringify({ ...clean, hypotheses: Array(6).fill(clean.hypotheses[0]) }), latencyMs: 1 };
    },
  }, [], context, Date.now() + 10000);
  const data = generated.validation.data;
  assert.ok("hypotheses" in data);
  assert.equal(generated.attempts, 1);
  assert.equal(data.hypotheses.length, 1);
  assert.equal(data.hypotheses[0].why, why);
});

test("an overlong optional next step keeps supported hypotheses in the first LLM response", async () => {
  const clean = { ...payload, path_note: "", industries: [] };
  const next_step = "Рассмотри схему станка. " + "Потом ".repeat(26) + "обсуди её.";
  const generated = await generateValidatedResponse({
    async chat() { return { text: JSON.stringify({ ...clean, next_step }), latencyMs: 1 }; },
  }, [], context, Date.now() + 10000);
  const data = generated.validation.data;
  assert.equal(generated.attempts, 1);
  assert.equal(data.next_step, "Рассмотри схему станка.");
  assert.ok("hypotheses" in data);
  assert.equal(data.hypotheses[0].why, why);
  assert.deepEqual(data.hypotheses[0].evidence_refs, ["A1"]);
});

test("elementary answers retain supported prose when the model adds unknown catalog IDs", async () => {
  const junior: ValidationContext = { ...context, tier: "1-5", activityTypes: new Set(["trial_024"]) };
  const supported = { industry_id: "ind_001", tag: "Механизмы", why: "Тебе интересно собирать модели.", evidence_refs: ["A1"] };
  const unknown = { ...supported, industry_id: "ind_017" };
  const raw = {
    schema_version: "1.0.0", status: "ok", summary: "Тебе нравится собирать модели.",
    interest_tags: [supported, unknown], activity_ids: ["trial_024", "trial_100"],
    next_step: "Собери модель вместе со взрослым.", warnings: [],
  };
  const generate = (value: typeof raw) => generateValidatedResponse({
    async chat() { return { text: JSON.stringify(value), latencyMs: 1 }; },
  }, [], junior, Date.now() + 10000);
  const result = await generate(raw);
  assert.equal(result.attempts, 1);
  assert.deepEqual(result.validation.data, { ...raw, interest_tags: [supported], activity_ids: ["trial_024"] });
  const tooLong = { ...supported, why: "Дома можно попробовать построить мост из бумаги, карандашей, картона и деревянных палочек." };
  const repaired = await generate({ ...raw, interest_tags: [supported, tooLong, unknown] });
  assert.deepEqual(repaired.validation.data, result.validation.data);
  const longSummary = "Тебе может быть интересно создавать простые модели роботов и придумывать свои игры.";
  const summaryRepaired = await generate({ ...raw, summary: raw.summary + " " + longSummary });
  assert.deepEqual(summaryRepaired.validation.data, result.validation.data);
  assert.equal(summaryRepaired.attempts, 1);
  await assert.rejects(generate({ ...raw, summary: longSummary }), /summary: предложение превышает/);
  await assert.rejects(generate({ ...raw, summary: raw.summary + " " + longSummary + " Зарплата высокая." }), /summary: запрещенное слово/);
  await assert.rejects(generate({ ...raw, interest_tags: [unknown] }), /LLM_VALIDATION_FAILED/);
  await assert.rejects(generate({ ...raw, interest_tags: [{ ...supported, evidence_refs: ["A99"] }, unknown] }), /A99/);
});

test("explanations reject visible evidence aliases and unsupported occupational AI claims", async () => {
  const { validateResponse } = await import("../lib/ai/validate.ts");
  const clean = { ...payload, path_note: "", industries: [], hypotheses: [{ ...payload.hypotheses[0], activity_links: [], trial_ids: [], program_ids: [] }] };
  const input = (why: string) => JSON.stringify({ ...clean, hypotheses: [{ ...clean.hypotheses[0], why }] });
  const conditions = { ...context, candidateDescriptions: { prof_001: "Разрабатывает механизмы и диагностирует оборудование." } };
  const alias = validateResponse(input("Ответ на Aдва указывает на интерес к механизмам."), conditions);
  assert.ok(!alias.success && alias.errors.some((error) => error.includes("техническую ссылку")));
  const unsupported = validateResponse(input("Инженер использует искусственный интеллект для ремонта."), conditions);
  assert.ok(!unsupported.success && unsupported.errors.some((error) => error.includes("не подтверждено карточкой")));
  assert.equal(validateResponse(input("Тебе интересно, как работает искусственный интеллект. В механике можно исследовать устройство станка."), conditions).success, true);
  assert.equal(validateResponse(input(why), conditions).success, true);
});

test("removes leaked technical citation wording without replacing the explanation", async () => {
  const whyWithAlias = "Ответ на Aдва указывает на интерес к ремонту. Инженер ищет причины поломок.";
  const raw = { ...payload, path_note: "", industries: [], hypotheses: [{ ...payload.hypotheses[0], why: whyWithAlias }] };
  const result = await generateValidatedResponse({
    async chat() { return { text: JSON.stringify(raw), latencyMs: 1 }; },
  }, [], context, Date.now() + 10000);
  const data = result.validation.data;
  assert.ok("hypotheses" in data);
  assert.equal(result.attempts, 1);
  assert.equal(data.hypotheses[0].why, "Ответ указывает на интерес к ремонту. Инженер ищет причины поломок.");
  assert.deepEqual(data.hypotheses[0].evidence_refs, ["A1"]);
});


test("a short valid response gets one correction without losing the best valid answer", async () => {
  const ids = ["prof_001", "prof_002", "prof_003", "prof_004", "prof_005"];
  const ctx: ValidationContext = {
    ...context,
    catalogProfessionIds: new Set(ids),
    candidateProfessionIds: new Set(ids),
    candidateEvidenceRefs: Object.fromEntries(ids.map(id => [id, new Set(["A1"])])),
    professionIndustryById: Object.fromEntries(ids.map(id => [id, "ind_001"])),
  };
  const full = { ...payload, path_note: "", industries: [], hypotheses: ids.map(profession_id => ({
    ...payload.hypotheses[0], profession_id, activity_links: [], trial_ids: [], program_ids: [],
  })) };
  const short = { ...full, hypotheses: full.hypotheses.slice(0, 2) };
  for (const failCorrection of [false, true]) {
    let calls = 0;
    const generated = await generateValidatedResponse({
      async chat() {
        calls++;
        if (calls === 2 && failCorrection) throw new Error("LLM_FAILED_ALL_ATTEMPTS: ECONNABORTED");
        return { text: JSON.stringify(calls === 1 ? short : full), latencyMs: 1 };
      },
    }, [], ctx, Date.now() + 10000);
    assert.equal(calls, 2);
    assert.ok("hypotheses" in generated.validation.data);
    assert.equal(generated.validation.data.hypotheses.length, failCorrection ? 2 : 5);
  }
});

const emptySenior = { ...payload, path_note: "", industries: [], hypotheses: [], status: "low_signal" };

test("contradictory empty and weak responses get one evidence-based correction within the original deadline", async () => {
  for (const first of [emptySenior, { ...emptySenior, status: "no_match" },
    { ...payload, hypotheses: [{ ...payload.hypotheses[0], match_strength: "weak" }] }]) {
    let calls = 0;
    const deadline = Date.now() + 10000;
    const generated = await generateValidatedResponse({
      async chat(messages, opts) {
        assert.equal(opts.deadlineAt, deadline);
        assert.equal(opts.maxAttempts, 1);
        if (++calls === 2) {
          assert.match(messages.at(-1)!.content, /status ok/);
          assert.deepEqual(JSON.parse(messages.at(-1)!.content).allowed_ids.evidence_by_profession.prof_001, ["A1"]);
        }
        return { latencyMs: 1, text: JSON.stringify(calls === 1 ? first : payload) };
      },
    }, [], context, deadline);
    assert.equal(calls, 2);
    assert.equal(generated.validation.data.status, "ok");
  }
});

test("no speculative retry without evidence or time", async () => {
  let calls = 0;
  const client = { async chat() { calls++; return { latencyMs: 1, text: JSON.stringify(emptySenior) }; } };
  const noSupport = await generateValidatedResponse(client, [], { ...context, supportedCandidateIds: new Set() }, Date.now() + 10000);
  assert.equal(noSupport.attempts, 1);
  await assert.rejects(generateValidatedResponse(client, [], context, Date.now() + 1000), /LLM_EMPTY_HYPOTHESES/);
  assert.equal(calls, 2);
});

test("a second empty answer falls back to five distinct grounded catalog hypotheses in both older tiers", async () => {
  for (const grade of [7, 9]) {
    const prepared = prepareSofiInput({
      profile: { schoolGrade: grade },
      diagnosticAnswers: [
        { questionId: "future_direction", answer: "Хочу проектировать механизмы, ремонтировать станки и разбираться в оборудовании" },
        { questionId: "tasks", answer: "Собирать и чинить механизмы" },
      ],
    });
    let calls = 0;
    const result = await runSofiPipeline({ prepared, professions: [] }, {
      client: { async chat() {
        calls++;
        return { text: JSON.stringify({ ...emptySenior, status: "no_match", path_note: grade === 7 ? undefined : "" }), latencyMs: 1 };
      } },
    });
    assert.equal(calls, 2);
    assert.equal(result.generation?.mode, "retrieval_only");
    assert.equal(result.generation?.diagnostics?.fallbackReason, "empty_hypotheses");
    assert.equal(result.generation?.diagnostics?.validationErrors, 2);
    assert.equal(new Set(result.hypotheses?.map(item => item.profession_id)).size, 5);
    assert.ok(result.hypotheses?.every(item => item.evidence_refs?.length && (grade === 9 || !item.program_ids?.length)));
  }

});
test("supported full dossier retries honest no_match and corrects inconsistent low_signal without fabricating evidence",async()=>{
 const ids=["prof_001","prof_002","prof_003","prof_004","prof_005"];
 const ctx:ValidationContext={...context,answerRefs:new Set(["A1","A2"]),catalogProfessionIds:new Set(ids),candidateProfessionIds:new Set(ids),candidateEvidenceRefs:Object.fromEntries(ids.map(id=>[id,new Set(["A1"])])),professionIndustryById:Object.fromEntries(ids.map(id=>[id,"ind_001"]))};
 const full={...payload,path_note:"",industries:[],hypotheses:ids.map(profession_id=>({...payload.hypotheses[0],profession_id,activity_links:[],trial_ids:[],program_ids:[]}))};
 for(const status of ["no_match","low_signal"]){
  const empty={...full,status,hypotheses:[]};
  let calls=0;
  const result=await generateValidatedResponse({async chat(){calls++;return {text:JSON.stringify(calls===1?empty:full),latencyMs:1};}},[],ctx,Date.now()+10000);
  assert.equal(calls,2);assert.equal(result.validation.data.status,"ok");
  assert.ok("hypotheses" in result.validation.data);assert.equal(result.validation.data.hypotheses.length,5);
 }
 const noMatch={...full,status:"no_match",hypotheses:[]};
 let calls=0;
 const none=await generateValidatedResponse({async chat(){calls++;return {text:JSON.stringify(noMatch),latencyMs:1};}},[],{...ctx,candidateEvidenceRefs:{}},Date.now()+10000);
 assert.equal(calls,1);assert.equal(none.validation.data.status,"no_match");
 calls=0;
 const confirmed=await generateValidatedResponse({async chat(){calls++;return {text:JSON.stringify(noMatch),latencyMs:1};}},[],ctx,Date.now()+10000);
 assert.equal(calls,2);assert.equal(confirmed.validation.data.status,"no_match");
});

test("live false_low_signal metadata is reconciled only after correction and full validation",async()=>{
 const ctx:ValidationContext={...context,answerRefs:new Set(["A1","A2"])};
 const answer={...payload,industries:[],path_note:"",status:"low_signal",hypotheses:[{...payload.hypotheses[0],activity_links:[],trial_ids:[],program_ids:[]}]};
 let calls=0;
 const result=await generateValidatedResponse({async chat(messages){calls++;assert.ok(messages.some(m=>m.role==="system"&&m.content.includes("status low_signal запрещён")));return {text:JSON.stringify(answer),latencyMs:1};}},[],ctx,Date.now()+10000);
 assert.equal(calls,2);assert.equal(result.validation.data.status,"ok");assert.equal(result.sanitized,true);
 assert.ok("hypotheses" in result.validation.data);assert.deepEqual(result.validation.data.hypotheses,answer.hypotheses);
 for(const invalid of [{...answer,hypotheses:[{...answer.hypotheses[0],evidence_refs:["A99"]}]},{...answer,summary:"Недостаточно данных для рекомендаций."},{...answer,hypotheses:[]}]){
  await assert.rejects(generateValidatedResponse({async chat(){return {text:JSON.stringify(invalid),latencyMs:1};}},[],ctx,Date.now()+10000),/LLM_VALIDATION_FAILED/);
 }
});
test("junior runtime contract treats industries rather than empty profession candidates as the target",async()=>{
 const ctx:ValidationContext={...context,tier:"1-5",answerRefs:new Set(["A1","A2"]),candidateProfessionIds:new Set(),industryEvidenceRefs:{ind_001:new Set(["A1"])}};
 const answer={schema_version:"1.0.0",status:"low_signal",summary:"Тебе интересно изучать природу.",interest_tags:[{industry_id:"ind_001",tag:"Природа",why:"Тебе нравится наблюдать за растениями.",evidence_refs:["A1"]}],activity_ids:[],next_step:"Рассмотри растения рядом с домом.",warnings:[]};
 const result=await generateValidatedResponse({async chat(messages){assert.ok(messages.some(m=>m.role==="system"&&m.content.includes("Пустой candidates для младших — норма")));return {text:JSON.stringify(answer),latencyMs:1};}},[],ctx,Date.now()+10000);
 assert.equal(result.validation.data.status,"ok");assert.equal(result.sanitized,true);
 assert.ok("interest_tags" in result.validation.data);assert.deepEqual(result.validation.data.interest_tags,answer.interest_tags);
 await assert.rejects(generateValidatedResponse({async chat(){return {text:JSON.stringify({...answer,interest_tags:[{...answer.interest_tags[0],evidence_refs:["A2"]}]}),latencyMs:1};}},[],ctx,Date.now()+10000),/LLM_VALIDATION_FAILED/);
});

test("duplicate model recommendations are not accepted as five; only validated distinct items survive the final correction", async()=>{
 const ids=["prof_001","prof_002","prof_003","prof_004","prof_005"];
 const ctx:ValidationContext={...context,answerRefs:new Set(["A1","A2"]),catalogProfessionIds:new Set(ids),candidateProfessionIds:new Set(ids),candidateEvidenceRefs:Object.fromEntries(ids.map(id=>[id,new Set(["A1"])])),professionIndustryById:Object.fromEntries(ids.map(id=>[id,"ind_001"]))};
 const unique=ids.map(profession_id=>({...payload.hypotheses[0],profession_id,activity_links:[],trial_ids:[],program_ids:[]}));
 const repeated={...payload,industries:[],path_note:"",hypotheses:[...unique.slice(0,4),unique[0]]};
 let calls=0;
 const accepted=await generateValidatedResponse({async chat(messages){calls++;assert.ok(messages.some(m=>m.role==="system"&&m.content.includes("должен быть уникальным")));return {text:JSON.stringify(repeated),latencyMs:1};}},[],ctx,Date.now()+10000);
 assert.equal(calls,2);assert.equal(accepted.sanitized,true);
 assert.ok("hypotheses" in accepted.validation.data);
 assert.deepEqual(accepted.validation.data.hypotheses.map(h=>h.profession_id),ids.slice(0,4));
 for(const invalid of [{...unique[0],evidence_refs:["A99"]},{...unique[0],why:"У тебя талант. Ты точно станешь инженером."}]){
  await assert.rejects(generateValidatedResponse({async chat(){return {text:JSON.stringify({...repeated,hypotheses:[...unique.slice(0,4),invalid]}),latencyMs:1};}},[],ctx,Date.now()+10000),/LLM_VALIDATION_FAILED/);
 }
});


test("one supported candidate still triggers reconsideration of an empty senior result", async () => {
  const ctx = { ...context, answerRefs: new Set(["A1", "A2"]) };
  const full = { ...payload, path_note: "", industries: [], hypotheses: [{ ...payload.hypotheses[0], activity_links: [], trial_ids: [], program_ids: [] }] };
  let calls = 0;
  const result = await generateValidatedResponse({ async chat() {
    calls++; return { text: JSON.stringify(calls === 1 ? { ...full, status: "no_match", hypotheses: [] } : full), latencyMs: 1 };
  } }, [], ctx, Date.now() + 10000);
  assert.equal(calls, 2);
  assert.ok("hypotheses" in result.validation.data);
  assert.equal(result.validation.data.hypotheses.length, 1);
});

test("persistent empty senior model result falls back to actual evidence-backed candidates", async () => {
  const prepared = prepareSofiInput({
    profile: { schoolGrade: 9, municipality: "Екатеринбург" },
    diagnosticAnswers: [
      { questionId: "future_direction", answer: "Хочу проектировать механизмы, ремонтировать станки и разбираться в оборудовании" },
      { questionId: "tasks", answer: "Хочу попробовать реальную задачу и обсудить, что получилось" },
    ],
  });
  const expected = await runSofiPipeline({ prepared, professions: [] }, { retrievalOnly: true });
  assert.ok((expected.hypotheses?.length ?? 0) > 0, "fixture must have catalog-backed matches");
  let calls = 0;
  const empty = { ...payload, path_note: "", industries: [], status: "no_match", hypotheses: [] };
  const result = await runSofiPipeline({ prepared, professions: [] }, { client: { async chat() {
    calls++; return { text: JSON.stringify(empty), latencyMs: 1 };
  } } });
  assert.equal(calls, 2);
  assert.equal(result.generation?.mode, "retrieval_only");
  assert.equal(result.generation?.diagnostics?.fallbackReason, "empty_hypotheses");
  assert.deepEqual(result.hypotheses, expected.hypotheses);
});
