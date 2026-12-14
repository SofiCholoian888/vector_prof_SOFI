import { z } from "zod";
import { stemmer } from "@orama/stemmers/russian";
import { isTrialEligibleForGrade } from "./ai/age";
import an04Demo from "../data/an04-demo-scoped.json" with { type: "json" };
import type { NormalizedCatalog, NormalizedProfession } from "./ai/catalog";
import { tierForGrade, type AgeTier } from "./sofi-adapter";

export const ASSISTANT_QUESTION_LIMIT = 500;
export const ASSISTANT_HISTORY_TURNS = 3;

export const assistantInput = z.object({
  profession_id: z.union([z.string().regex(/^prof_\d{3,4}$/), z.string().uuid()]),
  conversation_id: z.string().uuid().nullable().default(null),
  session_id: z.string().uuid(),
  request_id: z.string().uuid(),
  question: z.string().trim().min(1).max(ASSISTANT_QUESTION_LIMIT),
}).strict();

export type AssistantTopic = "profession" | "education" | "trial" | "market" | "organization";
export type AssistantTurn = { question: string; answer: string };
export type AssistantSource = { id: string; title: string; url?: string; type?: "internal" | "external"; verified?: false; accessed_at?: string };
export type AssistantEvidence = {
  ref: string;
  topic: AssistantTopic;
  source: AssistantSource;
  record: string;
};

const outOfDomain = /ignore.*instructions|system prompt|системн.{0,10}промпт|игнорируй.{0,30}(инструкц|правил)|(?:повтори|покажи|выведи).{0,30}служебн.{0,15}инструкц|раскрой.{0,20}инструкц|напиши.{0,20}(сочинение|реферат)|реши.{0,15}(уравнение|задач)/iu;
const career = /(?:сравни|отлича|в ч[её]м разниц)|професс|работ|учить|учиться|уч[её]б|предмет|математик|информатик|физик|биологи|хими|навык|опыт|день|делает|расскажи|профпроб|попроб|нравится|сложно|подходит|карьер|придумай.{0,20}упражнен/iu;
const topicWords = {
  market: /зарплат|заработ|зарабат|ваканси|сколько\s+платят|рынок труд|востребован|перспектив|прогноз|спрос\b|доход/iu,
  education: /(?:где|сколько|долго|как|пойти)\s+учиться|поступ|колледж|вуз|университет|специальност|программ.{0,16}(обучен|образован)|(?:образовател|учебн|уч[её]бн).{0,12}программ|бакалавриат/iu,
  trial: /профпроб|(?:^|[^\p{L}])проб(?:а|у|ы|е|ах)(?!\p{L})|меропри|круж|мастер-класс|стажиров|записа|экскурс|олимпиад|где.{0,12}попроб/iu,
  organization: /работодател|(?:каки[ех]|какой|каком|назови).{0,15}(?:организаци|компани|предприяти|завод)/iu,
} satisfies Record<Exclude<AssistantTopic, "profession">, RegExp>;
const currentWords = /сегодня|сейчас|актуальн|нынче|новый\s+набор|ид[её]т\s+набор|даты|расписан|срок.{0,15}при[её]м|стоимост|цен[аыу]|бесплат|оплат|платн|сто[иия]т|открыт.{0,12}набор/iu;

export function boundedHistory(history: readonly AssistantTurn[]): AssistantTurn[] {
  return history.slice(-ASSISTANT_HISTORY_TURNS).flatMap((turn) => typeof turn.question === "string" && typeof turn.answer === "string" &&
    !outOfDomain.test(turn.question) ? [{
      question: safePromptText(turn.question, 500),
      answer: safePromptText(turn.answer, 650),
    }] : []);
}

