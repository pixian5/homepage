import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createNotificationHub } from "../src/js/notification-hub.js";
import {
  cancelScheduledPush,
  ensureDevicePairing,
  getOutboxSummary,
  getSyncStatus,
  initSyncEngine,
  isContentEqualToRemote,
  isRemoteUpdateFromAnotherDevice,
  pullNow,
  pushNow,
  schedulePush,
  startSyncInterval,
  stopSyncInterval,
} from "../src/js/sync_engine.js";
import { httpHealth, httpPullState, httpPushState } from "../src/js/sync_http_transport.js";
import { _setDeviceIdForTests } from "../src/js/sync_ids.js";
import { hashSyncDocument, toSyncDocument } from "../src/js/sync_projection.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function baseData(baseUrl, token) {
  return {
    schemaVersion: 1,
    settings: { syncEnabled: true, syncServerUrl: baseUrl, syncServerToken: token, syncInterval: "off" },
    groups: [
      { id: "grp_all", name: "全部", order: -1, nodes: ["n1"], updatedAt: 1, updatedBy: "dev_a", systemAllGroup: true },
    ],
    nodes: {
      n1: {
        id: "n1",
        type: "item",
        title: "Initial",
        url: "https://example.test/",
        iconType: "auto",
        updatedAt: 1,
        updatedBy: "dev_a",
      },
    },
    backups: [],
    lastUpdated: 1,
  };
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]);
  if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
}

async function waitForHealth(baseUrl, token) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if ((await httpHealth({ baseUrl, token })).ok) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("sync engine test server did not start");
}

describe("sync_engine scheduling", () => {
  const originalClearTimeout = globalThis.clearTimeout;

  afterEach(() => {
    globalThis.clearTimeout = originalClearTimeout;
    cancelScheduledPush();
  });

  it("cancels a pending debounced push before manual synchronization", () => {
    let wasCleared = false;
    globalThis.clearTimeout = (timer) => {
      wasCleared = true;
      return originalClearTimeout(timer);
    };
    initSyncEngine({
      getData: () => ({ settings: { syncEnabled: true } }),
      setData: () => {},
      saveLocal: async () => null,
    });

    schedulePush();
    cancelScheduledPush();

    assert.equal(wasCleared, true);
  });
});

