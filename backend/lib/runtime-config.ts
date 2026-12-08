import { productionDeliveryReady } from "./auth/email-delivery.ts";
import { registrationOpen } from "./auth/account-api.ts";
import { logEvent } from "./observe.ts";
import { sessionProofConfigured, sessionProofEnforced } from "./session-proof.ts";

function present(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  return typeof value === "string" && value.trim().length > 0;
}

export function missingProductionConfig(env: NodeJS.ProcessEnv = process.env): string[] {
  const missing: string[] = [];
  if (sessionProofEnforced(env) && !sessionProofConfigured(env)) {
    missing.push("SESSION_PROOF_SECRET");
  }
  if (env.NODE_ENV === "production" && registrationOpen(env) && !productionDeliveryReady(env)) {
    const transport = (env.AUTH_EMAIL_TRANSPORT ?? "").trim().toLowerCase();
    if (transport === "http") {
      if (!present(env, "AUTH_DELIVERY_URL")) missing.push("AUTH_DELIVERY_URL");
    } else {
      if (!present(env, "SMTP_HOST")) missing.push("SMTP_HOST");
      if (!present(env, "SMTP_FROM")) missing.push("SMTP_FROM");
      if (!present(env, "SMTP_USER")) missing.push("SMTP_USER");
      if (!present(env, "SMTP_PASSWORD")) missing.push("SMTP_PASSWORD");
    }
  }
  if (env.NODE_ENV === "production" && registrationOpen(env) && !present(env, "AUTH_CHALLENGE_SECRET") && !sessionProofConfigured(env)) {
    missing.push("AUTH_CHALLENGE_SECRET");
  }
  return missing;
}

export function logRuntimeConfig(env: NodeJS.ProcessEnv = process.env): string[] {
  const missing = missingProductionConfig(env);
  logEvent("runtime_config", {
    sessionProofEnforced: sessionProofEnforced(env),
    sessionProofConfigured: sessionProofConfigured(env),
    registrationOpen: registrationOpen(env),
    emailDeliveryReady: productionDeliveryReady(env),
    missingNames: missing,
  });
  return missing;
}
