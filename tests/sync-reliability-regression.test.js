import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { defaultData, loadDataFromArea, saveData } from "../src/js/storage.js";
import { decryptSyncDocument, encryptSyncDocument } from "../src/js/sync_crypto.js";
import { httpPullState, httpPushState } from "../src/js/sync_http_transport.js";
import { _setDeviceIdForTests } from "../src/js/sync_ids.js";
import { SYNC_E2EE_ROTATION_KEY, SYNC_STATE_KEY } from "../src/js/sync_policy.js";
import { hashSyncDocument, toSyncDocument } from "../src/js/sync_projection.js";
import { startSyncServer, stopSyncServer } from "./helpers/sync-server.js";

const originals = new Map(
  ["chrome", "fetch", "window", "document", "navigator"].map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]),
);
const realFetch = globalThis.fetch;
const engines = [];
let moduleSequence = 0;

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

function addNode(data, id, timestamp = 300) {
  data.nodes[id] = {
    id,
    type: "item",
    title: id,
    url: "https://" + id.replaceAll("_", "-") + ".invalid/",
    iconType: "letter",
    updatedAt: timestamp,
    titleUpdatedAt: timestamp,
    urlUpdatedAt: timestamp,
    updatedBy: "dev_peer",
  };
  data.groups[0].nodes.push(id);
}

function makeData(baseUrl = "https://sync-regression.invalid") {
  const data = defaultData();
  Object.assign(data.settings, {
    syncEnabled: true,
    syncInterval: "off",
    syncServerUrl: baseUrl,
    syncServerToken: "",
  });
  addNode(data, "n1", 100);
  data.lastUpdated = 100;
  data.groups[0].updatedAt = 100;
  data._syncMeta = { docId: "doc_regression" };
  return data;
}

function installStorage(data, extra = {}) {
  const store = {
    homepage_data: structuredClone(data),
    [SYNC_STATE_KEY]: { docId: "doc_regression", status: "idle", lastRemoteRevision: 1 },
    ...structuredClone(extra),
  };
  const area = {
    get(keys, callback) {
      const result = {};
      const names = keys == null ? Object.keys(store) : Array.isArray(keys) ? keys : [keys];
      for (const name of names) {
        if (Object.hasOwn(store, name)) result[name] = structuredClone(store[name]);
      }
      callback?.(result);
    },
    set(values, callback) {
      Object.assign(store, structuredClone(values));
      callback?.();
    },
  };
  setGlobal("chrome", { runtime: {}, storage: { local: area } });
  return { store, area };
}

async function createEngine(data, save = (next, options) => saveData(next, false, options)) {
  const engine = await import("../src/js/sync_engine.js?reliability=" + ++moduleSequence);
  let current = data;
  _setDeviceIdForTests("dev_regression");
  engine.initSyncEngine({
    getData: () => current,
    setData: (next) => {
      current = next;
    },
    saveLocal: save,
  });
  engines.push(engine);
  await engine.reloadSyncState();
  return { engine, getData: () => current };
}

function makeRemote(data, revision = 2) {
  return toSyncDocument(data, {
    docId: "doc_regression",
    deviceId: "dev_peer",
    revision,
    writtenAt: 200,
  });
}

function remoteResponse(doc) {
  return new Response(JSON.stringify({ doc, revision: doc.revision, epoch: 0 }), {
    status: 200,
    headers: { "Content-Type": "application/json", ETag: '"r' + doc.revision + '"', "X-Sync-Epoch": "0" },
  });
}

function installRemote(initialDocument) {
  let document = structuredClone(initialDocument);
  const writes = [];
  let loseResponse = false;
  setGlobal("fetch", async (url, options = {}) => {
    if (String(url).endsWith("/v1/sync/state") && options.method === "GET") {
      return document ? remoteResponse(document) : new Response("{}", { status: 404 });
    }
    if (String(url).endsWith("/v1/sync/state") && options.method === "PUT") {
      document = JSON.parse(options.body);
      writes.push(structuredClone(document));
      if (loseResponse) throw new TypeError("模拟服务端提交后响应丢失");
      return new Response(JSON.stringify({ ok: true, revision: document.revision }), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: '"r' + document.revision + '"' },
      });
    }
    return new Response('{"ok":true}', { status: 200 });
  });
  return {
    writes,
    getDocument: () => document,
    loseNextResponse: () => {
      loseResponse = true;
    },
  };
}

