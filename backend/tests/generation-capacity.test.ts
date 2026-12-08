import test from "node:test";
import assert from "node:assert/strict";
import { generationCapacity, approximateQueueWait } from "../lib/generation-capacity.ts";

test("базовая ёмкость: 20 выполняются и 180 ожидают; бюджет не увеличен", () => {
  const cfg = generationCapacity({});
  assert.equal(cfg.concurrency, 20);
  assert.equal(cfg.queueLimit, 180);
  assert.equal(cfg.globalPerMinute, 120);
  assert.equal(cfg.dailyPipelineBudget, 500);
});
test("увеличение параллельности и суточного бюджета запрещено без подтверждения", () => {
  const cfg = generationCapacity({ GENERATION_CONCURRENCY: "50", GENERATION_DAILY_BUDGET: "5000" });
  assert.equal(cfg.concurrency, 20);
  assert.equal(cfg.dailyPipelineBudget, 500);
  const approved = generationCapacity({ GENERATION_CONCURRENCY: "50", GENERATION_GATEWAY_CAPACITY_VERIFIED: "true",
    GENERATION_DAILY_BUDGET: "5000", GENERATION_GATEWAY_BUDGET_VERIFIED: "true" });
  assert.equal(approved.concurrency, 50);
  assert.equal(approved.dailyPipelineBudget, 5000);
});
test("ошибки в переменных не приводят к неограниченной очереди", () => {
  const cfg = generationCapacity({ GENERATION_QUEUE_LIMIT: "NaN", GENERATION_CONCURRENCY: "999999",
    GENERATION_GLOBAL_PER_MINUTE: "-1" });
  assert.equal(cfg.queueLimit, 180);
  assert.equal(cfg.concurrency, 20);
  assert.equal(cfg.globalPerMinute, 120);
  assert.equal(generationCapacity({ GENERATION_QUEUE_LIMIT: "170" }).queueLimit, 170);
});
test("ETA — оценка ожидания начала, а не обещание", () => {
  assert.equal(approximateQueueWait(1,20,25),0);
  assert.equal(approximateQueueWait(21,20,25),25);
  assert.equal(approximateQueueWait(180,20,25),200);
});

test("ETA учитывает занятые слоты, включая первую задачу при полной загрузке", () => {
  assert.equal(approximateQueueWait(1, 20, 25, 20), 25);
  assert.equal(approximateQueueWait(20, 20, 25, 20), 25);
  assert.equal(approximateQueueWait(21, 20, 25, 20), 50);
  assert.equal(approximateQueueWait(180, 20, 25, 20), 225);
  assert.equal(approximateQueueWait(1, 20, 25, 19), 0);
  assert.equal(approximateQueueWait(2, 20, 25, 19), 25);
  assert.equal(approximateQueueWait(1, 20, 25, 30), 25);
});
