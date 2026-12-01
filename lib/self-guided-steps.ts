import { API_BASE } from "./api";

export type SelfGuidedGrade = number | "5-8" | "6-8" | "9-11";

export function selfGuidedStepsPath(input: { professionId?: string; grade?: SelfGuidedGrade; stepId?: string } = {}): string {
  const base = input.stepId
    ? `/api/self-guided-steps/${encodeURIComponent(input.stepId)}`
    : "/api/self-guided-steps";
  const params = new URLSearchParams();
  if (input.professionId) params.set("professionId", input.professionId);
  if (input.grade != null) params.set("grade", String(input.grade));
  const query = params.toString();
  return `${API_BASE}${base}${query ? `?${query}` : ""}`;
}

export async function fetchSelfGuidedSteps(input: {
  professionId?: string;
  grade?: SelfGuidedGrade;
  stepId?: string;
  fetchImpl?: typeof fetch;
} = {}): Promise<unknown> {
  const response = await (input.fetchImpl ?? fetch)(selfGuidedStepsPath(input), { cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload && typeof payload === "object" && "error" in payload ? String(payload.error) : `Ошибка сервера ${response.status}`;
    // Статус нужен вызывающему, чтобы отличить «нет задания» (404) от сбоя (5xx).
    throw Object.assign(new Error(message), { status: response.status });
  }
  return payload;
}