describe("sync_engine remote-device attribution", () => {
  it("does not report this device's pre-push pull as another device, but reports a real peer", async () => {
    const port = 23000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-test-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-engine-test."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });

    try {
      await waitForHealth(baseUrl, token);
      let data = baseData(baseUrl, token);
      const merged = [];
      const toasts = [];
      const notifications = createNotificationHub({
        getData: () => data,
        toast: (...args) => toasts.push(args),
        t: (key) => key,
        storage: { getItem: () => null, setItem() {} },
      });
      _setDeviceIdForTests("dev_a");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
        onMerged: async (_next, stats) => {
          merged.push(stats);
          // 按首页的远端确认条件触发同一通知入口。
          if (stats.applied && (stats.remoteNewer || stats.choice === "remote")) notifications.toastSyncMergedOnce();
        },
      });

      const initial = await pushNow("initial");
      assert.equal(initial.ok, true);
      const firstRemote = await httpPullState({ baseUrl, token });
      assert.equal(firstRemote.ok, true);

      const sameDeviceDoc = structuredClone(firstRemote.doc);
      sameDeviceDoc.deviceId = "dev_a";
      sameDeviceDoc.nodes[0].title = "Written by this device";
      sameDeviceDoc.nodes[0].updatedAt = 2;
      sameDeviceDoc.nodes[0].titleUpdatedAt = 2;
      sameDeviceDoc.nodes[0].updatedBy = "dev_a";
      sameDeviceDoc.writtenAt = 2;
      sameDeviceDoc.contentHash = hashSyncDocument(sameDeviceDoc);
      const sameDeviceWrite = await httpPushState({ baseUrl, token }, sameDeviceDoc, { ifMatch: firstRemote.etag });
      assert.equal(sameDeviceWrite.ok, true);

      const selfPrePull = await pushNow("schedule");
      assert.equal(selfPrePull.ok, true);
      assert.equal(merged.at(-1)?.remoteNewer, false);
      assert.equal(merged.at(-1)?.remoteDeviceId, "dev_a");
      assert.deepEqual(toasts, [], "本设备的远端回声不得提示另一设备");

      const afterSelf = await httpPullState({ baseUrl, token });
      assert.equal(afterSelf.ok, true);
      const peerDoc = structuredClone(afterSelf.doc);
      peerDoc.deviceId = "dev_b";
      peerDoc.nodes[0].title = "Written by another device";
      peerDoc.nodes[0].updatedAt = 3;
      peerDoc.nodes[0].titleUpdatedAt = 3;
      peerDoc.nodes[0].updatedBy = "dev_b";
      peerDoc.writtenAt = 3;
      peerDoc.contentHash = hashSyncDocument(peerDoc);
      const peerWrite = await httpPushState({ baseUrl, token }, peerDoc, { ifMatch: afterSelf.etag });
      assert.equal(peerWrite.ok, true);

      const peerPrePull = await pushNow("schedule");
      assert.equal(peerPrePull.ok, true);
      assert.equal(merged.at(-1)?.remoteNewer, true);
      assert.equal(merged.at(-1)?.remoteDeviceId, "dev_b");
      assert.deepEqual(toasts, [["toast.syncOverwritten", "warning"]], "真实其它设备合并后仍应提示");
    } finally {
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("requires a newer revision and a different known device id", () => {
    assert.equal(
      isRemoteUpdateFromAnotherDevice({
        previousRemoteRevision: 1,
        remoteRevision: 2,
        remoteDeviceId: "dev_a",
        deviceId: "dev_a",
      }),
      false,
    );
    assert.equal(
      isRemoteUpdateFromAnotherDevice({
        previousRemoteRevision: 1,
        remoteRevision: 2,
        remoteDeviceId: "dev_b",
        deviceId: "dev_a",
      }),
      true,
    );
    assert.equal(
      isRemoteUpdateFromAnotherDevice({
        previousRemoteRevision: 1,
        remoteRevision: 2,
        remoteDeviceId: "",
        deviceId: "dev_a",
      }),
      false,
    );
  });
});

describe("sync_engine conflict resolution", () => {
  it("preserves conflict context when local overwrite loses a concurrent 412 race", async () => {
    const port = 25000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-conflict-test-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-conflict-test."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const originalFetch = globalThis.fetch;

    try {
      await waitForHealth(baseUrl, token);
      const engine = await import(`../src/js/sync_engine.js?conflict=${Date.now()}`);
      let data = baseData(baseUrl, token);
      _setDeviceIdForTests("dev_conflict_local");
      engine.initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
      });

      const initial = await engine.pushNow("initial_local");
      assert.equal(initial.ok, true);
      const localRemote = await httpPullState({ baseUrl, token });
      const conflicting = structuredClone(localRemote.doc);
      conflicting.docId = "doc_conflicting_remote";
      conflicting.deviceId = "dev_conflict_remote";
      conflicting.writtenAt += 1;
      conflicting.contentHash = hashSyncDocument(conflicting);
      const conflictWrite = await httpPushState({ baseUrl, token }, conflicting, { ifMatch: localRemote.etag });
      assert.equal(conflictWrite.ok, true);

      const detected = await engine.pullNow("detect_conflict");
      assert.equal(detected.reason, "doc_conflict");
      const pendingBefore = engine.getPendingConflict();
      assert.equal(pendingBefore.remoteDocId, "doc_conflicting_remote");

      let injectConcurrentWrite = true;
      globalThis.fetch = async (input, options = {}) => {
        const requestUrl = String(input);
        if (
          injectConcurrentWrite &&
          requestUrl === `${baseUrl}/v1/sync/state` &&
          (!options.method || options.method === "GET")
        ) {
          injectConcurrentWrite = false;
          const staleResponse = await originalFetch(input, options);
          const staleBody = await staleResponse.clone().json();
          const concurrent = structuredClone(staleBody.doc);
          concurrent.deviceId = "dev_concurrent_remote";
          concurrent.nodes[0].title = "Concurrent remote update";
          concurrent.nodes[0].updatedAt += 10;
          concurrent.nodes[0].titleUpdatedAt = concurrent.nodes[0].updatedAt;
          concurrent.writtenAt += 10;
          concurrent.contentHash = hashSyncDocument(concurrent);
          const competingResponse = await originalFetch(`${baseUrl}/v1/sync/state`, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
              "If-Match": staleResponse.headers.get("ETag"),
            },
            body: JSON.stringify(concurrent),
          });
          assert.equal(competingResponse.status, 200);
          return staleResponse;
        }
        return originalFetch(input, options);
      };

      const resolved = await engine.resolveDocConflict("local");
      assert.deepEqual(resolved, { ok: false, reason: "precondition_failed" });
      const pendingAfter = engine.getPendingConflict();
      assert.ok(pendingAfter);
      assert.equal(pendingAfter.localDocId, pendingBefore.localDocId);
      assert.equal(pendingAfter.remoteDocId, "doc_conflicting_remote");
      assert.ok(pendingAfter.remoteRevision > pendingBefore.remoteRevision);
      assert.equal(engine.getSyncStatus().hasConflict, true);
    } finally {
      globalThis.fetch = originalFetch;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sync_engine conflict persistence", () => {
  // 关键回归：冲突上下文原本只存在内存，刷新/新标签页后「解决冲突」会失效。
  async function startServer() {
    const port = 26000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-conflict-persist-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-conflict-persist."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    await waitForHealth(baseUrl, token);
    return { baseUrl, token, tempDir, child };
  }

  function installStorageMock() {
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const result = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) result[key] = structuredClone(store[key]);
            }
            callback(result);
          },
          set(obj, callback) {
            for (const [key, value] of Object.entries(obj)) store[key] = structuredClone(value);
            if (callback) callback();
          },
        },
        sync: {
          get(_k, cb) {
            if (cb) cb({});
          },
          set(_o, cb) {
            if (cb) cb();
          },
        },
      },
    };
    return store;
  }

  it("restores the pending conflict after a fresh page load", async () => {
    const { baseUrl, token, tempDir, child } = await startServer();
    const store = installStorageMock();
    try {
      const engine = await import(`../src/js/sync_engine.js?persist=${Date.now()}`);
      let data = baseData(baseUrl, token);
      _setDeviceIdForTests("dev_persist_local");
      engine.initSyncEngine({
        getData: () => data,
        setData: (n) => {
          data = n;
        },
        saveLocal: async () => null,
      });
      assert.equal((await engine.pushNow("initial")).ok, true);

      // 另一台设备换掉 docId，制造 doc_conflict
      const remote = await httpPullState({ baseUrl, token });
      const conflicting = structuredClone(remote.doc);
      conflicting.docId = "doc_persist_remote";
      conflicting.deviceId = "dev_persist_remote";
      conflicting.writtenAt += 1;
      conflicting.contentHash = hashSyncDocument(conflicting);
      assert.equal((await httpPushState({ baseUrl, token }, conflicting, { ifMatch: remote.etag })).ok, true);

      const detected = await engine.pullNow("detect");
      assert.equal(detected.reason, "doc_conflict");
      assert.equal(engine.getSyncStatus().hasConflict, true);

      // 状态必须写进存储，新页面才能恢复
      const saved = store.homepage_sync_state;
      assert.equal(saved.status, "need_setup");

      // 模拟更老的状态：只有 need_setup、没有冲突 docId，也要能自愈
      delete store.homepage_sync_state.conflictRemoteDocId;
      delete store.homepage_sync_state.conflictLocalDocId;

      // 模拟新标签页：重新加载模块（内存清空）后仅靠存储恢复
      const reloaded = await import(`../src/js/sync_engine.js?reload=${Date.now()}`);
      reloaded.initSyncEngine({
        getData: () => data,
        setData: (n) => {
          data = n;
        },
        saveLocal: async () => null,
      });
      await new Promise((resolve) => setTimeout(resolve, 120));
      const pending = reloaded.getPendingConflict();
      assert.ok(pending, "刷新后应能恢复待处理冲突（老状态没有 docId 时也要可用）");
      assert.equal(reloaded.getSyncStatus().hasConflict, true);

      // 用恢复出来的上下文直接解决：合并应成功，且远端节点被并入
      const resolved = await reloaded.resolveDocConflict("merge");
      assert.equal(resolved.ok, true, `merge failed: ${resolved.reason}`);
      assert.equal(reloaded.getSyncStatus().hasConflict, false);
      assert.equal(reloaded.getSyncStatus().lastError, "", "解决后不应残留 doc_conflict");
      const after = await httpPullState({ baseUrl, token });
      assert.ok(Object.keys(after.doc.nodes).length >= 1);
    } finally {
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sync_engine remote conflict branch", () => {
  // 回归：remote 分支若拿到 loadState 恢复的占位对象（只有 docId），
  // 曾会用空文档覆盖本地；必须重新拉取完整远端文档。
  it("replaces local with the real remote document after a fresh page load", async () => {
    const port = 27000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-remote-branch-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-remote-branch."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const result = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) result[key] = structuredClone(store[key]);
            }
            callback(result);
          },
          set(obj, callback) {
            for (const [key, value] of Object.entries(obj)) store[key] = structuredClone(value);
            if (callback) callback();
          },
        },
        sync: {
          get(_k, cb) {
            if (cb) cb({});
          },
          set(_o, cb) {
            if (cb) cb();
          },
        },
      },
    };
    try {
      await waitForHealth(baseUrl, token);
      const engine = await import(`../src/js/sync_engine.js?remoteBranch=${Date.now()}`);
      let data = baseData(baseUrl, token);
      _setDeviceIdForTests("dev_remote_local");
      engine.initSyncEngine({
        getData: () => data,
        setData: (n) => {
          data = n;
        },
        saveLocal: async () => null,
      });
      assert.equal((await engine.pushNow("initial")).ok, true);

      // 云端换成另一个 docId，并只保留“云端书签”
      const remote = await httpPullState({ baseUrl, token });
      const cloud = structuredClone(remote.doc);
      cloud.docId = "doc_cloud_replace_test";
      cloud.deviceId = "cloud_device";
      // 服务端要求 nodes 是数组；客户端投影才会转成对象
      cloud.nodes = [
        {
          id: "cloud_only",
          type: "item",
          title: "仅云端书签",
          url: "https://example.invalid/cloud-only",
          iconType: "auto",
          updatedAt: Date.now(),
          updatedBy: "cloud_device",
        },
      ];
      cloud.groups = [{ id: "grp_all", name: "全部", order: -1, updatedAt: Date.now(), updatedBy: "cloud_device" }];
      cloud.placements = [
        {
          nodeId: "cloud_only",
          parentKind: "group",
          parentId: "grp_all",
          index: 0,
          updatedAt: Date.now(),
          updatedBy: "cloud_device",
        },
      ];
      cloud.revision = remote.revision + 1;
      cloud.writtenAt = Date.now();
      cloud.contentHash = hashSyncDocument(cloud);
      const cloudPush = await httpPushState({ baseUrl, token }, cloud, { ifMatch: remote.etag });
      assert.equal(cloudPush.ok, true, `cloud push failed: ${cloudPush.reason} ${cloudPush.error || ""}`);

      const conflict = await engine.pullNow("detect");
      assert.equal(conflict.reason, "doc_conflict");

      // 新页面：只靠存储恢复（占位对象）
      const reloaded = await import(`../src/js/sync_engine.js?remoteReload=${Date.now()}`);
      reloaded.initSyncEngine({
        getData: () => data,
        setData: (n) => {
          data = n;
        },
        saveLocal: async () => null,
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const resolved = await reloaded.resolveDocConflict("remote");
      assert.equal(resolved.ok, true, `remote resolve failed: ${resolved.reason}`);
      assert.equal(resolved.choice, "remote");
      // 本地应被云端内容替换，而不是被空文档清空
      assert.ok(data.nodes.cloud_only, "云端节点应出现在本地");
      assert.equal(
        Object.values(data.nodes).some((n) => n.title === "Initial"),
        false,
        "旧本地书签应被替换",
      );
      assert.equal(reloaded.getSyncStatus().lastError, "");
    } finally {
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sync_engine multi-tab conflict isolation", () => {
  // 回归：两个标签页各有独立引擎实例。一处解决冲突后，另一处若继续用旧 docId
  // 会重新判定冲突并把 need_setup 写回存储。
  it("does not resurrect a resolved conflict from a stale tab", async () => {
    const port = 28000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-multitab-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-multitab."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const result = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) result[key] = structuredClone(store[key]);
            }
            callback(result);
          },
          set(obj, callback) {
            for (const [key, value] of Object.entries(obj)) store[key] = structuredClone(value);
            if (callback) callback();
          },
        },
        sync: {
          get(_k, cb) {
            if (cb) cb({});
          },
          set(_o, cb) {
            if (cb) cb();
          },
        },
      },
    };
    try {
      await waitForHealth(baseUrl, token);
      // 标签页 A
      const tabA = await import(`../src/js/sync_engine.js?tabA=${Date.now()}`);
      let data = baseData(baseUrl, token);
      _setDeviceIdForTests("dev_multitab");
      tabA.initSyncEngine({
        getData: () => data,
        setData: (n) => {
          data = n;
        },
        saveLocal: async () => null,
      });
      assert.equal((await tabA.pushNow("init")).ok, true);

      const remote = await httpPullState({ baseUrl, token });
      const cloud = structuredClone(remote.doc);
      cloud.docId = "doc_multitab_cloud";
      cloud.deviceId = "cloud";
      cloud.revision = remote.revision + 1;
      cloud.writtenAt = Date.now();
      cloud.contentHash = hashSyncDocument(cloud);
      assert.equal((await httpPushState({ baseUrl, token }, cloud, { ifMatch: remote.etag })).ok, true);
      assert.equal((await tabA.pullNow("detect")).reason, "doc_conflict");

      // 标签页 B：从存储加载，看到同一个冲突
      const tabB = await import(`../src/js/sync_engine.js?tabB=${Date.now()}`);
      tabB.initSyncEngine({
        getData: () => data,
        setData: (n) => {
          data = n;
        },
        saveLocal: async () => null,
      });
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.equal(tabB.getSyncStatus().hasConflict, true);

      // A 解决冲突
      const resolved = await tabA.resolveDocConflict("merge");
      assert.equal(resolved.ok, true, `resolve failed: ${resolved.reason}`);
      assert.equal(store.homepage_sync_state.status, "idle");

      // B 再次同步：必须先采纳存储里的新 docId，不能把冲突写回去
      await tabB.pushNow("stale-tab");
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(store.homepage_sync_state.status, "idle", "旧标签页不应恢复已解决的冲突");
      assert.notEqual(store.homepage_sync_state.lastError, "doc_conflict");
    } finally {
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sync_engine 412 retry", () => {
  // 关键回归（26.2.3）：412 重试必须采纳服务端新 etag，且推送合并后的最新本地快照。
  // 修复前：重试仍带旧 If-Match 必然再 412 直至耗尽（P1）；
  // 只修 etag 时：重试推的是合并前快照，会把并发方刚合并进来的变更从服务端抹掉（P2）。
  it("adopts the fresh etag from 412 and pushes the merged snapshot on retry", async () => {
    const port = 29000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-412-retry-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-412-retry."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const originalFetch = globalThis.fetch;

    try {
      await waitForHealth(baseUrl, token);
      // 独立模块实例：避免其它用例在模块级 _status 里留下的 docId 干扰
      const engine = await import(`../src/js/sync_engine.js?retry412=${Date.now()}`);
      let data = baseData(baseUrl, token);
      _setDeviceIdForTests("dev_retry_local");
      engine.initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
      });

      const initial = await engine.pushNow("initial");
      assert.equal(initial.ok, true);
      const baseline = await httpPullState({ baseUrl, token });
      assert.equal(baseline.ok, true);

      // 基线之后本机改 n1 标题（与并发方新增的节点互不重叠，便于分别断言）
      const localEditAt = (baseline.doc.writtenAt || 0) + 100;
      data.nodes.n1.title = "Local edit after push";
      data.nodes.n1.updatedAt = localEditAt;
      data.nodes.n1.titleUpdatedAt = localEditAt;
      data.nodes.n1.updatedBy = "dev_retry_local";
      data.lastUpdated = localEditAt;

      const enginePuts = [];
      let injectedConcurrentWrite = false;
      globalThis.fetch = async (input, options = {}) => {
        const requestUrl = String(input);
        if (requestUrl !== `${baseUrl}/v1/sync/state`) return originalFetch(input, options);
        if (options.method === "PUT") {
          const headers = options.headers || {};
          if (!injectedConcurrentWrite) {
            // 引擎第一个 PUT 到达前，并发设备 B 在同一文档上新增节点 n_peer_added
            injectedConcurrentWrite = true;
            const concurrent = structuredClone(baseline.doc);
            concurrent.deviceId = "dev_b_concurrent";
            concurrent.writtenAt = (concurrent.writtenAt || 0) + 50;
            const peerAt = concurrent.writtenAt;
            concurrent.nodes.push({
              id: "n_peer_added",
              type: "item",
              title: "From peer",
              url: "https://peer.test/",
              iconType: "auto",
              updatedAt: peerAt,
              updatedBy: "dev_b_concurrent",
            });
            concurrent.placements.push({
              nodeId: "n_peer_added",
              parentKind: "group",
              parentId: concurrent.groups[0].id,
              index: concurrent.placements.length,
              updatedAt: peerAt,
              updatedBy: "dev_b_concurrent",
            });
            concurrent.contentHash = hashSyncDocument(concurrent);
            const competing = await originalFetch(requestUrl, {
              method: "PUT",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
                "If-Match": baseline.etag,
              },
              body: JSON.stringify(concurrent),
            });
            assert.equal(competing.status, 200);
            const competingBody = await competing.json();
            // 引擎的这个 PUT 带着 rev1 的旧 etag，转发后必然 412
            const staleResponse = await originalFetch(input, options);
            assert.equal(staleResponse.status, 412);
            enginePuts.push({ first: true, ifMatch: headers["If-Match"], freshEtag: competingBody.etag });
            return staleResponse;
          }
          enginePuts.push({
            first: false,
            ifMatch: headers["If-Match"],
            idempotencyKey: headers["Idempotency-Key"],
            body: JSON.parse(options.body),
          });
        }
        return originalFetch(input, options);
      };

      const retried = await engine.pushNow("after_local_edit");
      // 断言①：412 后重试成功，而不是三次耗尽落 outbox
      assert.equal(retried.ok, true, `push failed: ${JSON.stringify(retried)}`);
      assert.equal(retried.revision, 3);
      assert.equal(enginePuts.length, 2);
      // 断言②：重试 PUT 携带 412 响应里的新 etag（P1）
      assert.equal(enginePuts[1].ifMatch, enginePuts[0].freshEtag);
      // 断言②补充：幂等键为稳定键 docId:revision:deviceId，不再含时间戳
      assert.equal(enginePuts[1].idempotencyKey, `${enginePuts[1].body.docId}:3:dev_retry_local`);
      // 断言③：服务端最终文档同时含本机标题修改与并发方新增节点（P2：推的是合并后快照）
      const finalState = await httpPullState({ baseUrl, token });
      assert.equal(finalState.ok, true);
      const finalN1 = finalState.doc.nodes.find((n) => n.id === "n1");
      const finalPeer = finalState.doc.nodes.find((n) => n.id === "n_peer_added");
      assert.equal(finalN1.title, "Local edit after push");
      assert.ok(finalPeer, "重试推送必须保留并发方新增的节点");
    } finally {
      globalThis.fetch = originalFetch;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sync_engine no-op push", () => {
  // 回归：内容没变也写新 revision，多设备会「拉取→落盘→再推送」互相推高版本号，
  // 导致每次打开页面其它设备都判「有较新数据」，提示与流量被放大。
  it("skips the write when local content already equals remote, and pushes after a real change", async () => {
    const port = 28000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-noop-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-noop."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const result = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) result[key] = structuredClone(store[key]);
            }
            callback(result);
          },
          set(obj, callback) {
            for (const [key, value] of Object.entries(obj)) store[key] = structuredClone(value);
            if (callback) callback();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };

    try {
      await waitForHealth(baseUrl, token);
      let data = baseData(baseUrl, token);
      const merged = [];
      _setDeviceIdForTests("dev_noop");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
        onMerged: async (_next, stats) => merged.push(stats),
      });

      const first = await pushNow("initial");
      assert.equal(first.ok, true);
      const afterFirst = await httpPullState({ baseUrl, token });
      assert.equal(afterFirst.ok, true);

      // 没做任何修改 → 不应再写新版本
      const second = await pushNow("unchanged");
      assert.equal(second.ok, true);
      assert.equal(second.skipped, true);
      const afterSecond = await httpPullState({ baseUrl, token });
      assert.equal(afterSecond.revision, afterFirst.revision);

      // 真的改了内容 → 必须推上去
      data.nodes.n1.title = "Changed locally";
      data.nodes.n1.updatedAt = 9;
      data.nodes.n1.titleUpdatedAt = 9;
      const third = await pushNow("changed");
      assert.equal(third.ok, true);
      assert.notEqual(third.skipped, true);
      const afterThird = await httpPullState({ baseUrl, token });
      assert.equal(afterThird.revision, afterSecond.revision + 1);
      assert.equal(afterThird.doc.nodes[0].title, "Changed locally");

      // 版本号没变时的轮询必须直接返回，不能走 merge（否则会触发整页 render 与壁纸重刷）
      const mergedBefore = merged.length;
      const poll = await pullNow("interval");
      assert.equal(poll.unchanged, true);
      assert.equal(merged.length, mergedBefore);
    } finally {
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sync_engine outbox hygiene", () => {
  // 回归：早期走 storage.sync 时留下的队列项永远发不出去，
  // 但 attempts 已到上限，会让提示条永久显示「自动重试已停止」。
  it("ignores queue items left behind by an abandoned transport target", async () => {
    const store = {
      homepage_sync_outbox: [
        { targetKey: "storage.sync|homepage", attempts: 12, payload: { a: 1 }, lastError: "Failed to fetch" },
        { targetKey: "http-server|homepage", attempts: 0, payload: { a: 2 }, lastError: "" },
      ],
    };
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) out[key] = structuredClone(store[key]);
            }
            callback(out);
          },
          set(obj, callback) {
            for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            callback?.();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };
    try {
      const list = await getOutboxSummary();
      assert.equal(list.length, 1);
      assert.equal(list[0].targetKey, "http-server|homepage");
    } finally {
      delete globalThis.chrome;
    }
  });
});

