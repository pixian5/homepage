import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { defaultData } from "../src/js/storage.js";
import { encryptSyncDocument } from "../src/js/sync_crypto.js";
import { httpPullState, httpPushState } from "../src/js/sync_http_transport.js";
import { toSyncDocument } from "../src/js/sync_projection.js";
import { startSyncServer, stopSyncServer } from "../tests/helpers/sync-server.js";
import { runBrowser } from "./run-browser-smoke.mjs";

const temporary = await mkdtemp(path.join(os.tmpdir(), "homepage-cross-sync-"));
const events = new Set();
const coordinator = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  const url = new URL(request.url, "http://localhost");
  if (request.method === "POST") events.add(url.pathname.slice(1));
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ ready: events.has(url.pathname.slice(1)) }));
});
let service;
try {
  service = await startSyncServer({ dataFile: path.join(temporary, "state.json") });
  await new Promise((resolve) => coordinator.listen(0, "127.0.0.1", resolve));
  const fixture = defaultData();
  Object.assign(fixture.settings, {
    syncEnabled: true,
    syncInterval: "off",
    syncServerUrl: service.baseUrl,
    syncServerToken: "test-token",
    syncE2eeEnabled: true,
    syncE2eePassphrase: "synthetic-old-passphrase",
    iconFetch: false,
  });
  fixture._syncMeta = { docId: "doc_cross_isolated", lastWriteSource: "sync_meta" };
  for (const id of ["folder_a", "folder_b"]) {
    fixture.nodes[id] = { id, type: "folder", title: id, children: [], updatedAt: 1 };
    fixture.groups[0].nodes.push(id);
  }
  for (const id of ["move_item", "delete_item"]) {
    fixture.nodes[id] = {
      id,
      type: "item",
      title: id,
      url: "https://example.invalid/" + id,
      iconType: "letter",
      updatedAt: 1,
    };
    fixture.groups[0].nodes.push(id);
  }
  const seed = toSyncDocument(fixture, { deviceId: "dev_seed", docId: "doc_cross_isolated", writtenAt: Date.now() });
  assert.equal(
    (
      await httpPushState(
        { baseUrl: service.baseUrl, token: "test-token" },
        await encryptSyncDocument(seed, "synthetic-old-passphrase"),
      )
    ).ok,
    true,
  );
  const result = await Promise.allSettled(
    ["chrome", "firefox"].map((browser) =>
      runBrowser(browser, {
        fixture,
        runner: "tests/cross-browser-sync/runner.js",
        timeoutMs: 120000,
        config: { coordinatorUrl: "http://127.0.0.1:" + coordinator.address().port, syncUrl: service.baseUrl },
        afterReport: async (report, config) => {
          assert.ok(report.checks.length >= 5);
          const deadline = Date.now() + 20000;
          while (Date.now() < deadline) {
            const remote = await httpPullState({ baseUrl: service.baseUrl, token: "test-token" });
            const { decryptSyncDocument } = await import("../src/js/sync_crypto.js");
            const document = await decryptSyncDocument(remote.doc, "synthetic-new-passphrase");
            if (document.nodes.some((node) => node.url === config.pageUrl)) return;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          throw new Error(browser + " 首页全关后侧栏保存未同步");
        },
      }),
    ),
  );
  for (const item of result) if (item.status === "rejected") throw item.reason;
  console.log(
    JSON.stringify({
      ok: true,
      checks: [
        "全新双浏览器真实服务器并发",
        "删除与移动冲突",
        "离线队列恢复",
        "设备重新配对",
        "加密口令轮换",
        "全部首页关闭后的网页侧栏后台同步",
      ],
    }),
  );
} finally {
  coordinator.closeAllConnections();
  await new Promise((resolve) => coordinator.close(resolve));
  await stopSyncServer(service?.child);
  await rm(temporary, { recursive: true, force: true });
}
