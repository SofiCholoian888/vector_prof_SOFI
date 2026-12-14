import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { BVB_INTERPRETATION_VERSION, bvbInterpretationResponseFormat, bvbObservationSchema, type BvbModelInterpretation } from "./bvb-interpretation-schema";
import type { BvbEvidence, PreparedBvbProfile } from "./bvb-profile-adapter";
import { sanitizeFreeText } from "./dossier";
import type { LLMClient } from "./llm/client";
import { OpenAICompatibleClient } from "./llm/openaiCompatible";

const promptVersion = "1.0.2";
export const BVB_PROMPT_VERSION = `bvb-interpretation@${promptVersion}`;
const promptHash = "f0b07c58fe6ab0a3d2fab989377a5dfc4d886b4a54a5a551c30357bb443b8203";
const deadlineMs = 20_000;

export type BvbInterpretationOptions = { client?: LLMClient; responseMode?: "json_schema" | "prompt"; onAudit?: (event: BvbInterpretationAudit) => void };
type BvbInterpretationAudit = { attempt: number; latencyMs?: number; outcome: "accepted" | Failure; evidenceIssues?: string[]; gatewayCode?: string };
type Failure = "prompt" | "gateway" | "invalid_json" | "invalid_schema" | "invalid_evidence" | "unsupported_claim";

const informationSecurity = /(?:кибербезопас|информационн\p{L}* безопасност|защит\p{L}* информац)/iu;
const teamStyle = /команд\p{L}* (?:стил|формат|работ)|работ\p{L}* в команд|в команде/iu;
const independentStyle = /самостоятел|самому|самой|индивидуальн\p{L}* (?:стил|формат|работ)/iu;
const mixedStyle = /смешанн\p{L}* (?:стил|формат|режим)|гибридн\p{L}* (?:стил|формат|режим)/iu;

function hasUnsupportedCombination(text: string, refs: string[], evidence: ReadonlyMap<string, BvbEvidence>) {
  const facts = refs.map((ref) => evidence.get(ref)).filter((fact) => fact !== undefined);
  if (informationSecurity.test(text) && !facts.some((fact) => informationSecurity.test(fact.source === "bvb_pdf"
    ? fact.label : [...fact.answer.selected.map(({ label }) => label), fact.answer.customText].join(" ")))) return true;

  const style = facts.find((fact) => fact.source === "clarification" && fact.answer.questionId === "agent_q2_work_style");
  const value = style?.source === "clarification" ? style.answer.selected[0]?.value : undefined;
  const team = teamStyle.test(text);
  const independent = independentStyle.test(text);
  const mixed = mixedStyle.test(text) || (team && independent);
  if (mixed) {
    const treatsTeamAsSecondChoice = /(?:командн\p{L}* и смешанн|смешанн\p{L}* и командн)/iu.test(text);
    return value !== "hybrid" || treatsTeamAsSecondChoice;
  }
  if (team && value) return value !== "team";
  if (independent && value) return value !== "solo";
  return false;
}

