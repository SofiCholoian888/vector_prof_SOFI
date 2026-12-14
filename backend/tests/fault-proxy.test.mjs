import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { startFaultProxy } from "../scripts/hypothesis-audit/fault-proxy.mjs";

test("fault proxy forwards root routes to the selected upstream", async () => {
  const calls = [];
  const upstream = http.createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain body */ }
    calls.push(req.url);
    res.writeHead(200, {"content-type": "application/json"}).end("{}");
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const target = "http://127.0.0.1:" + upstream.address().port;
  const proxy = await startFaultProxy({target, mode: "pass"});
  try {
    assert.equal(new URL(proxy.baseUrl).pathname, "/");
    for (const path of ["/models", "/embeddings", "/chat/completions", "/v1/embeddings"]) {
      const result = await fetch(proxy.baseUrl + path);
      assert.equal(result.status, 200);
      await result.text();
    }
    assert.deepEqual(calls, ["/models", "/embeddings", "/chat/completions", "/embeddings"]);
  } finally {
    await proxy.close();
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
  }
});
