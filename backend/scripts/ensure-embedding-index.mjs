import fs from "node:fs/promises";
import { validateFreezeEmbeddingIndex } from "../lib/ai/freeze-embedding.ts";

import { assessEmbeddingIndex, embeddingStartupPlan } from "../lib/ai/index-contract.ts";
import { assertNoMockEmbeddingsInProduction } from "../lib/ai/runtime-guards.ts";
import { loadRuntimeCatalog } from "../lib/runtime-catalog.ts";

assertNoMockEmbeddingsInProduction();
const runtime = loadRuntimeCatalog();
const catalog = runtime.catalog;
const configuredModel = (process.env.LLM_EMBEDDINGS_MODEL || "").trim();
const chunkCount = Array.isArray(catalog.chunks) ? catalog.chunks.length : 0;

let index = null;
try {
  index = JSON.parse(await fs.readFile("data/catalog.index.json", "utf8"));
} catch (error) {
  console.error("[RAG ensure] Existing index unavailable:", error instanceof Error ? error.name : "unknown");
}

function rebuild() {
  console.error("[RAG ensure] Refusing to call the embedding gateway during startup. Build the freeze index explicitly with: node --experimental-strip-types scripts/build-embedding-index.mjs --apply");
  throw new Error("RAG index rebuild requires an explicit --apply command");
}

let decision = assessEmbeddingIndex({
  index,
  catalogVersion: catalog.version,
  chunkCount,
  configuredModel,
});
if (runtime.origin === "data_freeze_1" && index && validateFreezeEmbeddingIndex(index, catalog).length) {
 decision={action:"refuse",reason:"Freeze index coverage/identity invalid"};
}
const plan = embeddingStartupPlan({
  origin: runtime.origin,
  decision,
  vectorSource: typeof index?.vector_source === "string" ? index.vector_source : null,
  professionCount: typeof index?.profession_count === "number" ? index.profession_count : null,
});

if (plan === "incomplete-lexical") {
  console.warn("[RAG ensure] Semantic coverage is incomplete. The EmbeddingsGigaR index does not match the runtime freeze catalog, so it is not semantic coverage of all professions. Retrieval stays on the lexical fallback. The index file is left unchanged and no embedding request is sent.");
  process.exit(0);
}

if (plan === "rebuild-legacy") {
  rebuild();
  const rebuilt = JSON.parse(await fs.readFile("data/catalog.index.json", "utf8"));
  decision = assessEmbeddingIndex({
    index: rebuilt,
    catalogVersion: catalog.version,
    chunkCount,
    configuredModel,
  });
  if (decision.action !== "use") {
    throw new Error(decision.reason || "RAG index verification failed");
  }
}

if (decision.action === "use") {
  console.log("[RAG ensure] verified semantic index:", JSON.stringify({
    model: decision.model,
    field: decision.field,
    indexEntries: decision.entries,
    dimensions: decision.dimensions,
    catalogVersion: catalog.version,
  }));
} else if (decision.action === "use-structural") {
  console.warn("[RAG ensure]", decision.reason);
} else {
  throw new Error(decision.reason);
}