function validateModelOutput(text: string, bindings: ReadonlyMap<string, BvbEvidence>) {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { reason: "invalid_json" as const };
  }
  const parsed = bvbObservationSchema.safeParse(json);
  if (!parsed.success) return { reason: "invalid_schema" as const };
  const evidence = new Map([...bindings.values()].map((entry) => [entry.ref, entry]));
  const resolve = (refs: string[]) => refs.map((ref) => bindings.get(ref)?.ref ?? ref);
  const { profileSummary } = parsed.data;
  const signals = parsed.data.signals.map((signal) => ({ ...signal, evidenceRefs: resolve(signal.evidenceRefs) }));
  const contradictions = parsed.data.contradictions.map((claim) => ({ ...claim, evidenceRefs: resolve(claim.evidenceRefs) }));
  const summaryEvidenceRefs = resolve(parsed.data.summaryEvidenceRefs);
  const unsupported = /\d|\bRIASEC\b|риасек|тип\s+личности|гарантированн|точно\s+подходит|\bIQ\b|успеваемост|(?:уже|хорошо|отлично)\s+уме|владеет\s+навык|(?:высок|низк)\p{L}*\s+(?:способност|уровень\s+навык)/iu;
  const texts = [profileSummary, ...signals.map(({ description }) => description), ...contradictions.map(({ description }) => description)];
  if (texts.some((value) => !value.trim() || unsupported.test(value) || !sanitizeFreeText(value))) {
    return { reason: "unsupported_claim" as const };
  }

  const issues: string[] = [];
  const checkRefs = (refs: string[], path: string) => {
    if (new Set(refs).size !== refs.length) issues.push(`${path}: duplicate_ref`);
    if (refs.some((ref) => !evidence.has(ref))) issues.push(`${path}: unknown_ref`);
  };
  checkRefs(summaryEvidenceRefs, "summaryEvidenceRefs");
  signals.forEach(({ evidenceRefs }, index) => checkRefs(evidenceRefs, `signals[${index}]`));
  contradictions.forEach(({ evidenceRefs }, index) => {
    const field = `contradictions[${index}]`;
    checkRefs(evidenceRefs, field);
    if (new Set(evidenceRefs.map((ref) => evidence.get(ref)?.source).filter(Boolean)).size < 2) {
      issues.push(`${field}: requires_distinct_sources`);
    }
  });
  if (issues.length) return { reason: "invalid_evidence" as const, evidenceIssues: issues };
  const claims = [...signals, ...contradictions];
  if (hasUnsupportedCombination(profileSummary, summaryEvidenceRefs, evidence) ||
      claims.some(({ description, evidenceRefs }) => hasUnsupportedCombination(description, evidenceRefs, evidence))) {
    return { reason: "unsupported_claim" as const };
  }
  return { interpretation: { ...parsed.data, signals: signals.map((signal) => ({ ...signal,
    kind: evidence.get(signal.evidenceRefs[0])!.allowedKinds[0] })), contradictions, summaryEvidenceRefs }, referenceCount: summaryEvidenceRefs.length +
    claims.reduce((sum, claim) => sum + claim.evidenceRefs.length, 0) };
}

export async function loadBvbInterpretationPrompt() {
  const content = await fs.readFile(path.resolve("prompts", "bvb-interpretation", `${promptVersion}.md`), "utf8");
  if (createHash("sha256").update(content.replace(/\r\n?/g, "\n")).digest("hex") !== promptHash) {
    throw new Error("BvB interpretation prompt hash mismatch");
  }
  return content;
}

function fallbackInterpretation(profile: PreparedBvbProfile): BvbModelInterpretation {
  const signals = profile.evidence.flatMap((entry) => {
    if (entry.source === "bvb_pdf") return entry.highlighted ? [{
      kind: entry.allowedKinds[0], description: entry.label, evidenceRefs: [entry.ref],
    }] : [];
    const selected = entry.answer.selected.filter(({ value }) => value !== "other" && value !== "none").map(({ label }) => label);
    if (entry.answer.customText) selected.push(entry.answer.customText);
    return [{ kind: entry.allowedKinds[0], description: selected.join("; "), evidenceRefs: [entry.ref] }];
  }).slice(0, 16);
  return {
    schemaVersion: BVB_INTERPRETATION_VERSION,
    profileSummary: "Предварительный профиль собран из результатов диагностики и твоих уточнений.",
    summaryEvidenceRefs: signals.slice(0, 4).flatMap(({ evidenceRefs }) => evidenceRefs),
    signals,
    contradictions: [],
  };
}

