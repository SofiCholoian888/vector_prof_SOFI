// Optional restricted demonstration scope; authorization is based on the verified
// account returned by requireAccount, never on a caller-supplied header or ID.
// Reasons are fixed operational codes, never account IDs or configuration values.
export type AssistantAccessBlock = "scope_not_configured" | "guard_not_approved" | "demo_policy_not_configured" | "demo_allowlist_not_configured" | "demo_account_required" | "demo_account_not_allowed";
export function assistantAccessBlock(accountId: string | null, env: NodeJS.ProcessEnv = process.env): AssistantAccessBlock | null {
  const scope = env.ASSISTANT_ACCESS_SCOPE;
  if (scope === "demo") {
    if (env.ASSISTANT_OOD_MODE !== "rules" || env.ASSISTANT_EXTERNAL_SEARCH !== "false") return "demo_policy_not_configured";
    if (env.ASSISTANT_GUARD_APPROVED !== "true") return "guard_not_approved";
    const ids = (env.ASSISTANT_DEMO_ACCOUNT_IDS ?? "").split(",").map(x=>x.trim().toLowerCase()).filter(Boolean);
    if (!ids.length || !ids.every(x=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x))) return "demo_allowlist_not_configured";
    if (!accountId) return "demo_account_required";
    return ids.includes(accountId.toLowerCase()) ? null : "demo_account_not_allowed";
  }
  if (scope === "public") return env.ASSISTANT_GUARD_APPROVED === "true" ? null : "guard_not_approved";
  return scope === undefined && env.NODE_ENV !== "production" ? null : "scope_not_configured";
}
export function assistantAccessAllowed(accountId: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  return assistantAccessBlock(accountId, env) === null;
}
