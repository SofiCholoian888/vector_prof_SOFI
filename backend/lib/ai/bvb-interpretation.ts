import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { BVB_INTERPRETATION_VERSION, bvbInterpretationResponseFormat, bvbInterpretationSchema, type BvbModelInterpretation } from "./bvb-interpretation-schema";
import type { BvbEvidence, PreparedBvbProfile } from "./bvb-profile-adapter";
import { sanitizeFreeText } from "./dossier";
import type { LLMClient } from "./llm/client";
import { OpenAICompatibleClient } from "./llm/openaiCompatible";

export const BVB_PROMPT_VERSION = "bvb-interpretation@1.0.0";
const promptHash = "66d2aeaa34d2575113ac5cda9ae3299f25cfa539ecbc7f877513cb14a7a04f38";
const deadlineMs = 20_000;

export type BvbInterpretationOptions = { client?: LLMClient; responseMode?: "json_schema" | "prompt" };
type Failure = "prompt" | "gateway" | "invalid_json" | "invalid_schema" | "invalid_evidence" | "unsupported_claim";

function validateModelOutput(text: string, bindings: ReadonlyMap<string, BvbEvidence>) {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { reason: "invalid_json" as const };
  }
  const parsed = bvbInterpretationSchema.safeParse(json);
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

  const allRefsValid = (refs: string[]) => new Set(refs).size === refs.length && refs.every((ref) => evidence.has(ref));
  const claims = [...signals, ...contradictions];
  if (!allRefsValid(summaryEvidenceRefs) ||
      signals.some(({ kind, evidenceRefs }) => !allRefsValid(evidenceRefs) ||
        evidenceRefs.some((ref) => !evidence.get(ref)?.allowedKinds.includes(kind))) ||
      contradictions.some(({ evidenceRefs }) => !allRefsValid(evidenceRefs) ||
        new Set(evidenceRefs.map((ref) => evidence.get(ref)?.source)).size < 2)) {
    return { reason: "invalid_evidence" as const };
  }
  return { interpretation: { ...parsed.data, signals, contradictions, summaryEvidenceRefs }, referenceCount: summaryEvidenceRefs.length +
    claims.reduce((sum, claim) => sum + claim.evidenceRefs.length, 0) };
}

export async function loadBvbInterpretationPrompt() {
  const content = await fs.readFile(path.resolve("prompts", "bvb-interpretation", `${BVB_INTERPRETATION_VERSION}.md`), "utf8");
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
    invalid_evidence: "Выбирай для каждого сигнала один ref из evidence и копируй его kind без изменений. Разбей смешанные сигналы на отдельные. Конфликт указывай только при явном расхождении между источниками.",
    unsupported_claim: "Опиши предпочтения и самоотчёт. Убери цифры и утверждения об измеренных навыках, способностях или успеваемости.",
  };
  while (attempts < 2 && deadlineAt - Date.now() > 1000) {
    attempts++;
    try {
      const schemaInstruction = structured ? "" : `\nJSON Schema: ${JSON.stringify(bvbInterpretationResponseFormat.json_schema.schema)}`;
      const correction = rejected.length ? `\nИсправь предыдущую попытку. ${corrections[rejected.at(-1)!]}` : "";
      const response = await client.chat([
        { role: "system", content: prompt + schemaInstruction + correction },
        { role: "user", content: payload },
      ], {
        timeoutMs: 9000, deadlineAt, maxAttempts: 1, temperature: 0,
        maxTokens: 1400, ...(structured ? { responseFormat: bvbInterpretationResponseFormat } : {}),
      });
      const verified = validateModelOutput(response.text, bindings);
      if ("interpretation" in verified && verified.interpretation) return {
        ...metadata, ...verified, status: "interpreted" as const, responseMode: structured ? "json_schema" as const : "prompt" as const,
        attempts, rejected, latencyMs: Date.now() - started,
      };
      rejected.push(verified.reason ?? "invalid_schema");
      if (attempts >= 2 || deadlineAt - Date.now() <= 1000) return fallback(rejected.at(-1)!);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (structured && /FATAL_LLM_ERROR: (?:400|422)$/.test(message)) structured = false;
      else if (!/HTTP (?:429|50[0234])|ECONNABORTED|ETIMEDOUT|ECONNRESET|EAI_AGAIN/.test(message)) break;
    }
  }
  return fallback(rejected.at(-1) ?? "gateway");
}
