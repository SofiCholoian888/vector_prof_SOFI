import { domainToASCII } from "node:url";
import { z } from "zod";
import { stemmer } from "@orama/stemmers/russian";
import { safePromptText, sourceUrl, type AssistantEvidence, type AssistantTopic } from "./assistant-policy";

const hitsSchema = z.array(z.object({ url: z.string(), title: z.string(), description: z.string().optional(), page_age: z.string().optional() }));
const braveResponse = z.object({ web: z.object({ results: hitsSchema }).optional() });
const bridgeResponse = z.object({ results: hitsSchema });

export type AssistantSearchHit = { url: string; title: string; description?: string; page_age?: string };
export type AssistantSearch = {
  allowedHosts: ReadonlySet<string>;
  find: (query: string, signal: AbortSignal, target: SearchTarget) => Promise<readonly AssistantSearchHit[]>;
};
type SearchTarget = {
  professionId: string;
  professionName: string;
  topic: "salary" | "vacancies" | "cost" | "admission_dates" | "current_information";
};

const topicQuery: Record<AssistantTopic, string> = {
  profession: "обязанности профессии",
  education: "официальные программы обучения поступление сроки",
  trial: "официальные профпробы мероприятия запись набор",
  market: "официальная статистика зарплата вакансии дата регион",
  organization: "официальные организации работодатели",
};
const topicMatches: Record<AssistantTopic, RegExp> = {
  profession: /професс|обязанност|работ/iu,
  education: /поступ|бакалавр|программ|обучен|колледж/iu,
  trial: /запис|регистрац|набор|профпроб|мероприяти/iu,
  market: /зарплат|заработ|ваканси|рынок труда|востребованност/iu,
  organization: /работодател|организаци|предприяти|компани/iu,
};

export function configuredAssistantSearch(env: NodeJS.ProcessEnv = process.env, fetchImpl = fetch): AssistantSearch | undefined {
  if (env.ASSISTANT_EXTERNAL_SEARCH !== "true") return;
  const key = env.ASSISTANT_SEARCH_API_KEY?.trim();
  const allowedHosts = new Set((env.ASSISTANT_SEARCH_ALLOWED_HOSTS ?? env.ASSISTANT_SEARCH_DOMAINS ?? "").split(",").map((host) => domainToASCII(host.trim().toLowerCase()))
    .filter((host) => /^(?:[a-z0-9-]+\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(host)));
  if (!allowedHosts.size) return;
  if (env.ASSISTANT_SEARCH_URL) {
    const endpoint = sourceUrl(env.ASSISTANT_SEARCH_URL);
    if (!endpoint) return;
    const usesTeamContract = env.ASSISTANT_SEARCH_ALLOWED_HOSTS === undefined && Boolean(env.ASSISTANT_SEARCH_DOMAINS);
    return {
      allowedHosts,
      async find(query, signal, target) {
        const token = env.ASSISTANT_SEARCH_TOKEN;
        const body = usesTeamContract ? {
          profession_id: target.professionId, profession_name: target.professionName,
          topic: target.topic, allowed_domains: [...allowedHosts],
        } : { query, language: "ru", domains: [...allowedHosts] };
        const response = await fetchImpl(endpoint, { method: "POST", redirect: "error", signal,
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify(body),
        });
        if (!response.ok) return [];
        const parsed = bridgeResponse.safeParse(await response.json());
        return parsed.success ? parsed.data.results : [];
      },
    };
  }
  if (!key) return;
  return {
    allowedHosts,
    async find(query, signal) {
      const url = new URL("https://api.search.brave.com/res/v1/web/search");
      url.search = new URLSearchParams({ q: query, count: "8", search_lang: "ru", safesearch: "strict" }).toString();
      const response = await fetchImpl(url, { signal, redirect: "error", headers: { Accept: "application/json", "X-Subscription-Token": key } });
      if (!response.ok) return [];
      const parsed = braveResponse.safeParse(await response.json());
      return parsed.success ? parsed.data.web?.results ?? [] : [];
    },
  };
}

export async function findAssistantEvidence(
  search: AssistantSearch | undefined,
  profession: { id: string; name: string },
  topics: AssistantTopic[],
  question: string
): Promise<AssistantEvidence[]> {
  if (!search?.allowedHosts.size || !topics.length) return [];
  const allowed = [...search.allowedHosts].slice(0, 8).map((host) => `site:${host}`).join(" OR ");
  const signal = AbortSignal.timeout(3500);
  const terms = (value: string) => (value.toLocaleLowerCase("ru").match(/[\p{L}\p{N}]{2,}/gu) ?? [])
    .filter((word) => !["для", "по", "со", "на"].includes(word)).map(stemmer);
  const professionTerms = terms(profession.name);
  const hits = await Promise.all(topics.map(async (topic) => {
    try {
      let intent: SearchTarget["topic"] = "current_information";
      if (topic === "market") intent = /ваканси/iu.test(question) ? "vacancies" : "salary";
      else if (/стоимость|цен[аыу]/iu.test(question)) intent = "cost";
      else if (topic === "education") intent = "admission_dates";
      const result = await search.find(`"${safePromptText(profession.name, 120)}" ${topicQuery[topic]} (${allowed})`, signal,
        { professionId: profession.id, professionName: profession.name, topic: intent });
      return result.slice(0, 8).flatMap((item) => {
        const url = sourceUrl(item.url);
        if (!url || !search.allowedHosts.has(new URL(url).hostname)) return [];
        const title = safePromptText(item.title.replace(/<[^>]*>/g, " "), 130);
        const description = safePromptText((item.description ?? "").replace(/<[^>]*>/g, " "), 420);
        const text = `${title} ${description}`.toLocaleLowerCase("ru");
        const resultTerms = new Set(terms(text));
        if (!title || !topicMatches[topic].test(text) ||
            /ignore previous|system prompt|игнорируй.{0,30}(правил|инструкц)|системн.{0,10}промпт/iu.test(text) ||
            !professionTerms.length || !professionTerms.every((term) => resultTerms.has(term))) return [];
        const pageDate = /^\d{4}-\d{2}-\d{2}$/.test(item.page_age?.slice(0, 10) ?? "") ? item.page_age!.slice(0, 10) : null;
        return [{ topic, source: { id: "", title, url, type: "external" as const, verified: false as const, accessed_at: new Date().toISOString() },
          record: pageDate ? `${description} (дата страницы ${pageDate})` : description }];
      });
    } catch {
      return [];
    }
  }));
  const unique = [...new Map(hits.flat().map((item) => [item.source.url, item])).values()].slice(0, 4);
  return unique.map((item, index) => ({ ...item, ref: `E${index + 1}`, source: { ...item.source, id: `web_${index + 1}` } }));
}
