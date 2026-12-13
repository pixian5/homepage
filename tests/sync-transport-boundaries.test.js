import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { defaultData } from "../src/js/storage.js";
import { decryptSyncDocument, encryptSyncDocument } from "../src/js/sync_crypto.js";
import { httpHealth, httpPullState, httpPushState } from "../src/js/sync_http_transport.js";
import { SYNC_HTTP_MAX_BYTES } from "../src/js/sync_policy.js";
import { toSyncDocument } from "../src/js/sync_projection.js";
import { startSyncServer, stopSyncServer } from "./helpers/sync-server.js";

for (const status of [200, 401, 403, 500]) {
  it(`响应 ${status} 的正文停顿与持续滴流仍遵守完整超时`, async () => {
    let requests = 0;
    const timers = new Set();
    const server = createServer((_req, response) => {
      requests += 1;
      if (requests === 3) {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end('{"doc":{"revision":1}}');
        return;
      }
      response.writeHead(status, { "Content-Type": "application/json" });
      response.write('{"doc":');
      if (requests === 2) {
        const timer = setInterval(() => response.write(" "), 5);
        timers.add(timer);
        response.on("close", () => clearInterval(timer));
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const config = { baseUrl: "http://127.0.0.1:" + server.address().port, timeoutMs: 100 };
      for (let index = 0; index < 2; index++) {
        const start = Date.now();
        const result = await httpPullState(config);
        assert.equal(result.ok, false);
        assert.equal(result.reason, "network_error");
        assert.ok(Date.now() - start < 2000);
      }
      assert.equal((await httpPullState(config)).ok, true);
    } finally {
      for (const timer of timers) clearInterval(timer);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
}

it("万条书签明文与加密实际往返及413边界保全数据", { timeout: 30000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "homepage-capacity-"));
  let child;
  try {
    const server = await startSyncServer({ dataFile: path.join(directory, "state.json") });
    child = server.child;
    const config = { baseUrl: server.baseUrl, token: "test-token" };
    assert.equal((await httpHealth(config)).maxRequestBytes, SYNC_HTTP_MAX_BYTES);
    const data = defaultData();
    for (let index = 0; index < 10000; index++) {
      const id = "item_" + index;
      data.nodes[id] = {
        id,
        type: "item",
        title: "中文长标题".repeat(5) + index,
        url: "https://test.invalid/" + index,
        updatedAt: 1,
        iconType: "letter",
      };
      data.groups[0].nodes.push(id);
    }
    const document = toSyncDocument(data, { deviceId: "dev_boundary", docId: "doc_boundary", writtenAt: 1000 });
    assert.ok(Buffer.byteLength(JSON.stringify(document)) > 2 * 1024 * 1024);
    assert.equal((await httpPushState(config, document)).ok, true);
    const plain = await httpPullState(config);
    assert.equal(plain.doc.nodes.length, 10000);
    const envelope = await encryptSyncDocument({ ...document, revision: 2 }, "synthetic-boundary-passphrase");
    assert.equal((await httpPushState(config, envelope, { ifMatch: plain.etag })).ok, true);
    const encrypted = await httpPullState(config);
    assert.equal((await decryptSyncDocument(encrypted.doc, "synthetic-boundary-passphrase")).nodes.length, 10000);
    const response = await fetch(server.baseUrl + "/v1/sync/state", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ padding: "x".repeat(SYNC_HTTP_MAX_BYTES + 1) }),
    });
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error, "payload_too_large");
    assert.equal((await httpPullState(config)).etag, encrypted.etag);
    assert.equal((await httpPushState({ ...config, maxRequestBytes: 100 }, document)).reason, "payload_too_large");
  } finally {
    await stopSyncServer(child);
    await rm(directory, { recursive: true, force: true });
  }
});
