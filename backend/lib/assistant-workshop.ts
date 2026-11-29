import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { NormalizedCatalog, NormalizedProfession } from "./ai/catalog";
import type { LLMClient } from "./ai/llm/client";
import {
  ageAllowsTopic, boundedHistory, classifyQuestion, professionContext, safePromptText, sourceType,
  type AssistantSource, type AssistantTopic, type AssistantTurn,
} from "./assistant-policy";
import { assistantResponseFormat, assistantResponseSchema } from "./assistant-response-schema";
import { findAssistantEvidence, type AssistantSearch } from "./assistant-search";

export const ASSISTANT_PROMPT_VERSION = "profession-assistant@1.0.0";
const promptHash = "7d266ae1f6a0c86c02cdb37f24d5d927001439a8c7b6c6c928606b0a1e875688";
const unsafeProse = [
  /https?:|www\.|\[[^\]]+\]\(|\d|[₽$€]|рубл|тысяч|миллион|зарплат|зарабат|заработ/iu,
  /гарантир|безусловно|легко\s+(?:найд[её]шь|поступишь|заработаешь)|точно\s+(?:поступ|станешь|заработ|подход)|обязан\S*\s+выбрать|единственн\S*\s+(?:верн|правильн)|тебе\s+(?:нужно|следует)\s+стать/iu,
  /вуз|университет|колледж|бакалавриат|мероприяти|фестивал|стажировк|(?:программ|курс).{0,12}обучен/iu,
  /(?:курс|компани[яию]|школ[ауые]|центр |конкурс)\S*\s+[«"“А-ЯЁA-Z]/u,
];
function isSafeProse(text: string, catalogRecord = "") {
  // A catalog skill such as 3D modelling is terminology, not a numeric claim.
  const checked = /\b3d\b/iu.test(catalogRecord) ? text.replace(/\b3d\b/giu, "") : text;
  return !unsafeProse.some((pattern) => pattern.test(checked));
}
const noData = "Достоверных данных по этому вопросу пока мало. Если есть официальная страница организации, проверь условия там.";
const clarify = "Что ты хочешь узнать о выбранной профессии — о работе, навыках или о том, как её попробовать?";

export async function loadAssistantPrompt() {
  const prompt = await readFile(path.resolve("prompts", "profession-assistant", "1.0.0.md"), "utf8");
  if (createHash("sha256").update(prompt.replace(/\r\n?/g, "\n")).digest("hex") !== promptHash) {
    throw new Error("assistant_prompt_hash_mismatch");
  }
  return prompt;
}

function present(status: "success" | "out_of_domain" | "needs_clarification" | "insufficient_data", answer: string, sources: AssistantSource[] = []) {
  return { status, answer, sources, source_type: sourceType(sources) };
}

export async function answerProfessionQuestion(input: {
  profession: NormalizedProfession;
  catalog: NormalizedCatalog;
  grade: number;
  question: string;
  history: readonly AssistantTurn[];
  search?: AssistantSearch;
  getClient: () => LLMClient;
}) {
  const deadlineAt = Date.now() + 35_000;
  const history = boundedHistory(input.history);
  const decision = classifyQuestion(input.question, history, input.profession.name);
  if (decision.status === "out_of_domain") {
    return present("out_of_domain", "Я помогу разобраться в работе и задачах выбранной профессии. О чём хочешь узнать?");
  }
  if (decision.status === "needs_clarification") return present("needs_clarification", clarify);

  const question = safePromptText(input.question, 1500);
  const { profession, evidence: internal } = professionContext(input.profession, input.catalog, input.grade, decision.topics, decision.fresh, question);
  const topics = decision.topics.filter((topic) => ageAllowsTopic(profession.age_group, topic));
  if (!topics.length) {
    return present("insufficient_data", "Для твоего возраста здесь можно разобрать задачи профессии и способы попробовать их. О какой задаче хочешь узнать?");
  }
  const needed = topics.filter((topic) => !internal.some((item) => item.topic === topic && item.record));
  const external = await findAssistantEvidence(input.search, profession.name, needed);
  const evidence = [...internal, ...external].filter((item) => item.record && topics.includes(item.topic));
  if (!evidence.length) return present("insufficient_data", noData);

  const response = await input.getClient().chat([
    { role: "system", content: await loadAssistantPrompt() },
    { role: "user", content: JSON.stringify({
      profession, question, history, topics,
      missing_topics: decision.topics.filter((topic) => !evidence.some((item) => item.topic === topic)),
      evidence: evidence.map(({ ref, topic, source, record }) => ({ ref, topic, type: source.type, record })),
    }) },
  ], { timeoutMs: 30_000, deadlineAt, maxAttempts: 1, maxTokens: 650, temperature: 0.2, responseFormat: assistantResponseFormat });
  const text = response.text.trim().replace(/^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/iu, "$1");
  const parsed = assistantResponseSchema.parse(JSON.parse(text));
  const selected = parsed.source_refs.map((ref) => evidence.find((item) => item.ref === ref));
  if (parsed.profession_id !== profession.id ||
      new Set(parsed.source_refs).size !== parsed.source_refs.length ||
      selected.some((entry) => !entry) || (parsed.status === "success" && !selected.length) ||
      (parsed.status === "needs_clarification" && selected.length) ||
      /https?:|www\./iu.test(parsed.answer)) throw new Error("assistant_invalid_output");

  if (parsed.status === "needs_clarification") {
    const question = parsed.answer.trim();
    return present("needs_clarification", question && isSafeProse(question) ? question : clarify);
  }

  const selectedEvidence = selected.filter((item) => item !== undefined);
  const sources = selectedEvidence.map(({ source }) => source);
  const covered = new Set<AssistantTopic>();
  const paragraphs = selectedEvidence.flatMap((item, index) => {
    if (item.topic === "profession" && item.source.type === "internal") {
      const explanation = parsed.answer.trim();
      if (!explanation || !isSafeProse(explanation, item.record)) throw new Error("assistant_invalid_prose");
      covered.add(item.topic);
      return [`${explanation} [${index + 1}]`];
    }
    if (!decision.fresh || item.source.type !== "external") covered.add(item.topic);
    return [item.source.type === "external"
      ? `Внешняя выдержка. «${item.record}» [${index + 1}]`
      : `${item.record} [${index + 1}]`];
  });
  if (sources.some(({ type }) => type === "external")) {
    paragraphs.push("Выдержка помогает найти источник. Актуальные условия и даты уточни на его странице.");
  }
  const incomplete = parsed.status === "insufficient_data" || decision.topics.some((topic) => !covered.has(topic));
  if (incomplete) paragraphs.push(noData);
  return present(incomplete ? "insufficient_data" : "success", paragraphs.join("\n\n"), sources);
}
