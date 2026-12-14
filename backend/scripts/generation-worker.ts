import path from "node:path";
import { pathToFileURL } from "node:url";

import { assertNoMockEmbeddingsInProduction } from "../lib/ai/runtime-guards.ts";
import { getPool, pool } from "../lib/db.ts";
import { startGenerationWorker } from "../lib/generation-worker.ts";
import { limitedPipeline } from "../lib/limited-pipeline.ts";

async function main() {
  assertNoMockEmbeddingsInProduction();
  const stop = startGenerationWorker({
    query: (sql, params) => pool.query(sql, params),
    connect: () => pool.connect(),
    pipeline: limitedPipeline,
    modelName: process.env.LLM_MODEL ?? process.env.AI_MODEL ?? "sofi",
  });
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void stop().then(() => getPool().end()).catch(() => {
      console.error("generation worker did not drain cleanly");
      process.exitCode = 1;
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const invoked = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === invoked) {
  void main();
}