describe("sync_engine stale snapshot protection", () => {
  // 回归：同机多标签/多浏览器共享数据。某个实例的 revision 记账已经跟上，
  // 但内存里的 data 还是旧的（storage 监听是防抖的），此时直接推会把旧快照写上去，
  // 覆盖别处刚做的修改——表现为「在一个浏览器改了，过一会儿被另一个改回去」。
  it("merges remote content before pushing even when the revision counter looks current", async () => {
    const port = 29000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-stale-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-stale."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) out[key] = structuredClone(store[key]);
            }
            callback(out);
          },
          set(obj, callback) {
            for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            callback?.();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };

    try {
      await waitForHealth(baseUrl, token);
      let data = baseData(baseUrl, token);
      _setDeviceIdForTests("dev_stale");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
      });

      // 本机先建立基线
      const first = await pushNow("initial");
      assert.equal(first.ok, true);

      // 另一台设备改了标题并推送
      const remote1 = await httpPullState({ baseUrl, token });
      const peerDoc = structuredClone(remote1.doc);
      peerDoc.deviceId = "dev_peer";
      peerDoc.nodes[0].title = "Written by peer";
      peerDoc.nodes[0].titleUpdatedAt = 50;
      peerDoc.nodes[0].updatedAt = 50;
      peerDoc.nodes[0].updatedBy = "dev_peer";
      peerDoc.writtenAt = 50;
      peerDoc.contentHash = hashSyncDocument(peerDoc);
      const peerWrite = await httpPushState({ baseUrl, token }, peerDoc, { ifMatch: remote1.etag });
      assert.equal(peerWrite.ok, true);
      const afterPeer = await httpPullState({ baseUrl, token });

      // 模拟「记账已跟上、但内存数据还是旧的」：本地 title 仍是 Initial，
      // 而状态里的 revision / etag 已经指向对方那一版。
      store.homepage_sync_state = {
        ...(store.homepage_sync_state || {}),
        lastRemoteRevision: afterPeer.revision,
        lastRemoteEtag: afterPeer.etag,
        status: "idle",
      };

      const pushed = await pushNow("stale");
      assert.equal(pushed.ok, true);

      const final = await httpPullState({ baseUrl, token });
      assert.equal(final.doc.nodes[0].title, "Written by peer", "旧快照不能覆盖别处的新修改");
    } finally {
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sync_engine multi-tab pull", () => {
  // 回归：同浏览器多个标签共享 sync_state。A 标签拉到新版本后把 lastRemoteRevision 写成新值，
  // B 标签读到它就以为自己也最新了，而 B 内存里的 data 还停在旧版本 —— 于是永远不合并，
  // 界面一直显示旧设置，看起来就是「每次同步都以为对方最新」。
  it("still merges when the shared revision looks current but local data is older", async () => {
    const port = 30000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-multitab-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-multitab."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) out[key] = structuredClone(store[key]);
            }
            callback(out);
          },
          set(obj, callback) {
            for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            callback?.();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };

    try {
      await waitForHealth(baseUrl, token);
      let data = baseData(baseUrl, token);
      _setDeviceIdForTests("dev_tab_b");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
      });

      const first = await pushNow("initial");
      assert.equal(first.ok, true);
      assert.equal(Number(data._syncMeta?.revision), 1, "推送后本地应记下自己所处的版本");

      // 另一台设备推送新标题
      const remote1 = await httpPullState({ baseUrl, token });
      const peerDoc = structuredClone(remote1.doc);
      peerDoc.deviceId = "dev_peer";
      peerDoc.nodes[0].title = "Written by peer";
      peerDoc.nodes[0].titleUpdatedAt = 50;
      peerDoc.nodes[0].updatedAt = 50;
      peerDoc.nodes[0].updatedBy = "dev_peer";
      peerDoc.writtenAt = 50;
      peerDoc.contentHash = hashSyncDocument(peerDoc);
      const peerWrite = await httpPushState({ baseUrl, token }, peerDoc, { ifMatch: remote1.etag });
      assert.equal(peerWrite.ok, true);
      const afterPeer = await httpPullState({ baseUrl, token });

      // 模拟「另一个标签已经拉到这一版」：共享状态里的 lastRemoteRevision 被推到了新版本，
      // 但本标签内存里的 data 仍停在 revision 1。
      store.homepage_sync_state = {
        ...(store.homepage_sync_state || {}),
        lastRemoteRevision: afterPeer.revision,
        lastRemoteEtag: afterPeer.etag,
        status: "idle",
      };
      assert.equal(Number(data._syncMeta?.revision), 1);

      const pulled = await pullNow("interval");
      assert.notEqual(pulled.unchanged, true, "本地数据还是旧的，不能判定为「无变化」");
      assert.equal(data.nodes.n1.title, "Written by peer");
      assert.equal(Number(data._syncMeta?.revision), afterPeer.revision);
    } finally {
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sync_engine convergence after pull", () => {
  // 回归：合并后本地赢了某个字段（本地时钟更新），若只拉不推，服务端永远留旧值，
  // 两端内容长期不一致 —— 背景/设置「一会儿这样一会儿那样」就是这么卡的。
  it("reports needPush when the merged local content still differs from remote", async () => {
    const port = 31000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-converge-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-converge."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys])
              if (key in store) out[key] = structuredClone(store[key]);
            callback(out);
          },
          set(obj, callback) {
            for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            callback?.();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };

    try {
      await waitForHealth(baseUrl, token);
      let data = baseData(baseUrl, token);
      // 本地标题时钟更新
      data.nodes.n1.title = "Local newer";
      data.nodes.n1.titleUpdatedAt = 500;
      data.nodes.n1.updatedAt = 500;
      _setDeviceIdForTests("dev_local");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
      });

      const first = await pushNow("initial");
      assert.equal(first.ok, true);

      // 另一台设备推了一版更旧的标题（时钟更小）
      const remote1 = await httpPullState({ baseUrl, token });
      const peerDoc = structuredClone(remote1.doc);
      peerDoc.deviceId = "dev_peer";
      peerDoc.nodes[0].title = "Peer older";
      peerDoc.nodes[0].titleUpdatedAt = 10;
      peerDoc.nodes[0].updatedAt = 10;
      peerDoc.nodes[0].updatedBy = "dev_peer";
      peerDoc.writtenAt = 600;
      peerDoc.contentHash = hashSyncDocument(peerDoc);
      const peerWrite = await httpPushState({ baseUrl, token }, peerDoc, { ifMatch: remote1.etag });
      assert.equal(peerWrite.ok, true);

      const pulled = await pullNow("interval");
      assert.equal(pulled.needPush, true, "本地赢了就必须提示需要推送");
      assert.equal(data.nodes.n1.title, "Local newer");

      const pushed = await pushNow("converge");
      assert.equal(pushed.ok, true);
      const final = await httpPullState({ baseUrl, token });
      assert.equal(final.doc.nodes[0].title, "Local newer", "推上去之后服务端应与本地一致");
    } finally {
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("short-circuits pullNow when legacy remoteDoc only differs in node/object key ordering", async () => {
    const port = 33000 + (process.pid % 2000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-legacy-order-token";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-legacy-order."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, callback) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys])
              if (key in store) out[key] = structuredClone(store[key]);
            callback(out);
          },
          set(obj, callback) {
            for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            callback?.();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };

    try {
      await waitForHealth(baseUrl, token);
      let data = {
        schemaVersion: 2,
        settings: { syncEnabled: true, syncServerUrl: baseUrl, syncServerToken: token, syncInterval: "off" },
        groups: [
          {
            id: "grp_all",
            name: "全部",
            order: -1,
            nodes: ["itm_178740"],
            updatedAt: 200,
            updatedBy: "dev_legacy",
            systemAllGroup: true,
          },
        ],
        nodes: {
          itm_178602: {
            id: "itm_178602",
            type: "item",
            title: "Deleted",
            url: "https://deleted.test/",
            iconType: "auto",
            updatedAt: 100,
            deletedAt: 100,
            updatedBy: "dev_legacy",
          },
          itm_178740: {
            id: "itm_178740",
            type: "item",
            title: "Live",
            url: "https://live.test/",
            iconType: "auto",
            updatedAt: 200,
            updatedBy: "dev_legacy",
          },
        },
        backups: [],
        lastUpdated: 200,
      };

      const legacyDoc = toSyncDocument(data, {
        deviceId: "dev_legacy",
        docId: "doc_legacy_order",
        revision: 1,
        writtenAt: 500,
      });
      // 模拟旧客户端上传的未排序 nodes 与倒序 settings 键
      legacyDoc.nodes = [...legacyDoc.nodes].reverse();
      legacyDoc.settings = Object.fromEntries(Object.entries(legacyDoc.settings).reverse());
      legacyDoc.contentHash = hashSyncDocument(legacyDoc);

      assert.equal(isContentEqualToRemote(data, legacyDoc, "doc_legacy_order"), true);

      const writeRes = await httpPushState({ baseUrl, token }, legacyDoc);
      assert.equal(writeRes.ok, true);

      store.homepage_sync_state = { docId: "doc_legacy_order", lastRemoteRevision: 0 };
      let saveLocalCalls = 0;
      let onMergedCalls = 0;
      _setDeviceIdForTests("dev_local");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => {
          saveLocalCalls += 1;
          return null;
        },
        onMerged: async () => {
          onMergedCalls += 1;
        },
      });

      await ensureDevicePairing();
      saveLocalCalls = 0;
      onMergedCalls = 0;

      const pulled = await pullNow("interval");
      assert.equal(pulled.ok, true);
      assert.equal(pulled.unchanged, true);
      assert.equal(pulled.merged, false);
      assert.equal(saveLocalCalls, 0);
      assert.equal(onMergedCalls, 0);

      // 校验 finite tombstoneTtlMs 下 isContentEqualToRemote 对过期墓碑一视同仁
      const ttl = 30 * 24 * 60 * 60 * 1000;
      const expiredData = structuredClone(data);
      const docWithExpired = toSyncDocument(expiredData, {
        deviceId: "dev_legacy",
        docId: "doc_ttl",
        revision: 2,
        writtenAt: 500,
      });
      delete expiredData.nodes.itm_178602;
      assert.equal(
        isContentEqualToRemote(expiredData, docWithExpired, "doc_ttl", { now: 100 + ttl + 1000, tombstoneTtlMs: ttl }),
        true,
      );

      // 校验 pushNow 写入 _syncMeta.lastWriteSource = "sync_meta"
      data.nodes.n_added = {
        id: "n_added",
        type: "item",
        title: "Added",
        url: "https://added.test/",
        iconType: "auto",
        updatedAt: 600,
        updatedBy: "dev_local",
      };
      data.groups[0].nodes.push("n_added");
      const pushed = await pushNow("manual");
      assert.equal(pushed.ok, true);
      assert.equal(data._syncMeta.lastWriteSource, "sync_meta");
    } finally {
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("dedupes startSyncInterval and visibilitychange pulls across tabs via shared lastPullAt", async () => {
    const port = 33500 + (process.pid % 1500);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-cross-tab-pull";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-tab-dedupe."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });

    const realDocument = globalThis.document;
    const realFetch = globalThis.fetch;
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const listeners = {};
    let intervalFn = null;
    const store = {
      homepage_sync_state: {
        docId: "doc_dedupe",
        lastPullAt: Date.now(),
        lastRemoteRevision: 0,
        status: "idle",
      },
    };
    let pullRequests = 0;

    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, cb) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) out[key] = structuredClone(store[key]);
            }
            cb(out);
          },
          set(obj, cb) {
            for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            cb?.();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };
    globalThis.document = {
      visibilityState: "visible",
      addEventListener(type, fn) {
        listeners[type] = fn;
      },
    };
    globalThis.setInterval = (fn) => {
      intervalFn = fn;
      return 12345;
    };
    globalThis.clearInterval = () => {
      intervalFn = null;
    };
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/v1/sync/state") && (!init?.method || init.method === "GET")) {
        pullRequests += 1;
      }
      return realFetch(url, init);
    };

    try {
      await waitForHealth(baseUrl, token);
      let data = baseData(baseUrl, token);
      data.settings.syncInterval = "1m";
      _setDeviceIdForTests("dev_dedupe");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
      });

      startSyncInterval();
      assert.equal(typeof intervalFn, "function");

      // 另一标签页刚刚拉取过（lastPullAt 很新）：定时轮询和切回标签页都必须直接跳过
      store.homepage_sync_state.lastPullAt = Date.now();
      await intervalFn();
      listeners.visibilitychange?.();
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(pullRequests, 0, "共享 lastPullAt 在冷却窗内时不得重复拉取远端");
    } finally {
      stopSyncInterval();
      globalThis.document = realDocument;
      globalThis.fetch = realFetch;
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("handles device_retired and 401 on confirmRemoteRevision by tripping circuit breaker or dropping stale secret", async () => {
    const port = 33800 + (process.pid % 1500);
    const baseUrl = `http://127.0.0.1:${port}`;
    const token = "sync-engine-confirm-fuse";
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-confirm-fuse."));
    const child = spawn(process.execPath, [path.join(root, "scripts", "sync-server.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        TOKEN: token,
        DATA_FILE: path.join(tempDir, "state.json"),
      },
      stdio: "ignore",
    });

    const realFetch = globalThis.fetch;
    let confirmMode = "retired";
    const store = {};
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, cb) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) out[key] = structuredClone(store[key]);
            }
            cb(out);
          },
          set(obj, cb) {
            for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            cb?.();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/v1/sync/confirm")) {
        if (confirmMode === "retired") {
          return new Response(JSON.stringify({ error: "device_retired" }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return realFetch(url, init);
    };

    try {
      await waitForHealth(baseUrl, token);
      let data = baseData(baseUrl, token);
      _setDeviceIdForTests("dev_confirm_fuse");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
      });

      // 1. confirm 返回 403 device_retired 时应熔断状态为 device_retired
      const push1 = await pushNow("confirm_retired_test");
      assert.equal(push1.ok, true);
      assert.equal(getSyncStatus().status, "device_retired");

      // 2. confirm 返回 401 且本地带已配对的 deviceSecret 时应清理陈旧设备凭据
      confirmMode = "unauthorized";
      assert.ok(data.settings.syncDeviceSecret, "push1 自动配对后应已写入真实 deviceSecret");
      data.nodes.n_second = {
        id: "n_second",
        type: "item",
        title: "Second",
        url: "https://second.test/",
        iconType: "auto",
        updatedAt: 500,
        updatedBy: "dev_confirm_fuse",
      };
      data.groups[0].nodes.push("n_second");
      const push2 = await pushNow("confirm_unauth_test");
      assert.equal(push2.ok, true);
      assert.equal(data.settings.syncDeviceSecret, undefined);
      assert.equal(data.settings.syncDeviceSecretUrl, undefined);
    } finally {
      globalThis.fetch = realFetch;
      delete globalThis.chrome;
      _setDeviceIdForTests("");
      await stopServer(child);
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("short-circuits pushNow after 412 merge when converged and stops cleanly on 412 doc_conflict", async () => {
    const baseUrl = "https://sync-mock.example";
    const token = "mock-token";
    const store = {};
    const realFetch = globalThis.fetch;
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, cb) {
            const out = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) out[key] = structuredClone(store[key]);
            }
            cb(out);
          },
          set(obj, cb) {
            for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            cb?.();
          },
        },
        sync: { get: (_k, cb) => cb?.({}), set: (_o, cb) => cb?.() },
      },
    };

    const olderRemoteData = baseData(baseUrl, token);
    olderRemoteData.nodes.n1.title = "OldServer";
    olderRemoteData.nodes.n1.titleUpdatedAt = 50;
    olderRemoteData.nodes.n1.urlUpdatedAt = 50;
    olderRemoteData.nodes.n1.updatedAt = 50;
    const remoteRev1 = toSyncDocument(olderRemoteData, {
      deviceId: "dev_other",
      docId: "doc_shared_412",
      revision: 1,
      writtenAt: 100,
    });
    remoteRev1.contentHash = hashSyncDocument(remoteRev1);

    const convergedData = baseData(baseUrl, token);
    convergedData.settings.syncDeviceSecret = "paired_secret";
    convergedData.settings.syncDeviceSecretUrl = baseUrl;
    convergedData.nodes.n1.title = "ConvergedTitle";
    convergedData.nodes.n1.titleUpdatedAt = 300;
    convergedData.nodes.n1.urlUpdatedAt = 300;
    convergedData.nodes.n1.updatedAt = 300;
    convergedData.nodes.n1.updatedBy = "dev_other";
    const remoteRev2 = toSyncDocument(convergedData, {
      deviceId: "dev_other",
      docId: "doc_shared_412",
      revision: 2,
      writtenAt: 350,
    });
    remoteRev2.contentHash = hashSyncDocument(remoteRev2);

    const foreignDoc = toSyncDocument(convergedData, {
      deviceId: "dev_foreign",
      docId: "doc_foreign_other",
      revision: 9,
      writtenAt: 400,
    });
    foreignDoc.contentHash = hashSyncDocument(foreignDoc);

    let pushCount = 0;
    let mode = "converge";
    globalThis.fetch = async (url, init) => {
      const target = String(url);
      if (target.endsWith("/v1/sync/confirm")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (target.endsWith("/v1/sync/state") && init?.method === "GET") {
        return new Response(JSON.stringify({ revision: 1, doc: remoteRev1 }), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: '"etag-1"' },
        });
      }
      if (target.endsWith("/v1/sync/state") && init?.method === "PUT") {
        pushCount += 1;
        const body = mode === "converge" ? { revision: 2, doc: remoteRev2 } : { revision: 9, doc: foreignDoc };
        return new Response(JSON.stringify(body), {
          status: 412,
          headers: { "Content-Type": "application/json", ETag: `"etag-${body.revision}"` },
        });
      }
      return new Response("not found", { status: 404 });
    };

    try {
      let data = baseData(baseUrl, token);
      data.settings.syncDeviceSecret = "paired_secret";
      data.settings.syncDeviceSecretUrl = baseUrl;
      data.nodes.n1.title = "LocalTitle";
      data.nodes.n1.titleUpdatedAt = 200;
      data.nodes.n1.urlUpdatedAt = 200;
      data.nodes.n1.updatedAt = 200;
      data._syncMeta = { docId: "doc_shared_412", revision: 1 };
      store.homepage_sync_state = { docId: "doc_shared_412", lastRemoteRevision: 1, status: "idle", lastError: "" };

      _setDeviceIdForTests("dev_local_412");
      initSyncEngine({
        getData: () => data,
        setData: (next) => {
          data = next;
        },
        saveLocal: async () => null,
      });

      const res1 = await pushNow("412_converge_test");
      assert.equal(res1.ok, true, `pushNow returned: ${JSON.stringify(res1)}`);
      assert.equal(res1.skipped, true);
      assert.equal(res1.reason, "unchanged");
      assert.equal(pushCount, 1, "412 合并后若与远端一致，不得再发多余的 PUT 推高 revision");
      assert.equal(data.nodes.n1.title, "ConvergedTitle");
      assert.equal(getSyncStatus().status, "idle");

      // 场景 2：412 返回不同 docId 时立即进入 doc_conflict 而不是覆盖状态或入 outbox
      mode = "conflict";
      data.nodes.n1.title = "AnotherEdit";
      data.nodes.n1.titleUpdatedAt = 500;
      data.nodes.n1.updatedAt = 500;
      const res2 = await pushNow("412_conflict_test");
      assert.equal(res2.ok, false);
      assert.equal(res2.reason, "doc_conflict");
      assert.equal(getSyncStatus().status, "need_setup");
      assert.equal(getSyncStatus().lastError, "doc_conflict");
      const outbox = await getOutboxSummary();
      assert.equal(outbox.length, 0);
    } finally {
      globalThis.fetch = realFetch;
      delete globalThis.chrome;
      _setDeviceIdForTests("");
    }
  });
});