async function waitFor(predicate) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("等待回归条件超时");
}

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.cancelOutboxRetry();
    engine.cancelScheduledPush();
    engine.stopSyncInterval();
  }
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
  _setDeviceIdForTests("");
});

describe("同步并发提交回归", () => {
  it("真实服务器在预合并后新增书签时，412 重试保留双方数据", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "homepage-sync-regression-"));
    const server = await startSyncServer({ dataFile: path.join(temp, "state.json"), token: "" });
    const config = { baseUrl: server.baseUrl, token: "" };
    try {
      const remoteData = makeData(server.baseUrl);
      Object.assign(remoteData.nodes.n1, { title: "远端修改", updatedAt: 200, titleUpdatedAt: 200 });
      assert.equal((await httpPushState(config, makeRemote(remoteData, 1))).ok, true);
      const baseline = await httpPullState(config);
      const local = makeData(server.baseUrl);
      addNode(local, "n_local");
      installStorage(local);
      let injected = false;
      const { engine } = await createEngine(local, async (next, options) => {
        if (!injected) {
          injected = true;
          const concurrent = structuredClone(baseline.doc);
          concurrent.nodes.push({
            id: "n_peer",
            type: "item",
            title: "并发新增",
            url: "https://peer.invalid/",
            updatedAt: 400,
            updatedBy: "dev_peer",
          });
          concurrent.placements.push({
            nodeId: "n_peer",
            parentKind: "group",
            parentId: concurrent.groups[0].id,
            index: 1,
            updatedAt: 400,
            updatedBy: "dev_peer",
          });
          concurrent.contentHash = hashSyncDocument(concurrent);
          assert.equal((await httpPushState(config, concurrent, { ifMatch: baseline.etag })).ok, true);
        }
        return saveData(next, false, options);
      });
      let preconditionFailures = 0;
      setGlobal("fetch", async (url, options) => {
        const result = await realFetch(url, options);
        if (options?.method === "PUT" && result.status === 412) preconditionFailures += 1;
        return result;
      });
      assert.equal((await engine.pushNow("concurrent_remote")).ok, true);
      const final = await httpPullState(config);
      assert.equal(preconditionFailures, 1);
      assert.deepEqual(final.doc.nodes.map((node) => node.id).sort(), ["n1", "n_local", "n_peer"]);
    } finally {
      await stopSyncServer(server.child);
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("同步读取期间另一标签页完成保存，合并提交仍保留其书签", async () => {
    const data = makeData();
    const { store } = installStorage(data);
    const live = await loadDataFromArea(false);
    const otherPage = await loadDataFromArea(false);
    const remoteData = makeData();
    Object.assign(remoteData.nodes.n1, { title: "远端修改", updatedAt: 200, titleUpdatedAt: 200 });
    const doc = makeRemote(remoteData);
    const { engine, getData } = await createEngine(live);
    let injected = false;
    setGlobal("fetch", async (url) => {
      if (String(url).endsWith("/v1/sync/state")) {
        if (!injected) {
          injected = true;
          addNode(otherPage, "n_other");
          assert.equal(await saveData(otherPage, false), null);
        }
        return remoteResponse(doc);
      }
      return new Response('{"ok":true}', { status: 200 });
    });
    assert.equal((await engine.pullNow("other_page_save")).ok, true);
    assert.ok(store.homepage_data.nodes.n_other);
    assert.ok(getData().nodes.n_other);
    assert.equal(getData().nodes.n1.title, "远端修改");
  });

  it("合并写入等待期间本页继续编辑，磁盘、内存和后续上传都保留新增", async () => {
    const data = makeData();
    const { store, area } = installStorage(data);
    const live = await loadDataFromArea(false);
    const remoteData = makeData();
    Object.assign(remoteData.nodes.n1, { title: "远端修改", updatedAt: 200, titleUpdatedAt: 200 });
    const remote = installRemote(makeRemote(remoteData));
    let enteredSave;
    const entered = new Promise((resolve) => {
      enteredSave = resolve;
    });
    let releaseSave;
    const release = new Promise((resolve) => {
      releaseSave = resolve;
    });
    const originalSet = area.set;
    let paused = false;
    area.set = (values, callback) => {
      if (values.homepage_data?.nodes.n1.title === "远端修改" && !paused) {
        paused = true;
        enteredSave();
        void release.then(() => originalSet(values, callback));
        return;
      }
      originalSet(values, callback);
    };
    const { engine, getData } = await createEngine(live);
    const pulling = engine.pullNow("edit_during_commit");
    await entered;
    addNode(live, "n_during");
    const saving = saveData(live, false);
    releaseSave();
    assert.equal((await pulling).ok, true);
    assert.equal(await saving, null);
    assert.ok(store.homepage_data.nodes.n_during);
    assert.ok(getData().nodes.n_during);
    assert.equal((await engine.pushNow("after_concurrent_edit")).ok, true);
    assert.ok(remote.getDocument().nodes.some((node) => node.id === "n_during"));
  });
});

