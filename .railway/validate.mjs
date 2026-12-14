import assert from "node:assert/strict";
import { createRailwayContext } from "railway/iac";
import author from "./railway.ts";

const ids = { projectId: "test-project", environmentId: "test-environment" };
const sha = "1".repeat(40);
process.env.VECTOR_TARGET_PROJECT_ID = ids.projectId;
process.env.VECTOR_TARGET_ENVIRONMENT_ID = ids.environmentId;
process.env.VECTOR_RELEASE_SHA = sha;

for (const phase of ["prepare", "api", "release"]) {
  process.env.VECTOR_RAILWAY_PHASE = phase;
  const graph = await author(createRailwayContext(ids));
  const services = Object.fromEntries(graph.resources.map((node) => [node.name, node]));
  assert.deepEqual(Object.keys(services).sort(), ["Postgres", "backend", "ood", "vector_prof", "worker"]);
  assert.equal(services.Postgres.engine, "postgres");
  assert.match(services.Postgres.image, /:18$/);
  assert.equal(services.Postgres.defaultMountPath, "/var/lib/postgresql/data");
  for (const [name, dockerfile] of Object.entries({
    backend: "Dockerfile", worker: "Dockerfile", ood: "ml/ood/Dockerfile", vector_prof: "infrastructure/frontend.Dockerfile",
  })) {
    const node = services[name];
    const starts = phase === "release" || (phase === "api" && ["backend", "ood"].includes(name));
    assert.equal(node.source.type, starts ? "github" : "empty");
    if (starts) {
      assert.equal(node.source.commitSha, sha);
      assert.equal(node.source.repo, "SofiCholoian888/vector_prof_SOFI");
    }
    assert.equal(node.build.dockerfilePath, dockerfile);
    assert.equal(node.deploy.sleepApplication, false);
    assert.equal(node.deploy.preDeployCommand, undefined);
    for (const key of ["DATABASE_URL", "SESSION_PROOF_SECRET", "AI_API_KEY", "ASSISTANT_OOD_TOKEN", "SMTP_PASSWORD"]) {
      assert.equal(node.variables[key], undefined);
    }
  }
  assert.equal(services.backend.variables.GENERATION_EMBEDDED_WORKER_ENABLED.value, "false");
}
assert.throws(() => author(createRailwayContext({ ...ids, projectId: "other-project" })), /match it to the linked/);
delete process.env.VECTOR_RELEASE_SHA;
assert.throws(() => author(createRailwayContext(ids)), /exact verified main SHA/);
console.log("Railway graph: 3 phases, target identity, exact SHA, volume and secret boundaries verified offline.");
