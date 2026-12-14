/** PERF-07/08: расчётный сценарий без сети, реальных школьников и затрат AI. */
import assert from "node:assert/strict";
const concurrent = [50, 100, 200, 500, 1000];
const bursts = [20, 30, 50, 100, 200];
const profiles = [
  { id: "pilot_20_180", concurrent: 20, queue: 180, verified: false },
  { id: "baseline_20_30", concurrent: 20, queue: 30, verified: false },
  { id: "stage_30_170", concurrent: 30, queue: 170, verified: false },
  { id: "target_50_150", concurrent: 50, queue: 150, verified: false },
  { id: "stress_100_400", concurrent: 100, queue: 400, verified: false },
];
function burst(count, profile, durationSeconds = 25) {
  const running = Math.min(count, profile.concurrent);
  const pending = Math.min(Math.max(0, count - running), profile.queue);
  const rejected = count - running - pending;
  const lastCompletionEstimateSeconds = Math.ceil((running + pending) / profile.concurrent) * durationSeconds;
  assert.equal(running + pending + rejected, count);
  assert.ok(pending <= profile.queue && running <= profile.concurrent && rejected >= 0);
  return { requests: count, running, pending, rejected, lastCompletionEstimateSeconds };
}
const result = {
  kind: "synthetic_projection_not_live_load_test",
  elapsedIsMeasured: false,
  websiteUsers: concurrent.map(users => ({ users, expectation: "requires separate live HTTP/browser test" })),
  aiProfiles: profiles.map(profile => ({
    ...profile,
    theoreticalBursts: bursts.map(n => burst(n, profile)),
  })),
  mixed: concurrent.map(users => {
    // Только структура теста: 70% проходят страницы/анкету, 20% получают AI, 10% пользуются примерочной/RAG/OOD.
    const diagnostic = Math.round(users * 0.7);
    const ai = Math.round(users * 0.2);
    return { users, diagnostic, ai, workshopRagOod: users - diagnostic - ai,
      aiAdmission: burst(ai, profiles[0]), requiresRealGatewayAndOodShadow: true };
  }),
};
assert.deepEqual(burst(50, profiles[1]), { requests: 50, running: 20, pending: 30, rejected: 0, lastCompletionEstimateSeconds: 75 });
assert.deepEqual(burst(51, profiles[1]), { requests: 51, running: 20, pending: 30, rejected: 1, lastCompletionEstimateSeconds: 75 });
assert.deepEqual(burst(200, profiles[0]), { requests: 200, running: 20, pending: 180, rejected: 0, lastCompletionEstimateSeconds: 250 });
console.log(JSON.stringify(result, null, 2));
