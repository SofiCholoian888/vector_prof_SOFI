import { database, defineRailway, empty, github, project, service } from "railway/iac";

const repository = "SofiCholoian888/vector_prof_SOFI";

export default defineRailway((context) => {
  const {
    VECTOR_TARGET_PROJECT_ID: targetProject,
    VECTOR_TARGET_ENVIRONMENT_ID: targetEnvironment,
    VECTOR_RAILWAY_PHASE: phase,
    VECTOR_RELEASE_SHA: sha,
  } = process.env;
  if (!targetProject || !targetEnvironment
      || context.projectId !== targetProject || context.environmentId !== targetEnvironment) {
    throw new Error("Specify the authorized target and match it to the linked Railway environment.");
  }
  if (phase !== "prepare" && phase !== "api" && phase !== "release") {
    throw new Error("Set VECTOR_RAILWAY_PHASE to prepare, api, or release.");
  }
  if (phase !== "prepare" && !/^[0-9a-f]{40}$/.test(sha ?? "")) {
    throw new Error("Select the exact verified main SHA as VECTOR_RELEASE_SHA.");
  }

  const db = database("Postgres", "postgres", {
    image: "ghcr.io/railwayapp-templates/postgres-ssl:18",
    defaultMountPath: "/var/lib/postgresql/data",
    region: "iad",
    volume: { sizeMB: 500, region: "iad" },
  });
  const apiSource = (rootDirectory?: string) =>
    phase === "prepare" ? empty() : github(repository, { commitSha: sha, rootDirectory });
  const common = {
    replicas: { iad: 1 },
    deploy: { sleepApplication: false, restartPolicyType: "ON_FAILURE" as const, restartPolicyMaxRetries: 10 },
  };
  const ai = {
    AI_MODEL: "GigaChat-3-Lightning",
    LLM_EMBEDDINGS_MODEL: "EmbeddingsGigaR",
    EMBEDDING_QUERY_MODE: "plain",
    REQUIRE_FREEZE_CATALOG: "true",
    VECTOR_REQUIRE_LIVE_AI: "true",
    GENERATION_CONCURRENCY: "20",
    GENERATION_QUEUE_LIMIT: "180",
    GENERATION_GATEWAY_CAPACITY_VERIFIED: "false",
    GENERATION_GATEWAY_BUDGET_VERIFIED: "false",
    GENERATION_EMBEDDED_WORKER_ENABLED: "false",
    GENERATION_WORKER_ENABLED: "true",
  };
  const backend = service("backend", {
    ...common,
    source: apiSource("/backend"),
    build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    start: "sh scripts/start-portable.sh backend",
    healthcheck: "/api/health",
    healthcheckTimeout: 120,
    env: { ...ai, PORT: "3000", ASSISTANT_OOD_URL: "http://${{ood.RAILWAY_PRIVATE_DOMAIN}}:8090",
      VECTOR_BUILD_REVISION: sha ?? "" },
  });
  const worker = service("worker", {
    ...common,
    source: phase === "release" ? github(repository, { commitSha: sha, rootDirectory: "/backend" }) : empty(),
    build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    start: "sh scripts/start-portable.sh worker",
    env: { ...ai, VECTOR_BUILD_REVISION: sha ?? "" },
  });
  const ood = service("ood", {
    ...common,
    source: apiSource(),
    build: { builder: "DOCKERFILE", dockerfilePath: "ml/ood/Dockerfile" },
    healthcheck: "/health",
    healthcheckTimeout: 120,
    env: { PORT: "8090" },
  });
  const frontend = service("vector_prof", {
    ...common,
    source: phase === "release" ? github(repository, { commitSha: sha }) : empty(),
    build: { builder: "DOCKERFILE", dockerfilePath: "infrastructure/frontend.Dockerfile" },
    healthcheck: "/api/health",
    healthcheckTimeout: 120,
    env: { PORT: "3001", BACKEND_INTERNAL_URL: "http://${{backend.RAILWAY_PRIVATE_DOMAIN}}:3000" },
  });

  // Variables whose provenance depends on protected configuration instead of Git.
  // Ignored entries remain under their current Railway/secret-manager ownership.
  return project("vector-portable", {
    variables: { ignore: [
      "RAILWAY_*", "DATABASE_URL", "PGSSL*", "PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE",
      "POSTGRES_*", "PGDATA", "SSL_CERT_DAYS", "AI_API_BASE_URL", "AI_API_KEY", "AI_TIMEOUT_MS",
      "LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL", "ASSISTANT_ENABLED", "ASSISTANT_OOD_TOKEN", "ASSISTANT_OOD_MODE",
      "ASSISTANT_OOD_*", "ASSISTANT_EXTERNAL_SEARCH", "ASSISTANT_SEARCH_*", "ASSISTANT_*LIMIT", "ASSISTANT_RETENTION_DAYS",
      "ASSISTANT_MAX_CONCURRENT", "ASSISTANT_MONITOR_TOKEN", "AUTH_*", "SMTP_*", "SESSION_*", "PERF_METRICS_TOKEN",
      "DATABASE_POOL_MAX", "DATABASE_CONNECT_TIMEOUT_MS", "RATE_LIMIT_*", "GENERATION_GLOBAL_PER_MINUTE",
      "GENERATION_SESSION_PER_MINUTE", "GENERATION_DAILY_BUDGET", "GENERATION_ESTIMATE_SECONDS",
    ] },
    resources: [db, backend, worker, ood, frontend],
  });
});
