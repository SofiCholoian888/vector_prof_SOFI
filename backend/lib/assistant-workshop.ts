import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { NormalizedCatalog, NormalizedProfession } from "./ai/catalog";
import type { LLMClient } from "./ai/llm/client";
import {
  ageAllowsTopic, ASSISTANT_QUESTION_LIMIT, assistantTerms, boundedHistory, classifyQuestion, professionContext, safePromptText, sourceType,
  type AssistantSource, type AssistantTopic, type AssistantTurn,
} from "./assistant-policy";
import { verifyAssistantAnswer } from "./assistant-answer-guard";
import { countMetric, observeDuration, recordAssistantCost, recordAssistantUsage } from "./observe";
import { assistantResponseFormat, assistantResponseSchema } from "./assistant-response-schema";
import { findAssistantEvidence, type AssistantSearch } from "./assistant-search";

const promptVersion = "1.0.1";
export const ASSISTANT_PROMPT_VERSION = `profession-assistant@${promptVersion}`;
const promptHash = "56e02a1a18fd146848346c165d7fd586d63da99c5dfed70e8f724e850f7b98bf";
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
  const prompt = await readFile(path.resolve("prompts", "profession-assistant", `${promptVersion}.md`), "utf8");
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
  enableAn04Demo?: boolean;
  classification?: "relevant" | "out_of_domain" | "needs_clarification";
  getClient: () => LLMClient;
  reviewModelAnswer?: boolean;
}) {
  if (input.grade < 6) return present("insufficient_data", "Примерочная доступна с шестого класса.");
  const deadlineAt = Date.now() + (input.reviewModelAnswer ? 46_000 : 35_000);
  const history = boundedHistory(input.history);
  const decision = classifyQuestion(input.question, history, input.profession.name);
  const status = input.classification ?? decision.status;
  if (status === "out_of_domain") {
    return present("out_of_domain", "Я помогу разобраться в работе и задачах выбранной профессии. О чём хочешь узнать?");
  }
  if (status === "needs_clarification" || decision.status === "out_of_domain") return present("needs_clarification", clarify);

  const question = safePromptText(input.question, ASSISTANT_QUESTION_LIMIT);
  const plan = decision.status === "relevant" ? decision : { topics: ["profession"] as AssistantTopic[], fresh: false };
  const { profession, comparison, evidence: internal } = professionContext(input.profession, input.catalog, input.grade, plan.topics, plan.fresh, question, input.enableAn04Demo);
  const topics = plan.topics.filter((topic) => ageAllowsTopic(profession.age_group, topic));
  if (!topics.length) {
    return present("insufficient_data", "Для твоего возраста здесь можно разобрать задачи профессии и способы попробовать их. О какой задаче хочешь узнать?");
  }
  const needed = topics.filter((topic) => !internal.some((item) => item.topic === topic && item.record));
  const external = await findAssistantEvidence(input.search, profession, needed, question);
  const evidence = internal.filter((item) => item.record && topics.includes(item.topic));
  const externalNotice = "Поиск нашёл страницы по теме. Сведения из выдачи требуют проверки на странице источника.";
  if (!evidence.length) {
    return present("insufficient_data", external.length ? `${noData} ${externalNotice}` : noData,
      external.map(({ source }) => source));
  }

  const client = input.getClient();
  const generationStarted = Date.now();
  countMetric("assistant.generation.calls");
  const response = await client.chat([
    { role: "system", content: await loadAssistantPrompt() },
    { role: "user", content: JSON.stringify({
      profession, comparison, question, history, topics,
      missing_topics: plan.topics.filter((topic) => !evidence.some((item) => item.topic === topic)),
      evidence: evidence.map(({ ref, topic, source, record }) => ({ ref, topic, type: source.type, record })),
    }) },
  ], { timeoutMs: 30_000, deadlineAt, maxAttempts: 1, maxTokens: 650, temperature: 0.2, responseFormat: assistantResponseFormat });
  observeDuration("assistant.generation", Date.now() - generationStarted);
  recordAssistantCost(response.providerCostUsd);
  recordAssistantUsage(response.usage);
  if (response.finishReason && response.finishReason !== "stop") throw new Error("assistant_generation_truncated");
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
  const career = selectedEvidence.filter(({ topic }) => topic === "profession");
  let modelExplanation: string | undefined;
  const paragraphs = selectedEvidence.flatMap((item, index) => {
    if (item.topic === "profession" && item.source.type === "internal") {
      if (item !== career[0]) return [];
      if (comparison) {
        const left = career.find(({ source }) => source.id === profession.id);
        const right = career.find(({ source }) => source.id === comparison.id);
        if (!left || !right) return ["Для сравнения нужно подтвердить сведения об обеих профессиях."];
        covered.add(item.topic);
        return [
          `${profession.name}. ${left.record} [${selectedEvidence.indexOf(left) + 1}]`,
          `${comparison.name}. ${right.record} [${selectedEvidence.indexOf(right) + 1}]`,
        ];
      }
      const explanation = parsed.answer.trim();
      if (!explanation || !isSafeProse(explanation, item.record)) {
        if (plan.topics.some((topic) => !topics.includes(topic))) return [`${item.record} [${index + 1}]`];
        throw new Error("assistant_invalid_prose");
      }
      const names = new Set(assistantTerms(profession.name));
      const terms = new Set(assistantTerms(item.record).filter((word) => !names.has(word)));
      const personalChoice = /(?:мне|я).{0,24}(?:выбрать|подходит)/iu.test(question);
      const supported = explanation.split(/(?<=[.!?])\s+|\n+/u).every((sentence) =>
        assistantTerms(sentence).some((word) => terms.has(word)) ||
        (personalChoice && /(?:выбор|решение).{0,18}(?:за тобой|оста[её]тся)/iu.test(sentence))
      );
      covered.add(item.topic);
      if (supported) modelExplanation = explanation;
      return [`${supported ? explanation : item.record} [${index + 1}]`];
    }
    covered.add(item.topic);
    return [`${item.record} [${index + 1}]`];
  });
  if (input.reviewModelAnswer && modelExplanation) {
    await verifyAssistantAnswer({
      question, grade: input.grade, history,
      facts: selectedEvidence.map(({ ref, topic, record }) => ({ ref, topic, record })),
    }, modelExplanation, deadlineAt, client);
  }
  if (external.length) {
    sources.push(...external.map(({ source }) => source));
    paragraphs.push(externalNotice);
  }
  const incomplete = parsed.status === "insufficient_data" || plan.topics.some((topic) => !covered.has(topic));
  if (incomplete) paragraphs.push(noData);
  return present(incomplete ? "insufficient_data" : "success", paragraphs.join("\n\n"), sources);
}
