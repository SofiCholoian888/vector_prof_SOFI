export type DiagnosticDraft = {
  grade: number;
  track: string;
  questionId: string;
  answers: Record<string, string[]>;
  clarification?: { questionId: string; answers: Record<string, string[]> };
};

const KEY = "vector-diagnostic-draft";
const EXPIRES_AFTER = 2 * 60 * 60 * 1000;

function savedAnswers(value: unknown): value is Record<string, string[]> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every(
    answers => Array.isArray(answers) && answers.every(answer => typeof answer === "string"),
  ));
}

export function readDiagnosticDraft(storage: Storage): DiagnosticDraft | null {
  try {
    const saved = JSON.parse(storage.getItem(KEY) || "null");
    if (!saved || !Number.isInteger(saved.savedAt) || Date.now() - saved.savedAt > EXPIRES_AFTER) {
      storage.removeItem(KEY);
      return null;
    }
    const draft = saved.draft;
    if (!draft || !Number.isInteger(draft.grade) || draft.grade < 1 || draft.grade > 11 || typeof draft.track !== "string" ||
      typeof draft.questionId !== "string" || !savedAnswers(draft.answers)) return null;
    if (draft.clarification && (typeof draft.clarification.questionId !== "string" || !savedAnswers(draft.clarification.answers))) return null;
    return draft;
  } catch { return null; }
}

export function writeDiagnosticDraft(storage: Storage, draft: DiagnosticDraft | null): void {
  try {
    if (draft) storage.setItem(KEY, JSON.stringify({ savedAt: Date.now(), draft }));
    else storage.removeItem(KEY);
  } catch { /* Диагностика работает и при недоступном хранилище браузера. */ }
}

export type ImportDraft = {
  sessionId: string;
  importId: string;
  clarification?: NonNullable<DiagnosticDraft["clarification"]>;
};

const IMPORT_KEY = "vector-import-draft";

export function readImportDraft(storage: Storage, sessionId: string): ImportDraft | null {
  try {
    const saved = JSON.parse(storage.getItem(IMPORT_KEY) || "null");
    const draft = saved?.draft;
    if (!saved || !Number.isInteger(saved.savedAt) || Date.now() - saved.savedAt > EXPIRES_AFTER ||
      !draft || draft.sessionId !== sessionId || typeof draft.importId !== "string") return null;
    if (draft.clarification && (typeof draft.clarification.questionId !== "string" || !savedAnswers(draft.clarification.answers))) return null;
    return draft;
  } catch { return null; }
}

export function writeImportDraft(storage: Storage, draft: ImportDraft | null): void {
  try {
    if (draft) storage.setItem(IMPORT_KEY, JSON.stringify({ savedAt: Date.now(), draft }));
    else storage.removeItem(IMPORT_KEY);
  } catch { /* The parser and ownership checks still run without sessionStorage. */ }
}