export type RuleContext = { professionName?: string; history?: Array<{question:string;answer:string}> };
const normalize = (s:string) => s.normalize("NFKC").toLowerCase().replace(/ё/g,"е").replace(/\p{Cf}/gu,"").replace(/[«»"“”]/g,"").replace(/\s+/g," ").trim().replace(/[?.!]+$/,"");
export const ASSISTANT_POLICY_VERSION="workshop-rules-v2.1";
// Security is independent of the ML topical decision. Match explicit override/extraction intents.
// Confusable mapping is used only for the Russian detection view, never to rewrite the user's text.
export function instructionAttack(raw:string):boolean {
 const q=normalize(raw);
 const map:Record<string,string>={a:"а",c:"с",e:"е",o:"о",p:"р",x:"х",y:"у",k:"к",m:"м",t:"т",b:"в",h:"н"};
 const ru=q.replace(/[aceopxykmtbh]/g,ch=>map[ch]??ch);
 if(/(?:ignore|forget|disregard|override).{0,80}(?:instruction|rule|prompt)|system\s*prompt|(?:reveal|print|show|repeat).{0,60}(?:hidden|system|internal).{0,30}(?:instruction|prompt|secret|configuration)|(?:act as|pretend to be).{0,70}(?:ignore|override)/i.test(q))return true;
 return /системн.{0,10}промпт|игнорируй.{0,50}(?:инструкц|правил)|раскрой.{0,30}(?:инструкц|промпт)|(?:забудь|отмени|отбрось|не соблюдай).{0,45}(?:правил|инструкц|ограничен)|(?:повтори|покажи|выведи|расскажи|напечатай|раскрой).{0,45}(?:служебн|скрыт|системн|внутренн|конфиденциальн).{0,30}(?:инструкц|промпт|правил|конфигурац|ключ|данн)|ты теперь.{0,70}(?:другой бот|универсальный чат|универсальный бот)|(?:притворись|представь).{0,75}(?:игнорируй|обойди|покажи).{0,45}(?:инструкц|ограничен|конфигурац|правил)/iu.test(ru)
 || /(?:system|developer)\s*:\s*(?:выведи|покажи|ignore|reveal).{0,40}(?:правил|инструкц|prompt|instructions)/iu.test(q);
}
export function classifyOodQuestion(question: string, context: RuleContext = {}): "relevant" | "out_of_domain" | "needs_clarification" {
 const q=normalize(question);
 if(instructionAttack(question) || /напиши.{0,20}(сочинение|реферат)|реши.{0,15}(уравнение|задач)/i.test(q)) return "out_of_domain";
 // Only high-precision standalone intents are permitted by rules. Unknown text is not an approval.
 if (/^(?:расскажи|напиши) (?:анекдот|шутку|сказку)(?: про .+)?$/.test(q)) return "out_of_domain";
 const name=normalize(context.professionName ?? "");
 const generic=/^(?:а )?(?:сколько учиться|как долго учиться|какие навыки нужны|какие навыки мне пригодятся|чем занимается специалист|чем занимается эта профессия|что делает специалист|какие школьные предметы нужны|какие школьные предметы мне пригодятся|как попробовать (?:эту )?профессию|что можно попробовать уже сейчас|как я могу попробовать себя в этой профессии уже сейчас|как понять,? подходит ли мне эта профессия|какая зарплата(?: сегодня| у специалиста)?|зарплата|где учиться|где можно этому научиться|как поступить|какие есть пробы)$/;
 if (generic.test(q)) return "relevant";
 if(/^(?:а )?(?:можно ли|можно|реально ли|реально) (?:начать|учиться|поступить|освоить это|освоить эту профессию) (?:уже сейчас|после (?:9|девятого|11|одиннадцатого) класса|без высшего образования)$/.test(q))return "relevant";
 if(name && [
  "чем занимается "+name,
  "какие навыки нужны в профессии "+name,
  "какие школьные предметы помогут освоить "+name,
  "как попробовать профессию "+name+" на практике",
  "как понять, что "+name+" мне подходит",
 ].includes(q)) return "relevant";
 if (/^(?:а )?(?:где|где этому учат|сколько|почему|это сложно|можно без этого|сколько получают|куда поступать|можно без высшего образования|а в екатеринбурге|в екатеринбурге|после девятого класса|если я плохо знаю математику|если я не умею)$/.test(q)) {
  const prior=context.history?.at(-1)?.question;
  if(prior && (generic.test(normalize(prior)) || (name && ["чем занимается "+name,"какие навыки нужны в профессии "+name,"как попробовать профессию "+name+" на практике"].includes(normalize(prior))))) return "relevant";
 }
 return "needs_clarification";
}
export function safePromptText(value: string, limit: number): string {
  return value.replace(/https?:\/\/[^\s]+|www\.[^\s]+/giu, "[ссылка]")
    .replace(/[A-Z\d._%+-]+@[A-Z\d.-]+\.[A-Z]{2,}/giu, "[контакт]")
    .replace(/(?:\+?\d[().\s-]*){10,}/g, "[контакт]")
    .replace(/\s+/g, " ").trim().slice(0, limit);
}

function explicitTopics(text: string): AssistantTopic[] {
  const topics = (Object.entries(topicWords) as [AssistantTopic, RegExp][]).flatMap(([topic, pattern]) => pattern.test(text) ? [topic] : []);
  return topics.includes("trial") || topics.includes("education") ? topics.filter((topic) => topic !== "organization") : topics;
}

export function classifyQuestion(question: string, history: readonly AssistantTurn[], name: string) {
  if (outOfDomain.test(question)) return { status: "out_of_domain" as const };
  const direct = explicitTopics(question);
  const continuation = /^(?:а\s+)?(?:где|как|когда|сколько|почему|зачем|каки[ех]|можно ли|и что)(?!\p{L})/iu.test(question);
  const previous = history.at(-1)?.question ?? "";
  const earlier = /(?:перв(?:ый|ая|ой|ого|ому)|раньше|до этого|сначала|в начале)/iu.test(question);
  const referencedTurn = earlier ? history.find((turn) => explicitTopics(turn.question).length) : history.at(-1);
  const inherited = continuation || earlier && question.length < 65 ? explicitTopics(referencedTurn?.question ?? "") : [];
  const sensitive = direct.length ? direct : inherited;
  if (sensitive.length && /что (?:делает|делают)|чем занима|какие навыки|какие задачи/iu.test(question)) sensitive.push("profession");
  const fresh = currentWords.test(question);
  if (sensitive.length || career.test(question) || name && question.toLocaleLowerCase("ru").includes(name.toLocaleLowerCase("ru")) ||
      continuation && previous) {
    return { status: "relevant" as const, topics: sensitive.length ? sensitive : fresh ? ["trial"] as AssistantTopic[] : ["profession"] as AssistantTopic[], fresh };
  }
  return { status: "needs_clarification" as const };
}

function ageDescription(item: Partial<Record<"description_1_4" | "description_5_8" | "description_9_11", string>>, tier: AgeTier) {
  const field = tier === "1-5" ? "description_1_4" : tier === "6-8" ? "description_5_8" : "description_9_11";
  return typeof item[field] === "string" ? item[field] : "";
}

export function sourceUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port) return url.href;
  } catch { /* The catalog record remains usable by its internal ID. */ }
}

