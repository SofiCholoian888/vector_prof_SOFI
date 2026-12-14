import {
  ENVIRONMENT_LABELS,
  INTEREST_LABELS,
  PROFILE_CARD_PREFIXES,
  type EnvironmentKey,
  type EnvironmentRecommendationStatus,
  type InterestKey,
  type ProfileRecommendationStatus,
  type UgsnRecommendation,
} from "./contract.ts";
import type { PdfTextItem } from "./pdf-document.ts";

export type TextExtraction = {
  assessmentType: "Мои интересы" | "Мой профиль" | "unknown";
  recognized: boolean;
  schoolGrade: number | null;
  environments: Partial<Record<EnvironmentKey, number>>;
  interests: Partial<Record<InterestKey, number>>;
  recommendedEnvironments: EnvironmentKey[];
  environmentStatus: EnvironmentRecommendationStatus;
  profileStatus: ProfileRecommendationStatus;
  ugsn: UgsnRecommendation[];
  additionalEducation: string[];
};

const SCORE = /^(?:10(?:\.0)?|[1-9](?:\.[0-9])?)$/;
const CODE = /^(\d{2})\.00(?:\.00)?$/;

function normalizeCode(value: string): string {
  return value.replace(/[⁰0]/g, "0").replace(/\s/g, "").replace(/[·∙]/g, ".");
}
const SIMILARITY = /^0[,.]\d{2}$|^1[,.]00$/;

export function extractTextFields(items: PdfTextItem[]): TextExtraction {
  const lines = groupLines(items);
  const plain = lines.map((line) => line.text).join(" ").replace(/\s+/g, " ");
  const assessmentType = /Мои\s+интересы/.test(plain)
    ? "Мои интересы"
    : /Мой\s+профиль/.test(plain)
      ? "Мой профиль"
      : "unknown";
  const recognized = assessmentType !== "unknown" && lines.some((line) => line.text === "Среды" || line.text.startsWith("Твои интересы"));
  const environments = pairScores(lines, "Среды", "Рекомендованные среды", ENVIRONMENT_LABELS);
  const interests = pairScores(lines, "Твои интересы", "Твои интересы: описание", INTEREST_LABELS);
  const environmentSection = sectionText(lines, "Рекомендованные среды", "Рекомендованные профили");
  const profileSection = sectionText(lines, "Рекомендованные профили", "Рекомендованные группы");
  const noEnvironment = /не удалось подобрать ярко выраженные среды/i.test(environmentSection);
  const recommendedEnvironments = noEnvironment ? [] : unique(cardKeys(environmentSection, ENVIRONMENT_LABELS));
  const undifferentiated = /универсальный класс|не удалось выявить ярко/i.test(profileSection);
  const profileCards = PROFILE_CARD_PREFIXES.filter(([prefix]) => profileSection.includes(prefix));
  return {
    assessmentType,
    recognized,
    schoolGrade: readExplicitSchoolGrade(lines.map(line => line.text)),
    environments,
    interests,
    recommendedEnvironments,
    environmentStatus: noEnvironment ? "no_distinct_environment" : recommendedEnvironments.length ? "recommended" : "unknown",
    profileStatus: undifferentiated ? "undifferentiated" : profileCards.length ? "recommended" : "unknown",
    ugsn: extractUgsn(lines),
    additionalEducation: extractAdditionalEducation(lines),
  };
}

/** Read a labelled field. Recommendations (e.g. «универсальный класс») and file names are irrelevant. */
export function readExplicitSchoolGrade(lines: string[]): number | null {
  const grades = new Set<number>();
  for (const line of lines) {
    const match = line.normalize("NFKC").trim().match(
      /^класс(?:\s+(?:обучения|ученика))?\s*[:：]\s*(1[01]|[1-9])(?:\s*(?:[-‑]?(?:й|ый)|«[а-яё]»|[а-яё]))?\s*$/iu,
    );
    if (match) grades.add(Number(match[1]));
  }
  return grades.size === 1 ? [...grades][0] : null;
}

type Line = { text: string; x: number; y: number; page: number };

function groupLines(items: PdfTextItem[]): Line[] {
  const rows: PdfTextItem[][] = [];
  const sorted = [...items].sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
  for (const item of sorted) {
    const row = rows.find((group) => group[0]?.page === item.page && Math.abs((group[0]?.y ?? 0) - item.y) <= 2);
    if (row) row.push(item);
    else rows.push([item]);
  }
  const lines: Line[] = [];
  for (const row of rows) {
    const ordered = [...row].sort((a, b) => a.x - b.x);
    let chunk: PdfTextItem[] = [];
    for (const item of ordered) {
      const previous = chunk[chunk.length - 1];
      const gap = previous ? item.x - (previous.x + previous.width) : 0;
      if (previous && gap > 16) {
        lines.push(toLine(chunk));
        chunk = [item];
      } else chunk.push(item);
    }
    if (chunk.length) lines.push(toLine(chunk));
  }
  return lines;
}

function toLine(items: PdfTextItem[]): Line {
  return {
    text: items.map((item) => item.text).join(" ").replace(/\s+/g, " ").trim(),
    x: items[0]?.x ?? 0,
    y: average(items.map((item) => item.y)),
    page: items[0]?.page ?? 1,
  };
}

