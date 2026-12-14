import { readChatGateway, readEmbeddingsGateway } from "../lib/ai/gateway-env.ts";
import { emailTransportPlan } from "../lib/auth/email-delivery.ts";
import { embeddedGenerationWorkerEnabled } from "../lib/generation-capacity.ts";
import { sessionIngressConfig } from "../lib/request-limits.ts";
import { sessionProofConfigured } from "../lib/session-proof.ts";

const role = process.argv[2];
if (role !== "backend" && role !== "worker") {
  console.error("Choose backend or worker for preflight.");
  process.exit(1);
}

const issues: string[] = [];
const env = process.env;
function hasOrigin(value: string | undefined, protocol: string | string[]) {
  try {
    const url = new URL(value ?? "");
    return (Array.isArray(protocol) ? protocol : [protocol]).includes(url.protocol) && Boolean(url.hostname);
  } catch {
    return false;
  }
}

if (!hasOrigin(env.DATABASE_URL, ["postgres:", "postgresql:"])) issues.push("DATABASE_URL");
if (env.PGSSL_REJECT_UNAUTHORIZED === "false") issues.push("PGSSL_REJECT_UNAUTHORIZED");
if (env.USE_MOCK_EMBEDDINGS === "true") issues.push("USE_MOCK_EMBEDDINGS");
if (env.RATE_LIMIT_DISABLED === "true") issues.push("RATE_LIMIT_DISABLED");
if (role === "backend") {
  try { sessionIngressConfig(env); }
  catch { issues.push("VECTOR_INGRESS_TOKEN/VECTOR_PILOT_NAT_IPS/VECTOR_PILOT_TRACK_LIMIT"); }
  if (!sessionProofConfigured(env) || env.SESSION_PROOF_SECRET?.startsWith("replace-with-")) {
    issues.push("SESSION_PROOF_SECRET");
  }
  if (embeddedGenerationWorkerEnabled(env)) issues.push("GENERATION_EMBEDDED_WORKER_ENABLED");
  if (env.AUTH_REGISTRATION_ENABLED === "true") {
    const delivery = emailTransportPlan(env);
    if (!env.AUTH_CHALLENGE_SECRET?.trim() || env.AUTH_CHALLENGE_SECRET.startsWith("replace-with-")) {
      issues.push("AUTH_CHALLENGE_SECRET");
    }
    if ((delivery.transport === "http" && !hasOrigin(delivery.url, "https:"))
        || (delivery.transport === "smtp" && !(delivery.user && delivery.password && delivery.secure))
        || delivery.transport === "unconfigured" || delivery.transport === "file") {
      issues.push("AUTH_EMAIL_TRANSPORT/credentials");
    }
  }
  if (["shadow", "canary", "enforce"].includes(env.ASSISTANT_OOD_MODE ?? "")) {
    if (!hasOrigin(env.ASSISTANT_OOD_URL, ["http:", "https:"])) issues.push("ASSISTANT_OOD_URL");
    if (Buffer.byteLength(env.ASSISTANT_OOD_TOKEN ?? "") < 24) issues.push("ASSISTANT_OOD_TOKEN");
  }
}
if (env.VECTOR_REQUIRE_LIVE_AI === "true") {
  const chat = readChatGateway(env);
  const embeddings = readEmbeddingsGateway(env);
  if (!chat || !hasOrigin(chat.baseUrl, "https:") || chat.apiKey.startsWith("replace-with-")) {
    issues.push("AI_API_BASE_URL/AI_API_KEY/AI_MODEL");
  }
  if (!embeddings) issues.push("LLM_EMBEDDINGS_MODEL");
}
if (issues.length) {
  console.error("Vector configuration check failed:", issues.join(", "));
  process.exitCode = 1;
}
