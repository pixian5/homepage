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
const offlineRoles = new Set();
let service;
const coordinator = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "*");
  response.setHeader("Access-Control-Expose-Headers", "*");
  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return;
  }
  const url = new URL(request.url, "http://localhost");
  const transport = url.pathname.match(/^\/transport\/(chrome|firefox)(\/.*)$/);
  if (transport) {
    if (offlineRoles.has(transport[1])) {
      response.writeHead(503).end("synthetic offline");
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const headers = { ...request.headers };
      delete headers.host;
      delete headers.connection;
      const upstream = await fetch(service.baseUrl + transport[2] + url.search, {
        method: request.method,
        headers,
        ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
      });
      response.writeHead(upstream.status, Object.fromEntries(upstream.headers));
      response.end(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      response.writeHead(502).end("test transport failed");
    }
    return;
  }
  if (url.pathname === "/offline/chrome" && request.method === "POST") offlineRoles.add("chrome");
  if (request.method === "POST") events.add(url.pathname.slice(1));
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ ready: events.has(url.pathname.slice(1)) }));
});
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
    ["chrome", "firefox"].map((browser) => {
      const coordinatorUrl = "http://127.0.0.1:" + coordinator.address().port;
      const syncUrl = coordinatorUrl + "/transport/" + browser;
      const browserFixture = structuredClone(fixture);
      browserFixture.settings.syncServerUrl = syncUrl;
      return runBrowser(browser, {
        fixture: browserFixture,
        bookmarks: true,
        runner: "tests/cross-browser-sync/runner.js",
        timeoutMs: 180000,
        config: { coordinatorUrl, syncUrl },
        afterReport: async (report, config) => {
          assert.ok(report.checks.length >= 5);
          if (browser === "chrome") {
            const deadline = Date.now() + 10000;
            while (!events.has("pages_closed_chrome") && Date.now() < deadline)
              await new Promise((resolve) => setTimeout(resolve, 50));
            assert.ok(events.has("pages_closed_chrome"), "尚未确认全部首页关闭");
            assert.ok(offlineRoles.has("chrome"), "关闭首页前应保持离线");
            // 给真实后台一次离线失败机会，再恢复传输，等待原有持久闹钟重试。
            await new Promise((resolve) => setTimeout(resolve, 2000));
            offlineRoles.delete("chrome");
          }
          const deadline = Date.now() + 90000;
          while (Date.now() < deadline) {
            const remote = await httpPullState({ baseUrl: service.baseUrl, token: "test-token" });
            const { decryptSyncDocument } = await import("../src/js/sync_crypto.js");
            const document = await decryptSyncDocument(remote.doc, "synthetic-new-passphrase");
            // 同步文档保留含网址的删除记录，只统计有效节点和有效归属。
            const links = document.nodes.filter(
              (node) => !node.deletedAt && !node.purgedAt && node.url === "https://example.invalid/new_chrome",
            );
            const link = links[0];
            const finalPlacement = document.placements.find((entry) => !entry.deletedAt && entry.nodeId === link?.id);
            if (
              document.nodes.some((node) => node.url === config.pageUrl) &&
              (browser !== "chrome" ||
                (link?.id === report.backgroundNodeId && finalPlacement?.parentId === "folder_b"))
            ) {
              if (browser === "chrome") {
                assert.equal(links.length, 1);
                events.add("background_verified");
                console.log("[sync] 全部首页关闭后恢复联网，后台已上传跨区移动最终归属");
              }
              return;
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          throw new Error(browser + " 首页全关后侧栏保存未同步");
        },
      });
    }),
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
        "跨区离线移动中断恢复与同伴收敛",
        "全部首页离线关闭后恢复联网，后台闹钟补发最终归属，同伴拉取不复活",
      ],
    }),
  );
} finally {
  coordinator.closeAllConnections();
  await new Promise((resolve) => coordinator.close(resolve));
  await stopSyncServer(service?.child);
  await rm(temporary, { recursive: true, force: true });
}
