import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createSyncSettingsPanel } from "../src/js/sync-settings-panel.js";
import { html } from "../src/js/ui-utils.js";

const realDocument = globalThis.document;
const realConfirm = globalThis.confirm;

function makeField(initial = "") {
  const listeners = {};
  const classSet = new Set();
  return {
    value: initial,
    checked: false,
    textContent: "",
    disabled: false,
    dataset: {},
    children: [],
    classList: {
      toggle: (name, force) => {
        if (force === undefined) {
          if (classSet.has(name)) classSet.delete(name);
          else classSet.add(name);
        } else if (force) {
          classSet.add(name);
        } else {
          classSet.delete(name);
        }
      },
      contains: (name) => classSet.has(name),
    },
    replaceChildren(...items) {
      this.children = items;
    },
    append(...items) {
      this.children.push(...items);
    },
    appendChild(item) {
      this.children.push(item);
    },
    setAttribute() {},
    removeAttribute() {},
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    click() {
      return listeners.click?.();
    },
  };
}

function setupPanel({
  syncState = { status: "idle", bytesEstimate: 512, budgetLevel: "green" },
  devicesRes,
  healthRes = { ok: true, body: { tombstoneCount: 2, encrypted: true, snapshotCount: 3 } },
  snapshotsRes = {
    ok: true,
    snapshots: [{ id: "snap_001.json", createdAt: Date.now(), bytes: 2048, revision: 12, encrypted: true }],
  },
  restoreRes = { ok: true, restoredFrom: "snap_001.json", revision: 15, epoch: 2, encrypted: true },
  rotateRes = { ok: true },
  resolveConflictImpl = async () => ({ ok: true }),
  pendingConflict = null,
  outbox = [],
  closeModalImpl = null,
} = {}) {
  const fields = new Map();
  const $ = (id) => {
    if (!fields.has(id)) fields.set(id, makeField());
    return fields.get(id);
  };
  const data = {
    settings: {
      syncEnabled: true,
      syncInterval: "5m",
      syncServerUrl: "http://127.0.0.1:8787",
      syncServerToken: "tok",
    },
  };
  const toasts = [];
  const calls = {
    getDevices: [],
    health: [],
    retire: [],
    getSnapshots: [],
    restoreSnapshot: [],
    rotate: [],
    pullNow: [],
    openModal: 0,
    closeModal: 0,
  };
  const panel = createSyncSettingsPanel({
    getData: () => data,
    ui: {
      $,
      html,
      t: (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
      toast: (msg, type = "success") => toasts.push({ msg, type }),
      openModal() {
        calls.openModal += 1;
      },
      closeModal() {
        calls.closeModal += 1;
        if (closeModalImpl) return closeModalImpl();
      },
      runWithButtonState: async (_btn, _label, fn) => fn(),
      render() {},
      persistData: async () => ({ ok: true }),
      processPendingIconFetches() {},
    },
    deps: {
      normalizeSyncInterval: (v) => v || "5m",
      syncBytesBudgetLevel: () => "green",
      estimateSyncProjectionBytes: () => 512,
      getOrCreateDeviceId: async () => "dev_local_12345",
      getSyncStatus: () => syncState,
      getPendingConflict: () => pendingConflict,
      reloadSyncState: async () => syncState,
      getOutboxSummary: async () => outbox,
      buildSyncDiagnosticReport: (options) => ({ schema: "test_diagnostics", pending: options.outbox.length }),
      downloadJsonFile: (name, report) => {
        calls.download = { name, report };
      },
      resolveDocConflict: resolveConflictImpl,
      pullNow: async (reason) => {
        calls.pullNow.push(reason);
        return { ok: true };
      },
      pushNow: async () => ({ ok: true }),
      rotateE2eePassphrase: async (payload) => {
        calls.rotate.push(payload);
        return typeof rotateRes === "function" ? rotateRes(payload) : rotateRes;
      },
      onSyncEnabledChanged: async () => {},
      refreshSyncInterval() {},
      cancelScheduledPush() {},
      httpHealth: async (cfg) => {
        calls.health.push(cfg);
        return healthRes;
      },
      httpPullState: async () => ({ ok: true }),
      httpGetDevices: async (cfg) => {
        calls.getDevices.push(cfg);
        return (
          devicesRes || {
            ok: true,
            revision: 9,
            epoch: 1,
            reclaimCandidates: [],
            devices: [
              { deviceId: "dev_local_12345", deviceName: "本机 Chrome", lastSeenAt: Date.now(), retiredAt: 0 },
              { deviceId: "dev_other_99999", deviceName: "办公 Firefox", lastSeenAt: Date.now(), retiredAt: 0 },
            ],
          }
        );
      },
      httpRetireDevice: async (cfg, payload) => {
        calls.retire.push({ cfg, payload });
        return { ok: true };
      },
      httpGetSnapshots: async (cfg) => {
        calls.getSnapshots.push(cfg);
        return snapshotsRes;
      },
      httpRestoreSnapshot: async (cfg, id) => {
        calls.restoreSnapshot.push({ cfg, id });
        return restoreRes;
      },
      ensureDevicePairing: async () => true,
    },
  });
  return { panel, $, data, toasts, calls };
}

afterEach(() => {
  if (realDocument === undefined) delete globalThis.document;
  else globalThis.document = realDocument;
  if (realConfirm === undefined) delete globalThis.confirm;
  else globalThis.confirm = realConfirm;
});

describe("sync-settings-panel", () => {
  it("显示待上传数量及下次重试并通过按钮导出诊断", async () => {
    const h = setupPanel({ outbox: [{ attempts: 1, maxAttempts: 12, nextRetryAtMs: Date.now() + 60000 }] });
    h.panel.bindButtons();
    await h.panel.refreshSyncStatusLine();
    assert.match(h.$("syncStatusLine").textContent, /settings.sync.pendingCount.*1/);
    assert.match(h.$("syncStatusLine").textContent, /settings.sync.nextRetry/);
    await h.$("btnSyncDiagnostics").click();
    assert.equal(h.calls.download.report.pending, 1);
    assert.match(h.calls.download.name, /^homepage-diagnostics-/);
    assert.equal(h.toasts.at(-1).msg, "settings.sync.diagnosticsExported");
  });
  it("合并已保存但上传失败时显示待上传提示", async () => {
    const h = setupPanel({
      pendingConflict: { localDocId: "doc_l", remoteDocId: "doc_r" },
      resolveConflictImpl: async () => ({ ok: false, reason: "network_error", localCommitted: true }),
    });
    h.panel.openSyncConflictModal();
    await h.$("btnConflictMerge").click();
    assert.equal(h.calls.closeModal, 1);
    assert.match(h.toasts.at(-1).msg, /settings\.sync\.conflict\.pending/);
    assert.equal(h.toasts.at(-1).type, "warning");
  });

  it("等待异步关闭冲突弹窗完成后再提示成功", async () => {
    const events = [];
    const h = setupPanel({
      pendingConflict: { localDocId: "doc_l", remoteDocId: "doc_r" },
      closeModalImpl: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        events.push("closed");
      },
    });
    const originalToast = h.toasts;
    h.panel.openSyncConflictModal();
    await h.$("btnConflictRemote").click();
    assert.deepEqual(events, ["closed"]);
    assert.equal(originalToast.at(-1).msg, "settings.sync.conflict.done");
  });

  it("云端口令已更新但本地保存失败时说明恢复状态", async () => {
    const h = setupPanel({
      rotateRes: { ok: false, reason: "local_write_failed", rotationPending: true, remoteCommitted: true },
    });
    h.$("settingSync").checked = true;
    h.$("settingSyncServerUrl").value = "http://127.0.0.1:8787";
    h.panel.bindButtons();
    await h.$("btnSyncRotateE2ee").click();
    h.$("e2eeRotateOldPass").value = "old-passphrase";
    h.$("e2eeRotateNewPass").value = "new-passphrase";
    h.$("e2eeRotateConfirmPass").value = "new-passphrase";
    await h.$("btnRotateE2eeConfirm").click();
    assert.equal(h.toasts.at(-1).msg, "settings.sync.e2ee.rotatePending");
    assert.equal(h.toasts.at(-1).type, "warning");
    assert.equal(h.calls.closeModal, 0);
  });

  it("reads sync settings directly from form fields", () => {
    const { panel, $, data } = setupPanel();
    $("settingSync").checked = false;
    $("settingSyncInterval").value = "15m";
    $("settingSyncServerUrl").value = " https://sync.example.com ";
    $("settingSyncServerToken").value = " sec ";
    const cfg = panel.applySyncSettingsFromForm();
    assert.deepEqual(cfg, {
      enabled: false,
      transport: "http",
      interval: "15m",
      url: "https://sync.example.com",
      token: "sec",
    });
    assert.equal(data.settings.syncServerUrl, "https://sync.example.com");
  });

  it("renders status line and toggles conflict button visibility", async () => {
    const { panel, $ } = setupPanel({
      syncState: { status: "need_setup", hasConflict: true, bytesEstimate: 2048, budgetLevel: "yellow" },
    });
    await panel.refreshSyncStatusLine();
    assert.equal($("syncStatusLine").dataset.level, "red");
    assert.match($("syncStatusLine").textContent, /settings\.sync\.state\.conflict/);
    assert.equal($("btnSyncResolveConflict").classList.contains("hidden"), false);
  });

  it("renders device list with baseUrl transport config, health encryption summary, and empty url guard", async () => {
    globalThis.document = { createElement: () => makeField() };
    const { panel, $, calls } = setupPanel();
    $("settingSync").checked = true;
    $("settingSyncServerUrl").value = "";
    await panel.refreshSyncDevices();
    assert.equal($("syncDevicesList").dataset.state, "empty");

    $("settingSyncServerUrl").value = "http://127.0.0.1:8787";
    $("settingSyncServerToken").value = "tok";
    await panel.refreshSyncDevices();
    assert.deepEqual(calls.getDevices[0], { baseUrl: "http://127.0.0.1:8787", token: "tok" });
    assert.deepEqual(calls.health[0], { baseUrl: "http://127.0.0.1:8787", token: "tok" });
    assert.equal($("syncDevicesList").dataset.state, "ready");
    assert.equal($("syncDevicesList").children.length, 2);
    assert.match($("syncDevicesHealth").textContent, /"active":2/);
    assert.match($("syncDevicesHealth").textContent, /settings\.sync\.health\.encrypted/);
    assert.match($("syncDevicesHealth").textContent, /"count":3/);
  });

  it("opens snapshots modal with baseUrl transport config, handles empty/unauthorized, and restores snapshot", async () => {
    globalThis.document = { createElement: () => makeField() };
    globalThis.confirm = () => true;

    // 1. unauthorized 错误分支
    const unauth = setupPanel({ snapshotsRes: { ok: false, reason: "unauthorized" } });
    unauth.$("settingSyncServerUrl").value = "http://127.0.0.1:8787";
    unauth.panel.bindButtons();
    await unauth.$("btnSyncSnapshots").click();
    assert.deepEqual(unauth.calls.getSnapshots[0], { baseUrl: "http://127.0.0.1:8787", token: "" });
    assert.equal(unauth.calls.openModal, 0);
    assert.match(unauth.toasts[0].msg, /settings\.sync\.unauthorized/);

    // 2. 空快照分支
    const emptyPanel = setupPanel({ snapshotsRes: { ok: true, snapshots: [] } });
    emptyPanel.$("settingSyncServerUrl").value = "http://127.0.0.1:8787";
    emptyPanel.$("settingSyncServerToken").value = "tok";
    emptyPanel.panel.bindButtons();
    await emptyPanel.$("btnSyncSnapshots").click();
    assert.equal(emptyPanel.calls.openModal, 1);
    assert.equal(emptyPanel.$("syncSnapshotsList").children[0].textContent, "settings.sync.snapshots.empty");

    // 3. 正常快照渲染并执行恢复
    const full = setupPanel();
    full.$("settingSyncServerUrl").value = "http://127.0.0.1:8787";
    full.$("settingSyncServerToken").value = "tok";
    full.panel.bindButtons();
    await full.$("btnSyncSnapshots").click();
    const row = full.$("syncSnapshotsList").children[0];
    const restoreBtn = row.children[2];
    await restoreBtn.click();
    assert.deepEqual(full.calls.restoreSnapshot[0], {
      cfg: { baseUrl: "http://127.0.0.1:8787", token: "tok" },
      id: "snap_001.json",
    });
    assert.deepEqual(full.calls.pullNow, ["snapshot_restore"]);
    assert.equal(full.calls.closeModal, 1);
  });

  it("validates E2EE passphrase rotation inputs and handles failure/success", async () => {
    const { panel, $, toasts, calls } = setupPanel({
      rotateRes: ({ oldPassphrase }) =>
        oldPassphrase === "bad" ? { ok: false, reason: "e2ee_decrypt_failed" } : { ok: true },
    });
    $("settingSync").checked = true;
    $("settingSyncServerUrl").value = "http://127.0.0.1:8787";
    panel.bindButtons();
    await $("btnSyncRotateE2ee").click();
    assert.equal(calls.openModal, 1);

    // 缺少口令
    $("e2eeRotateOldPass").value = "";
    $("e2eeRotateNewPass").value = "";
    await $("btnRotateE2eeConfirm").click();
    assert.equal(toasts.at(-1).msg, "settings.sync.e2ee.passphraseRequired");

    // 新旧确认不一致
    $("e2eeRotateOldPass").value = "bad";
    $("e2eeRotateNewPass").value = "new1";
    $("e2eeRotateConfirmPass").value = "new2";
    await $("btnRotateE2eeConfirm").click();
    assert.equal(toasts.at(-1).msg, "settings.sync.e2ee.rotateMismatch");

    // 旧口令解密失败
    $("e2eeRotateConfirmPass").value = "new1";
    await $("btnRotateE2eeConfirm").click();
    assert.equal(toasts.at(-1).msg, "settings.sync.e2ee.decryptFailed");
    assert.equal(calls.closeModal, 0);

    // 成功轮换并关窗
    $("e2eeRotateOldPass").value = "good";
    await $("btnRotateE2eeConfirm").click();
    assert.equal(calls.closeModal, 1);
    assert.equal(toasts.at(-1).msg, "settings.sync.e2ee.rotateDone");
  });

  it("re-enables conflict modal buttons via finally when resolveDocConflict fails or throws", async () => {
    const btnIds = ["btnConflictMerge", "btnConflictLocal", "btnConflictRemote", "btnConflictCancel"];

    // 返回 ok: false 分支
    const failPanel = setupPanel({
      pendingConflict: { localDocId: "doc_l", remoteDocId: "doc_r" },
      resolveConflictImpl: async () => ({ ok: false, reason: "network_error" }),
    });
    failPanel.panel.openSyncConflictModal();
    await failPanel.$("btnConflictMerge").click();
    for (const id of btnIds) {
      assert.equal(failPanel.$(id).disabled, false, `${id} should re-enable after failure`);
    }

    // 抛异常分支
    const throwPanel = setupPanel({
      pendingConflict: { localDocId: "doc_l", remoteDocId: "doc_r" },
      resolveConflictImpl: async () => {
        throw new Error("boom");
      },
    });
    throwPanel.panel.openSyncConflictModal();
    await throwPanel.$("btnConflictLocal").click();
    for (const id of btnIds) {
      assert.equal(throwPanel.$(id).disabled, false, `${id} should re-enable after throw`);
    }
  });

  it("handles server switch doc_conflict and pull failures in btnSyncNow without falling through", async () => {
    globalThis.document = { createElement: () => makeField() };
    // 1. serverChanged 后遇到 doc_conflict：应弹出冲突解决窗口而非提示「已同步」
    const fields1 = new Map();
    const $1 = (id) => {
      if (!fields1.has(id)) fields1.set(id, makeField());
      return fields1.get(id);
    };
    const conflictToasts = [];
    let openedConflict = 0;
    const conflictData = {
      settings: { syncEnabled: true, syncInterval: "5m", syncServerUrl: "http://old.example", syncServerToken: "t" },
    };
    let statusObj = { status: "idle", lastError: "", bytesEstimate: 100, budgetLevel: "green" };
    const panelConflict = createSyncSettingsPanel({
      getData: () => conflictData,
      ui: {
        $: $1,
        html,
        t: (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
        toast: (msg, type = "success") => conflictToasts.push({ msg, type }),
        openModal: () => {
          openedConflict += 1;
        },
        closeModal: () => {},
        runWithButtonState: async (_b, _l, fn) => fn(),
        render: () => {},
        persistData: async () => ({ ok: true }),
      },
      deps: {
        normalizeSyncInterval: (v) => v || "5m",
        syncBytesBudgetLevel: () => "green",
        estimateSyncProjectionBytes: () => 100,
        getOrCreateDeviceId: async () => "dev_1",
        getSyncStatus: () => statusObj,
        getPendingConflict: () => ({ localDocId: "d1", remoteDocId: "d2", remoteRevision: 5 }),
        reloadSyncState: async () => statusObj,
        resolveDocConflict: async () => ({ ok: true }),
        pullNow: async () => ({ ok: true }),
        pushNow: async () => ({ ok: true }),
        onSyncEnabledChanged: async () => {
          statusObj = {
            status: "need_setup",
            hasConflict: true,
            lastError: "doc_conflict",
            bytesEstimate: 100,
            budgetLevel: "green",
          };
        },
        refreshSyncInterval: () => {},
        cancelScheduledPush: () => {},
        httpHealth: async () => ({ ok: true }),
        httpPullState: async () => ({ ok: true }),
        httpGetDevices: async () => ({ ok: true, devices: [] }),
        httpRetireDevice: async () => ({ ok: true }),
      },
    });
    $1("settingSync").checked = true;
    $1("settingSyncInterval").value = "5m";
    $1("settingSyncServerUrl").value = "http://new.example";
    $1("settingSyncServerToken").value = "t";
    $1("btnSyncResolveConflict").classList.toggle("hidden", true);
    panelConflict.bindButtons();
    await $1("btnSyncNow").click();
    assert.equal(openedConflict, 0, "切换服务器发生冲突时保留设置面板上的解决按钮而不覆盖弹窗");
    assert.equal(
      conflictToasts.some((item) => item.msg === "settings.sync.nowOk"),
      false,
    );
    assert.equal(conflictToasts.at(-1)?.msg, "settings.sync.state.conflict");
    assert.equal($1("btnSyncResolveConflict").classList.contains("hidden"), false, "冲突状态应显示解决冲突按钮");

    // 2. 同服务器手动同步 pullNow 返回 device_retired 或 http_error 时不得穿透调用 pushNow
    for (const reason of ["device_retired", "http_error"]) {
      const fields2 = new Map();
      const $2 = (id) => {
        if (!fields2.has(id)) fields2.set(id, makeField());
        return fields2.get(id);
      };
      let pushCalls = 0;
      const errToasts = [];
      const sameServerData = {
        settings: {
          syncEnabled: true,
          syncInterval: "5m",
          syncServerUrl: "http://127.0.0.1:8787",
          syncServerToken: "tok",
        },
      };
      const panelErr = createSyncSettingsPanel({
        getData: () => sameServerData,
        ui: {
          $: $2,
          html,
          t: (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
          toast: (msg, type = "success") => errToasts.push({ msg, type }),
          openModal: () => {},
          closeModal: () => {},
          runWithButtonState: async (_b, _l, fn) => fn(),
          render: () => {},
          persistData: async () => ({ ok: true }),
        },
        deps: {
          normalizeSyncInterval: (v) => v || "5m",
          syncBytesBudgetLevel: () => "green",
          estimateSyncProjectionBytes: () => 100,
          getOrCreateDeviceId: async () => "dev_1",
          getSyncStatus: () => ({
            status: reason === "device_retired" ? "device_retired" : "error",
            lastError: reason,
            bytesEstimate: 100,
            budgetLevel: "green",
          }),
          getPendingConflict: () => null,
          reloadSyncState: async () => ({ status: "idle" }),
          resolveDocConflict: async () => ({ ok: true }),
          pullNow: async () => ({ ok: false, reason }),
          pushNow: async () => {
            pushCalls += 1;
            return { ok: true };
          },
          onSyncEnabledChanged: async () => {},
          refreshSyncInterval: () => {},
          cancelScheduledPush: () => {},
          httpHealth: async () => ({ ok: true }),
          httpPullState: async () => ({ ok: true }),
          httpGetDevices: async () => ({ ok: true, devices: [] }),
          httpRetireDevice: async () => ({ ok: true }),
        },
      });
      $2("settingSync").checked = true;
      $2("settingSyncInterval").value = "5m";
      $2("settingSyncServerUrl").value = "http://127.0.0.1:8787";
      $2("settingSyncServerToken").value = "tok";
      panelErr.bindButtons();
      await $2("btnSyncNow").click();
      assert.equal(pushCalls, 0, `${reason} 时不得再穿透调用 pushNow`);
      assert.equal(errToasts.at(-1).type, "error");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it("drops stale refreshSyncDevices responses, keeps conflict buttons disabled after commit, and reports snapshot pull failure", async () => {
    globalThis.document = { createElement: () => makeField() };
    globalThis.confirm = () => true;

    // 1. refreshSyncDevices 竞态：先发请求慢于后发请求时，旧响应不得覆盖新列表
    const deviceFields = new Map();
    const $dev = (id) => {
      if (!deviceFields.has(id)) deviceFields.set(id, makeField());
      return deviceFields.get(id);
    };
    let reqIdx = 0;
    let releaseSlow = null;
    const panelRace = createSyncSettingsPanel({
      getData: () => ({ settings: { syncServerUrl: "http://127.0.0.1:8787", syncServerToken: "tok" } }),
      ui: { $: $dev, html, t: (k) => k, toast: () => {}, openModal: () => {}, closeModal: () => {}, render: () => {} },
      deps: {
        normalizeSyncInterval: (v) => v || "5m",
        syncBytesBudgetLevel: () => "green",
        estimateSyncProjectionBytes: () => 0,
        getOrCreateDeviceId: async () => "dev_local",
        getSyncStatus: () => ({ status: "idle" }),
        reloadSyncState: async () => ({ status: "idle" }),
        httpGetDevices: async () => {
          reqIdx += 1;
          if (reqIdx === 1) {
            return new Promise((resolve) => {
              releaseSlow = () =>
                resolve({
                  ok: true,
                  revision: 1,
                  epoch: 0,
                  reclaimCandidates: [],
                  devices: [{ deviceId: "dev_stale_old", deviceName: "旧设备", lastSeenAt: 1, retiredAt: 0 }],
                });
            });
          }
          return {
            ok: true,
            revision: 2,
            epoch: 0,
            reclaimCandidates: [],
            devices: [{ deviceId: "dev_fresh_new", deviceName: "新设备", lastSeenAt: 2, retiredAt: 0 }],
          };
        },
        httpHealth: async () => ({ ok: true, body: {} }),
      },
    });
    $dev("settingSyncServerUrl").value = "http://127.0.0.1:8787";
    const slowRefresh = panelRace.refreshSyncDevices();
    await new Promise((r) => setTimeout(r, 10));
    await panelRace.refreshSyncDevices();
    assert.equal($dev("syncDevicesList").children[0]?.dataset?.deviceId, "dev_fresh_new");
    releaseSlow?.();
    await slowRefresh;
    assert.equal($dev("syncDevicesList").children[0]?.dataset?.deviceId, "dev_fresh_new", "旧请求不得覆盖新设备列表");

    // 2. openSyncConflictModal 成功后按钮保持禁用且不重复提交；openSnapshotsModal 拉取失败提示 error 且不关窗
    let resolveCalls = 0;
    let closeCalls = 0;
    let snapRestoreCalls = 0;
    const modalToasts = [];
    const modalFields = new Map();
    const $m = (id) => {
      if (!modalFields.has(id)) modalFields.set(id, makeField());
      return modalFields.get(id);
    };
    const panelModal = createSyncSettingsPanel({
      getData: () => ({ settings: { syncServerUrl: "http://127.0.0.1:8787", syncServerToken: "tok" } }),
      ui: {
        $: $m,
        html,
        t: (k, v) => (v ? `${k}:${JSON.stringify(v)}` : k),
        toast: (msg, type = "success") => modalToasts.push({ msg, type }),
        openModal: () => {},
        closeModal: () => {
          closeCalls += 1;
        },
        runWithButtonState: async (_b, _l, fn) => fn(),
        render: () => {},
        processPendingIconFetches: () => {},
      },
      deps: {
        normalizeSyncInterval: (v) => v || "5m",
        syncBytesBudgetLevel: () => "green",
        estimateSyncProjectionBytes: () => 0,
        getOrCreateDeviceId: async () => "dev_local",
        getSyncStatus: () => ({ status: "need_setup" }),
        getPendingConflict: () => ({ localDocId: "doc_1", remoteDocId: "doc_2" }),
        reloadSyncState: async () => ({ status: "need_setup" }),
        resolveDocConflict: async () => {
          resolveCalls += 1;
          return { ok: true };
        },
        pullNow: async () => ({ ok: false, reason: "e2ee_decrypt_failed" }),
        httpGetSnapshots: async () => ({
          ok: true,
          snapshots: [
            { id: "snap_a", revision: 5, bytes: 100, encrypted: true, createdAt: 1000 },
            { id: "snap_b", revision: 6, bytes: 120, encrypted: true, createdAt: 2000 },
          ],
        }),
        httpRestoreSnapshot: async () => {
          snapRestoreCalls += 1;
          return { ok: true, revision: 7 };
        },
      },
    });
    panelModal.openSyncConflictModal();
    await $m("btnConflictMerge").click();
    assert.equal($m("btnConflictMerge").disabled, true, "冲突提交成功后关闭阶段应保持禁用");
    await $m("btnConflictLocal").click();
    assert.equal(resolveCalls, 1);

    $m("settingSyncServerUrl").value = "http://127.0.0.1:8787";
    panelModal.bindButtons();
    await $m("btnSyncSnapshots").click();
    const row0 = $m("syncSnapshotsList").children[0];
    const rowBtn0 = row0.children[2];
    const closeBefore = closeCalls;
    await rowBtn0.click();
    assert.equal(snapRestoreCalls, 1);
    assert.equal(closeCalls, closeBefore, "拉取失败时不得关闭快照弹窗");
    assert.equal(modalToasts.at(-1).type, "error");
    assert.match(modalToasts.at(-1).msg, /e2ee_decrypt_failed/);
  });
});