function pairScores<K extends string>(
  lines: Line[],
  startHeading: string,
  endHeading: string,
  labels: Array<[string, K]>,
): Partial<Record<K, number>> {
  const scores: Partial<Record<K, number>> = {};
  const start = lines.findIndex((line) => line.text === startHeading);
  const end = lines.findIndex((line, index) => index > start && line.text.startsWith(endHeading));
  const window = lines.slice(start + 1, end === -1 ? undefined : end);
  for (const [label, key] of labels) {
    const anchors = window.filter((line) => line.text === label);
    for (const anchor of anchors) {
      const number = window.find((line) => {
        if (!SCORE.test(line.text)) return false;
        if (line.page !== anchor.page) return false;
        const rise = line.y - anchor.y;
        return rise >= 12 && rise <= 40 && line.x >= anchor.x - 20 && line.x <= anchor.x + 130;
      });
      if (!number || scores[key] != null) continue;
      const value = Number(number.text);
      if (value >= 1 && value <= 10) scores[key] = value;
    }
  }
  return scores;
}

function sectionText(lines: Line[], startHeading: string, endHeading: string): string {
  const start = lines.findIndex((line) => line.text.startsWith(startHeading));
  if (start < 0) return "";
  const end = lines.findIndex((line, index) => index > start && line.text.startsWith(endHeading));
  return lines.slice(start, end === -1 ? undefined : end).map((line) => line.text).join("\n");
}

function cardKeys<K extends string>(text: string, labels: Array<[string, K]>): K[] {
  const keys: K[] = [];
  for (const line of text.split("\n")) {
    const match = labels.find(([label]) => line.trim() === label);
    if (match) keys.push(match[1]);
  }
  return keys;
}

function extractUgsn(lines: Line[]): UgsnRecommendation[] {
  const codes = lines.filter((line) => CODE.test(normalizeCode(line.text)));
  return codes.map((codeLine, index) => {
    const next = codes[index + 1];
    const floor = next && next.page === codeLine.page ? next.y + 2 : codeLine.y - 48;
    const band = lines.filter((line) => line.page === codeLine.page && line.y <= codeLine.y + 2 && line.y >= floor);
    const lastOnPage = !next || next.page !== codeLine.page;
    const firstOnNextPage = codes.find((code) => code.page === codeLine.page + 1);
    const carried = lastOnPage
      ? lines.filter((line) => {
          if (line.page !== codeLine.page + 1 || line.x < 110 || line.x >= 300) return false;
          if (firstOnNextPage && line.y <= firstOnNextPage.y + 8) return false;
          return true;
        })
      : [];
    const similarityLine = band.find((line) => Math.abs(line.y - codeLine.y) <= 3 && SIMILARITY.test(line.text));
    const nameLines = [...band, ...carried].filter((line) => line.x >= 110 && line.x < 300 && !CODE.test(normalizeCode(line.text)) && !SIMILARITY.test(line.text) && !SCORE.test(line.text) && !isAxisLabel(line.text));
    const exampleLines = band.filter((line) => line.x >= 280 && line.x < 450);
    const match = CODE.exec(codeLine.text);
    const code = `${match?.[1] ?? "00"}.00.00`;
    return {
      code,
      name: cleanName(joinWrapped(nameLines.map((line) => line.text))),
      similarity: similarityLine ? Number(similarityLine.text.replace(",", ".")) : null,
      occupation_examples: splitExamples(exampleLines.map((line) => line.text).join(" ")),
    };
  });
}

function isAxisLabel(value: string): boolean {
  return /^(?:(?:10(?:\.0)?|[1-9](?:\.[0-9])?)(?:\s+|$))+$/.test(value);
}

function joinWrapped(parts: string[]): string {
  let text = "";
  for (const part of parts) {
    text = text.endsWith("-") ? `${text}${part}` : `${text} ${part}`;
  }
  return text;
}

function cleanName(value: string): string | null {
  const name = value.replace(/\s+/g, " ").replace(/\s+,/g, ",").replace(/,\s*/g, ", ").trim();
  return name || null;
}

function splitExamples(value: string): string[] {
  return value
    .split(/[;,]/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 2);
}

function extractAdditionalEducation(lines: Line[]): string[] {
  const start = lines.findIndex((line) => line.text.startsWith("Рекомендованное дополнительное образование"));
  if (start < 0) return [];
  const page = lines[start]?.page;
  const section = lines.filter((line, index) => {
    if (index <= start || line.page == null) return false;
    if (line.page === page) return true;
    return line.page === (page ?? 0) + 1 && line.y > 740 && line.x >= 90 && line.x <= 220;
  });
  const titles: string[] = [];
  let buffer = "";
  let inDescription = false;
  const flush = () => {
    const title = buffer.replace(/\s+/g, " ").trim();
    if (title.length > 2) titles.push(title);
    buffer = "";
  };
  for (const line of section) {
    const paren = line.text.indexOf("(");
    const startsItem = /^[A-ZА-ЯЁ«"0-9]/.test(line.text);
    if (paren >= 0 && startsItem) {
      flush();
      const title = line.text.slice(0, paren).trim();
      if (title.length > 2) titles.push(title);
      inDescription = !line.text.includes(")");
      continue;
    }
    if (inDescription) {
      if (line.text.includes(")")) {
        inDescription = false;
        continue;
      }
      if (!/^[A-ZА-ЯЁ«"]/.test(line.text)) continue;
      inDescription = false;
    }
    if (startsItem && buffer) flush();
    buffer = `${buffer} ${line.text}`.trim();
  }
  flush();
  return titles;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function average(values: number[]): number {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