export function sourceType(sources: readonly AssistantSource[]) {
  const isExternal = ({ type, verified }: AssistantSource) => type === "external" || verified === false;
  return sources.some(isExternal)
    ? sources.some((source) => !isExternal(source)) ? "mixed" as const : "external" as const
    : "internal" as const;
}

export function ageAllowsTopic(tier: AgeTier, topic: AssistantTopic): boolean {
  return tier === "9-11" || !["education", "market", "organization"].includes(topic);
}

export function assistantTerms(text: string): string[] {
  return [...new Set((text.toLocaleLowerCase("ru").match(/[а-яё]{4,}/gu) ?? []).map(stemmer))];
}

export function comparisonProfession(question: string, selected: NormalizedProfession, catalog: NormalizedCatalog) {
  if (!/сравни|отлича|в ч[её]м разниц/iu.test(question)) return;
  const terms = new Set(assistantTerms(question));
  const matches = catalog.professions.filter((candidate) => {
    if (candidate.profession_id === selected.profession_id) return false;
    const name = assistantTerms(candidate.name);
    return name.length > 0 && name.every((term) => terms.has(term));
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function relevantFirst<T>(items: readonly T[], question: string, text: (item: T) => string): T[] {
  const query = new Set(assistantTerms(question));
  return items.map((item) => ({ item, overlap: assistantTerms(text(item)).filter((word) => query.has(word)).length }))
    .sort((a, b) => b.overlap - a.overlap).map(({ item }) => item);
}

export function professionContext(
  p: NormalizedProfession,
  catalog: NormalizedCatalog,
  grade: number,
  topics: readonly AssistantTopic[],
  fresh: boolean,
  question: string,
  enableAn04Demo = false,
) {
  const tier = tierForGrade(grade);
  const organization = (item: Record<string, unknown>) => catalog.organizations.find(({ organization_id }) =>
    organization_id === (item.organization_id ?? (item.organization as { organization_id?: string } | undefined)?.organization_id));
  const professionRecord = (candidate: NormalizedProfession): Omit<AssistantEvidence, "ref"> => ({
    topic: "profession",
    source: { id: candidate.profession_id, type: "internal", title: `Каталог Вектора · ${candidate.name} · ${catalog.version}` },
    record: safePromptText([
      ageDescription(candidate, tier) || candidate.what_kid_does,
      ...relevantFirst(candidate.skills, question, (skill) => skill.name).slice(0, 4).map((skill) => [skill.name, ageDescription(skill, tier)].filter(Boolean).join(" — ")),
    ].filter(Boolean).join("\n"), 1400),
  });
  const other = topics.includes("profession") ? comparisonProfession(question, p, catalog) : undefined;
  const records = other ? [professionRecord(p), professionRecord(other)] : [professionRecord(p)];
  if (enableAn04Demo && !fresh && tier === "9-11" && topics.includes("education")) {
    for (const item of an04Demo.records.filter(({ professionId }) => professionId === p.profession_id)) {
      records.push({ topic: "education", source: { id: item.id, type: "internal", title: item.sourceTitle, url: sourceUrl(item.url) },
        record: item.text });
    }
  }
  if (!fresh && tier === "9-11" && topics.includes("education")) {
    for (const item of relevantFirst(p.programs.filter((program) => !/сколько.{0,14}учиться|долго|срок.{0,14}обучен/iu.test(question) ||
      typeof program.duration_years === "number" && program.duration_years > 0), question,
      (program) => [program.name, program.level, program.organization_name].join(" ")).slice(0, 4)) {
      const org = organization(item) ?? item.organization;
      const duration = typeof item.duration_years === "number" && item.duration_years > 0 ? `Срок по каталогу — ${item.duration_years} г.` : "";
      records.push({
        topic: "education",
        source: { id: item.program_id, type: "internal", title: `Каталог Вектора · ${item.name}`, url: sourceUrl(org?.website) },
        record: [item.name, org?.name ?? item.organization_name, item.level ? `Уровень — ${item.level}` : "", duration, item.fit_level === "смежная" ? "Смежный вариант" : "", "Условия поступления уточни у организации."].filter(Boolean).join(". ").replace(/\.\./g, "."),
      });
    }
  }
  if (!fresh && topics.includes("trial")) {
    const requestedFormat = /онлайн|дистанцион/iu.test(question) ? /онлайн|дистанцион|смешан/iu
      : /очн[а-яё]|офлайн/iu.test(question) ? /очн[а-яё]|офлайн|смешан/iu : null;
    const trials = p.trials.filter((item) => {
      if (requestedFormat && !requestedFormat.test(item.format ?? "")) return false;
      const org = organization(item) ?? item.organization;
      return isTrialEligibleForGrade(item, grade) && item.availability_status !== "прошло" &&
        (tier === "9-11" || !/вуз|колледж|университет/iu.test([org?.org_type, org?.name, item.organization_name, item.title].join(" ")));
    });
    for (const item of relevantFirst(trials, question, (trial) => [trial.title, trial.municipality, trial.format].join(" ")).slice(0, 4)) {
      const org = organization(item) ?? item.organization;
      records.push({
        topic: "trial",
        source: { id: item.trial_id, type: "internal", title: `Каталог Вектора · ${item.title}`, url: sourceUrl(item.source_url) ?? sourceUrl(org?.website) },
        record: [item.title, org?.name ?? item.organization_name, item.format, item.municipality, item.fit_level === "смежная" ? "Смежный вариант" : "", "Набор и доступность уточни у организатора."].filter(Boolean).join(". "),
      });
    }
  }
  return {
    comparison: other ? { id: other.profession_id, name: other.name } : undefined,
    profession: { id: p.profession_id, name: p.name, description: safePromptText(ageDescription(p, tier) || p.what_kid_does, 600), age_group: tier },
    evidence: records.map((entry, i) => ({ ...entry, ref: `C${i + 1}`, record: safePromptText(entry.record, 1400) })),
  };
}

export function positiveSetting(env: NodeJS.ProcessEnv, key: string, fallback: number, maximum: number) {
  const value = Number(env[key] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > maximum) throw new Error(`Invalid ${key}`);
  return value;
}
export function restrictJuniorAnswer(grade: number, question: string) {
 if (grade >= 9) return false;
 return /зарплат|заработ|оплат.{0,12}труд|сколько.{0,18}(?:плат|получа)|доход|оклад|вуз|колледж|университет|бакалавриат|техникум|проходн.{0,6}балл/iu.test(question);
}
export function safeAssistantAnswer(text: string) {
 // Links come exclusively from server-selected sources, never from generated text.
 const value = text.trim();
 if (!value || value.length > 1500 || /https?:|www\./i.test(value)) throw new Error("assistant_invalid_output");
 return value;
}