export async function interpretBvbProfile(profile: PreparedBvbProfile, options: BvbInterpretationOptions = {}) {
  const started = Date.now();
  let attempts = 0;
  const limitations = [
    "Результаты описывают интересы. Уровни навыков, способности, успеваемость и профиль RIASEC школьника не измерены.",
    ...(profile.readiness === "limited" ? ["Данные пока подходят только для предварительной интерпретации."] : []),
  ];
  const metadata = { promptVersion: BVB_PROMPT_VERSION, missingFields: profile.missingFields, limitations };
  const rejected: Failure[] = [];
  let evidenceIssues: string[] = [];
  const fallback = (reason: Failure) => ({
    ...metadata, status: "fallback" as const, reason, interpretation: fallbackInterpretation(profile),
    attempts, rejected, latencyMs: Date.now() - started,
  });

  let prompt: string;
  try {
    prompt = await loadBvbInterpretationPrompt();
  } catch {
    return fallback("prompt");
  }

  const cited = profile.evidence.filter((entry) => entry.source === "clarification" || entry.highlighted);
  const bindings = new Map(cited.map((entry, index) => [`E${index + 1}`, entry]));
  const payload = JSON.stringify({
    evidence: [...bindings].map(([ref, entry]) => ({
      ref, kind: entry.allowedKinds[0], source: entry.source,
      ...(entry.source === "bvb_pdf"
        ? { group: entry.group, label: entry.label }
        : { questionId: entry.answer.questionId, selected: entry.answer.selected, customText: entry.answer.customText }),
    })),
  });
  let structured = options.responseMode !== "prompt";
  const deadlineAt = started + deadlineMs;
  let client: LLMClient;
  try {
    client = options.client ?? new OpenAICompatibleClient();
  } catch {
    return fallback("gateway");
  }

  const corrections: Record<Failure, string> = {
    prompt: "", gateway: "",
    invalid_json: "Верни ровно один JSON без Markdown.",
    invalid_schema: "Проверь обязательные поля и допустимые типы. Верни только поля схемы.",
    invalid_evidence: "Выбирай для каждого наблюдения один ref из evidence. Сервер добавит тип исходного поля. Разбей смешанные сигналы на отдельные. Конфликт указывай только при явном расхождении между источниками.",
    unsupported_claim: "Опиши предпочтения и самоотчёт. Убери неподтверждённые объединения тем и характеристики. Сверь стиль работы с выбранным значением вопроса о стиле.",
  };
  while (attempts < 2 && deadlineAt - Date.now() > 1000) {
    attempts++;
    try {
      const schemaInstruction = structured ? "" : `\nJSON Schema: ${JSON.stringify(bvbInterpretationResponseFormat.json_schema.schema)}`;
      const correction = rejected.length ? `\nИсправь предыдущую попытку. ${corrections[rejected.at(-1)!]} ${evidenceIssues.join("; ")}` : "";
      const response = await client.chat([
        { role: "system", content: prompt + schemaInstruction + correction },
        { role: "user", content: payload },
      ], {
        timeoutMs: 9000, deadlineAt, maxAttempts: 1, temperature: 0,
        maxTokens: 1400, ...(structured ? { responseFormat: bvbInterpretationResponseFormat } : {}),
      });
      const verified = validateModelOutput(response.text, bindings);
      const accepted = "interpretation" in verified && verified.interpretation;
      evidenceIssues = verified.evidenceIssues ?? [];
      options.onAudit?.({ attempt: attempts, latencyMs: response.latencyMs, outcome: accepted ? "accepted" : verified.reason ?? "invalid_schema",
        ...(evidenceIssues.length ? { evidenceIssues } : {}) });
      if (accepted) return {
        ...metadata, ...verified, status: "interpreted" as const, responseMode: structured ? "json_schema" as const : "prompt" as const,
        attempts, rejected, latencyMs: Date.now() - started,
      };
      rejected.push(verified.reason ?? "invalid_schema");
      if (attempts >= 2 || deadlineAt - Date.now() <= 1000) return fallback(rejected.at(-1)!);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      options.onAudit?.({ attempt: attempts, outcome: "gateway", gatewayCode: /^(?:FATAL_LLM_ERROR|LLM_FAILED_ALL_ATTEMPTS): [A-Z0-9 ]+$/u.test(message) ? message : "other" });
      if (structured && /FATAL_LLM_ERROR: (?:400|422)$/.test(message)) structured = false;
      else if (!/HTTP (?:429|50[0234])|ECONNABORTED|ETIMEDOUT|ECONNRESET|EAI_AGAIN/.test(message)) break;
    }
  }
  return fallback(rejected.at(-1) ?? "gateway");
}