describe("加密口令轮换恢复", () => {
  for (const failure of ["return", "throw", "lost_response"]) {
    it(failure + " 后重新创建页面可恢复新口令", async () => {
      const data = makeData();
      Object.assign(data.settings, { syncE2eeEnabled: true, syncE2eePassphrase: "old-regression-passphrase" });
      const { store } = installStorage(data);
      const remote = installRemote(await encryptSyncDocument(makeRemote(data, 1), data.settings.syncE2eePassphrase));
      if (failure === "lost_response") remote.loseNextResponse();
      const { engine, getData } = await createEngine(data, async () => {
        if (failure === "throw") throw new Error("模拟本地存储异常");
        return "模拟本地存储配额失败";
      });
      const result = await engine.rotateE2eePassphrase({
        oldPassphrase: "old-regression-passphrase",
        newPassphrase: "new-regression-passphrase",
      });
      assert.equal(result.ok, false);
      assert.ok(store[SYNC_E2EE_ROTATION_KEY]);
      if (failure !== "lost_response") {
        assert.equal(getData().settings.syncE2eePassphrase, "new-regression-passphrase");
        assert.equal(engine.getSyncStatus().lastError, "e2ee_rotation_pending");
        assert.equal(result.remoteCommitted, true);
      }
      await assert.rejects(() => decryptSyncDocument(remote.getDocument(), "old-regression-passphrase"));
      const resumed = await createEngine(structuredClone(store.homepage_data));
      assert.equal((await resumed.engine.pullNow("resume_rotation")).ok, true);
      assert.equal(resumed.getData().settings.syncE2eePassphrase, "new-regression-passphrase");
      assert.equal(store.homepage_data.settings.syncE2eePassphrase, "new-regression-passphrase");
      assert.equal(store[SYNC_E2EE_ROTATION_KEY], null);
      assert.equal(remote.writes.length, 1);
    });
  }

  it("恢复记录写入失败时在云端提交前停止", async () => {
    const data = makeData();
    Object.assign(data.settings, { syncE2eeEnabled: true, syncE2eePassphrase: "old-passphrase" });
    const { area } = installStorage(data);
    const remote = installRemote(await encryptSyncDocument(makeRemote(data, 1), "old-passphrase"));
    const originalSet = area.set;
    area.set = (values, callback) => {
      if (values[SYNC_E2EE_ROTATION_KEY]) throw new Error("模拟恢复日志写入失败");
      return originalSet(values, callback);
    };
    const { engine } = await createEngine(data);
    const result = await engine.rotateE2eePassphrase({
      oldPassphrase: "old-passphrase",
      newPassphrase: "new-passphrase",
    });
    assert.equal(result.reason, "local_write_failed");
    assert.equal(remote.writes.length, 0);
    await decryptSyncDocument(remote.getDocument(), "old-passphrase");
  });

  it("云端提交前页面中断时恢复旧口令并清理记录", async () => {
    const data = makeData();
    Object.assign(data.settings, { syncE2eeEnabled: true, syncE2eePassphrase: "old-passphrase" });
    const { store } = installStorage(data, {
      [SYNC_E2EE_ROTATION_KEY]: {
        version: 1,
        serverUrl: data.settings.syncServerUrl,
        docId: "doc_regression",
        oldPassphrase: "old-passphrase",
        newPassphrase: "new-passphrase",
        oldEnabled: true,
      },
    });
    const remote = installRemote(await encryptSyncDocument(makeRemote(data, 1), "old-passphrase"));
    const { engine, getData } = await createEngine(data);
    assert.equal((await engine.pullNow("interrupted_before_commit")).ok, true);
    assert.equal(getData().settings.syncE2eePassphrase, "old-passphrase");
    assert.equal(store[SYNC_E2EE_ROTATION_KEY], null);
    assert.equal(remote.writes.length, 0);
  });
});

