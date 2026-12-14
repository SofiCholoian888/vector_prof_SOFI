import { NextResponse, type NextRequest } from "next/server";
import { assistantMonitor } from "@/lib/assistant-monitor";
import { readChatGateway } from "@/lib/ai/gateway-env";
import { query } from "@/lib/db";
import { productionDeliveryReady, smtpProbeStatus } from "@/lib/auth/email-delivery";
import { registrationOpen } from "@/lib/auth/account-api";
import { sessionProofConfigured, sessionProofEnforced } from "@/lib/session";
import { logEvent } from "@/lib/observe";
import { missingProductionConfig } from "@/lib/runtime-config";
import { embeddedGenerationWorkerEnabled } from "@/lib/generation-capacity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Тот же разбор настроек, что и у клиента чата: LLM_* приоритетнее AI_*.
function aiConfigured() {
  return readChatGateway(process.env) !== null;
}

export async function GET(request:NextRequest) {
  if(request?.nextUrl.searchParams.get("assistant_metrics")==="1")return assistantMonitor(request);
  try {
    await query("SELECT 1");
    return NextResponse.json({
      status: "ok",
      revision: process.env.RAILWAY_GIT_COMMIT_SHA || process.env.APP_REVISION || null,
      sessionOwnership: process.env.NODE_ENV === "production" || process.env.SESSION_PROOF_ENFORCED === "true",
      generationWorker: process.env.GENERATION_WORKER_ENABLED === "true",
      database: "connected",
      service: "professional-navigator-api",
      aiConfigured: aiConfigured(),
      readiness: {
        sessionProofEnforced: sessionProofEnforced(),
        sessionProofConfigured: sessionProofConfigured(),
        registrationOpen: registrationOpen(process.env),
        emailDeliveryReady: productionDeliveryReady(process.env),
        smtpConnectivity: smtpProbeStatus(),
        missingConfigNames: missingProductionConfig(),
        embeddingsConfigured: Boolean(process.env.LLM_EMBEDDINGS_MODEL),
        generationWorker: embeddedGenerationWorkerEnabled() ? "embedded" : process.env.GENERATION_WORKER_ENABLED === "true" ? "external-process" : "disabled",
        rateLimit: "database-budgets-and-per-process",
      },
    });
  } catch (error) {
    logEvent("health_database_unavailable", { name: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json(
      {
        status: "error",
        database: "disconnected",
        service: "professional-navigator-api",
        aiConfigured: aiConfigured(),
        readiness: {
          sessionProofEnforced: sessionProofEnforced(),
          sessionProofConfigured: sessionProofConfigured(),
          registrationOpen: registrationOpen(process.env),
          emailDeliveryReady: productionDeliveryReady(process.env),
        smtpConnectivity: smtpProbeStatus(),
          missingConfigNames: missingProductionConfig(),
          embeddingsConfigured: Boolean(process.env.LLM_EMBEDDINGS_MODEL),
          generationWorker: embeddedGenerationWorkerEnabled() ? "embedded" : process.env.GENERATION_WORKER_ENABLED === "true" ? "external-process" : "disabled",
          rateLimit: "database-budgets-and-per-process",
        },
      },
      { status: 503 }
    );
  }
}