describe("离线队列独立重试", () => {
  function browserEvents() {
    setGlobal("window", new EventTarget());
    const document = new EventTarget();
    document.visibilityState = "visible";
    setGlobal("document", document);
    setGlobal("navigator", { onLine: true });
  }

  async function queueOffline() {
    const data = makeData();
    const storage = installStorage(data);
    setGlobal("fetch", async () => {
      throw new TypeError("模拟离线");
    });
    const harness = await createEngine(data);
    assert.equal((await harness.engine.pushNow("offline")).ok, false);
    assert.equal(storage.store.homepage_sync_outbox.length, 1);
    return { ...harness, ...storage };
  }

  it("周期同步关闭时按到期时间自动补发", async () => {
    browserEvents();
    const h = await queueOffline();
    const remote = installRemote(null);
    h.store.homepage_sync_outbox[0].nextRetryAtMs = Date.now() + 30;
    await h.engine.reloadSyncState();
    await waitFor(() => h.store.homepage_sync_outbox.length === 0);
    await h.engine.flushOutbox();
    assert.equal(remote.writes.length, 1);
    assert.equal(h.getData().settings.syncInterval, "off");
  });

  it("恢复联网时处理到期队列", async () => {
    browserEvents();
    navigator.onLine = false;
    const h = await queueOffline();
    h.store.homepage_sync_outbox[0].nextRetryAtMs = 0;
    const remote = installRemote(null);
    navigator.onLine = true;
    window.dispatchEvent(new Event("online"));
    await waitFor(() => h.store.homepage_sync_outbox.length === 0);
    await h.engine.flushOutbox();
    assert.equal(remote.writes.length, 1);
  });

  it("页面恢复可见时处理到期队列并遵守退避", async () => {
    browserEvents();
    const h = await queueOffline();
    document.visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    h.store.homepage_sync_outbox[0].nextRetryAtMs = Date.now() + 40;
    const remote = installRemote(null);
    await new Promise((resolve) => setTimeout(resolve, 70));
    assert.equal(remote.writes.length, 0);
    document.visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => h.store.homepage_sync_outbox.length === 0);
    await h.engine.flushOutbox();
    assert.equal(remote.writes.length, 1);
  });

  it("队列重试在本地合并失败时延后重试", async () => {
    browserEvents();
    const h = await queueOffline();
    h.engine.cancelOutboxRetry();
    h.store.homepage_sync_outbox[0].nextRetryAtMs = 0;
    const peer = makeData();
    addNode(peer, "n_peer");
    const remote = installRemote(makeRemote(peer));
    const failed = await createEngine(h.getData(), async () => "disk_full");
    const result = await failed.engine.flushOutbox();
    assert.equal(result.ok, false);
    assert.equal(h.store.homepage_sync_outbox[0].attempts, 2);
    assert.ok(h.store.homepage_sync_outbox[0].nextRetryAtMs > Date.now());
    assert.equal(remote.writes.length, 0);
  });

  it("关闭同步和设备退役时取消已安排的重试", async () => {
    browserEvents();
    const h = await queueOffline();
    const remote = installRemote(null);
    h.store.homepage_sync_outbox[0].nextRetryAtMs = Date.now() + 30;
    await h.engine.reloadSyncState();
    h.getData().settings.syncEnabled = false;
    await h.engine.onSyncEnabledChanged(false);
    await new Promise((resolve) => setTimeout(resolve, 70));
    assert.equal(remote.writes.length, 0);
    h.getData().settings.syncEnabled = true;
    h.store[SYNC_STATE_KEY].status = "device_retired";
    await h.engine.reloadSyncState();
    await new Promise((resolve) => setTimeout(resolve, 70));
    assert.equal(remote.writes.length, 0);
  });

  it("多个页面同时重试时共享写锁并重新检查队列", async () => {
    const locks = new Map();
    setGlobal("navigator", {
      locks: {
        request(name, task) {
          const next = (locks.get(name) || Promise.resolve()).then(task);
          locks.set(
            name,
            next.catch(() => {}),
          );
          return next;
        },
      },
    });
    const h = await queueOffline();
    h.store.homepage_sync_outbox[0].nextRetryAtMs = 0;
    const other = await createEngine(structuredClone(h.getData()));
    const remote = installRemote(null);
    const results = await Promise.all([h.engine.flushOutbox(), other.engine.flushOutbox()]);
    assert.ok(results.every((result) => result.ok));
    assert.equal(remote.writes.length, 1);
    assert.equal(h.store.homepage_sync_outbox.length, 0);
  });
});
