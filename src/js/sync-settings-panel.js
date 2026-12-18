/**
 * 设置面板中的同步状态、服务器测试、冲突处理与协同设备仪表盘（从 settings-controller.js 拆出）。
 *
 * 用 IIFE 包裹：Firefox 版把所有模块拼成一个经典脚本，
 * 顶层 const/let 会和其它模块重名。IIFE 保证只暴露一个全局名。
 */
var HomepageSyncSettingsPanel = (() => {
  function createSyncSettingsPanel(ctx) {
    const { getData } = ctx || {};
    const {
      $,
      html,
      t,
      toast,
      openModal,
      closeModal,
      runWithButtonState,
      render,
      persistData,
      processPendingIconFetches,
      normalizeSyncInterval,
      syncBytesBudgetLevel,
      estimateSyncProjectionBytes,
      getOrCreateDeviceId,
      getSyncStatus,
      getOutboxSummary,
      buildSyncDiagnosticReport,
      downloadJsonFile,
      getPendingConflict,
      reloadSyncState,
      resolveDocConflict,
      pullNow,
      pushNow,
      rotateE2eePassphrase,
      onSyncEnabledChanged,
      refreshSyncInterval,
      cancelScheduledPush,
      httpHealth,
      httpPullState,
      httpGetDevices,
      httpRetireDevice,
      httpGetSnapshots,
      httpRestoreSnapshot,
      ensureDevicePairing,
    } = { ...(ctx?.ui || {}), ...(ctx?.deps || {}) };

    let devicesReqSeq = 0;
    let statusReqSeq = 0;

    // 冲突状态由同步引擎异步落盘，状态行刷新可能晚于状态存储写入。
    // 在同步操作明确返回冲突时先立即显示按钮，再由完整状态刷新补齐文案，
    // 避免用户看到 need_setup 却暂时找不到“解决冲突”。
    function setConflictButtonVisible(visible) {
      const resolveBtn = $("btnSyncResolveConflict");
      if (resolveBtn) resolveBtn.classList.toggle("hidden", !visible);
    }

    function openSyncConflictModal() {
      const pending = getPendingConflict();
      if (!pending) {
        toast(t("settings.sync.state.idle"));
        return;
      }
      const modalHtml = html`
        <h2>${t("settings.sync.conflict.title")}</h2>
        <div class="section">
          <p>${t("settings.sync.conflict.desc")}</p>
          <p class="settings-sync-hint">local: ${pending.localDocId || "-"}<br/>remote: ${pending.remoteDocId || "-"}</p>
        </div>
        <div class="actions">
          <button type="button" id="btnConflictMerge" class="icon-btn">${t("settings.sync.conflict.merge")}</button>
          <button type="button" id="btnConflictLocal" class="icon-btn">${t("settings.sync.conflict.local")}</button>
          <button type="button" id="btnConflictRemote" class="icon-btn">${t("settings.sync.conflict.remote")}</button>
          <button type="button" id="btnConflictCancel" class="icon-btn">${t("common.cancel")}</button>
        </div>
      `;
      openModal(modalHtml);
      let resolving = false;
      let resolved = false;
      const run = async (choice) => {
        if (resolving) return;
        resolving = true;
        const btnIds = ["btnConflictMerge", "btnConflictLocal", "btnConflictRemote", "btnConflictCancel"];
        for (const id of btnIds) {
          const b = $(id);
          if (b) b.disabled = true;
        }
        try {
          const res = await resolveDocConflict(choice);
          if (!res?.ok) {
            if (res?.localCommitted) {
              resolved = true;
              await closeModal();
              toast(t("settings.sync.conflict.pending", { reason: res.reason || "push_failed" }), "warning");
              render();
              void refreshSyncStatusLine();
              return;
            }
            toast(t("settings.sync.importFail", { reason: res?.reason || "conflict" }), "error");
            return;
          }
          resolved = true;
          await closeModal();
          toast(t("settings.sync.conflict.done"));
          render();
          processPendingIconFetches();
        } catch (e) {
          toast(t("settings.sync.importFail", { reason: e?.message || "conflict" }), "error");
        } finally {
          if (!resolved) {
            resolving = false;
            for (const id of btnIds) {
              const b = $(id);
              if (b) b.disabled = false;
            }
          }
        }
      };
      // 返回 Promise，让自动化测试和调用方可以等待冲突处理及弹窗关闭完成。
      // 浏览器事件系统会忽略返回值，因此不会改变普通点击行为。
      $("btnConflictMerge")?.addEventListener("click", () => run("merge"));
      $("btnConflictLocal")?.addEventListener("click", () => run("local"));
      $("btnConflictRemote")?.addEventListener("click", () => run("remote"));
      $("btnConflictCancel")?.addEventListener("click", () => closeModal());
    }

    /** 从设置表单即时读入同步相关字段（不依赖 debounce 保存） */
    function applySyncSettingsFromForm() {
      if (!getData().settings) getData().settings = {};
      const syncEl = $("settingSync");
      const intervalEl = $("settingSyncInterval");
      const urlEl = $("settingSyncServerUrl");
      const tokenEl = $("settingSyncServerToken");
      const e2eeEnabledEl = $("settingSyncE2eeEnabled");
      const e2eePassEl = $("settingSyncE2eePassphrase");
      if (syncEl) getData().settings.syncEnabled = !!syncEl.checked;
      getData().settings.syncTransport = "http";
      if (intervalEl) getData().settings.syncInterval = normalizeSyncInterval(intervalEl.value);
      if (urlEl) getData().settings.syncServerUrl = (urlEl.value || "").trim();
      if (tokenEl) getData().settings.syncServerToken = (tokenEl.value || "").trim();
      if (e2eeEnabledEl) getData().settings.syncE2eeEnabled = !!e2eeEnabledEl.checked;
      if (e2eePassEl) getData().settings.syncE2eePassphrase = String(e2eePassEl.value || "");
      return {
        enabled: !!getData().settings.syncEnabled,
        transport: "http",
        interval: getData().settings.syncInterval || "5m",
        url: getData().settings.syncServerUrl || "",
        token: getData().settings.syncServerToken || "",
      };
    }

    function toTransportConfig(cfg) {
      return {
        baseUrl: String(cfg?.url || cfg?.baseUrl || "").trim(),
        token: String(cfg?.token || "").trim(),
      };
    }

    /**
     * 同步时间显示：当天只给时分，跨天补月日。
     * @param {number} ms 毫秒时间戳
     * @returns {string}
     */
    function formatSyncTime(ms) {
      const d = new Date(ms);
      if (Number.isNaN(d.getTime())) return "-";
      const pad = (n) => String(n).padStart(2, "0");
      const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const now = new Date();
      const sameDay =
        d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      return sameDay ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
    }

    async function refreshSyncStatusLine() {
      const el = $("syncStatusLine");
      if (!el) return;
      const request = ++statusReqSeq;
      try {
        // 状态可能由 background 或别的标签页写入；先同步一次存储再渲染，
        // 避免打开设置时把 need_setup 显示成 idle（进而隐藏「解决冲突」）。
        const st = await reloadSyncState();
        const outbox = getOutboxSummary ? await getOutboxSummary() : [];
        const deviceId = await getOrCreateDeviceId();
        if (request !== statusReqSeq || $("syncStatusLine") !== el) return;
        const bytes =
          st.bytesEstimate || estimateSyncProjectionBytes(getData(), { deviceId, docId: st.docId || "doc_ui" });
        const level = st.budgetLevel || syncBytesBudgetLevel(bytes);
        const kb = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
        const budgetKey =
          level === "red"
            ? "settings.sync.budget.red"
            : level === "yellow"
              ? "settings.sync.budget.yellow"
              : "settings.sync.budget.green";
        const statusKey =
          st.status === "syncing"
            ? "settings.sync.state.syncing"
            : st.status === "quota"
              ? "settings.sync.state.quota"
              : st.status === "device_retired"
                ? "settings.sync.state.deviceRetired"
                : st.status === "error"
                  ? "settings.sync.state.error"
                  : st.status === "need_setup"
                    ? "settings.sync.state.conflict"
                    : getData().settings.syncEnabled
                      ? "settings.sync.state.idle"
                      : "settings.sync.state.off";
        const err = st.lastError
          ? ` · ${st.lastError === "payload_too_large" ? t("settings.sync.tooLarge", { size: Math.round((st.maxRequestBytes || 16 * 1024 * 1024) / 1024 / 1024) }) : st.lastError}`
          : "";
        const via = t("settings.sync.transport.http");
        const intervalKey = normalizeSyncInterval(getData().settings?.syncInterval);
        const intervalLabel = getData().settings?.syncEnabled
          ? ` · ${t("settings.sync.interval")}: ${t(`settings.sync.interval.${intervalKey}`)}`
          : "";
        const lastAt = Math.max(Number(st.lastPullAt) || 0, Number(st.lastPushAt) || 0);
        const lastLabel = ` · ${
          lastAt > 0 ? t("settings.sync.lastSync", { time: formatSyncTime(lastAt) }) : t("settings.sync.lastSync.none")
        }`;
        const waiting = outbox.filter(
          (item) => Number(item.attempts) < Number(item.maxAttempts) && item.nextRetryAtMs > 0,
        );
        const nextRetry = waiting.length ? Math.min(...waiting.map((item) => item.nextRetryAtMs)) : 0;
        const retryLabel = nextRetry ? ` · ${t("settings.sync.nextRetry", { time: formatSyncTime(nextRetry) })}` : "";
        const pendingLabel = ` · ${t("settings.sync.pendingCount", { count: outbox.length })}`;
        el.textContent = `${t(statusKey)} · ${via}${intervalLabel}${lastLabel}${pendingLabel}${retryLabel} · ${t("settings.sync.size", { size: kb })} · ${t(budgetKey)}${err}`;
        el.dataset.level =
          st.status === "error" || st.status === "quota" || st.status === "need_setup" || st.status === "device_retired"
            ? "red"
            : level;
        const resolveBtn = $("btnSyncResolveConflict");
        if (resolveBtn) {
          resolveBtn.classList.toggle("hidden", !(st.hasConflict || st.status === "need_setup"));
        }
      } catch (e) {
        if (request !== statusReqSeq) return;
        console.warn("refreshSyncStatusLine failed", e);
        el.textContent = "";
      }
    }

    /** 设备 ID 缩写：dev_1a2b3c… 只显示前 10 位，便于肉眼比对 */
    function shortDeviceId(id) {
      const s = String(id || "");
      return s.length <= 10 ? s : `${s.slice(0, 10)}…`;
    }

    /**
     * 渲染协同设备清单（纯 DOM 构建，设备名等来自服务端，不走 innerHTML）。
     * @param {HTMLElement} listEl 容器
     * @param {Array<{deviceId:string,deviceName?:string,lastSeenAt?:number,retiredAt?:number}>} devices
     * @param {string} localDeviceId 本机 deviceId
     */
    function renderSyncDevicesList(listEl, devices, localDeviceId) {
      listEl.replaceChildren();
      if (!devices.length) {
        const empty = document.createElement("p");
        empty.className = "settings-sync-hint";
        empty.textContent = t("settings.sync.devices.empty");
        listEl.appendChild(empty);
        return;
      }
      for (const device of devices) {
        const retired = Number(device.retiredAt) > 0;
        const row = document.createElement("div");
        row.className = "row-inline settings-sync-device-row";
        row.dataset.deviceId = String(device.deviceId || "");
        const dot = document.createElement("span");
        dot.className = `settings-sync-dot ${retired ? "is-retired" : "is-active"}`;
        dot.title = retired ? t("settings.sync.devices.retired") : t("settings.sync.devices.active");
        const name = document.createElement("span");
        name.className = "settings-sync-device-name";
        name.textContent = device.deviceName || t("settings.sync.devices.unknownName");
        const idShort = document.createElement("span");
        idShort.className = "settings-sync-device-id";
        idShort.textContent = shortDeviceId(device.deviceId);
        const seen = document.createElement("span");
        seen.className = "settings-sync-device-seen";
        seen.textContent = t("settings.sync.devices.lastSeen", {
          time: formatSyncTime(Number(device.lastSeenAt) || 0),
        });
        row.append(dot, name, idShort, seen);
        if (device.deviceId === localDeviceId) {
          const mine = document.createElement("span");
          mine.className = "settings-sync-device-mine";
          mine.textContent = t("settings.sync.devices.thisDevice");
          row.appendChild(mine);
        }
        if (retired) {
          const tag = document.createElement("span");
          tag.className = "settings-sync-device-retired";
          tag.textContent = t("settings.sync.devices.retired");
          row.appendChild(tag);
        }
        if (device.deviceId !== localDeviceId) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "icon-btn settings-sync-device-retire-btn";
          btn.textContent = retired ? t("settings.sync.devices.reactivate") : t("settings.sync.devices.retire");
          btn.addEventListener("click", () => void setSyncDeviceRetired(device, btn, !retired));
          row.appendChild(btn);
        }
        listEl.appendChild(row);
      }
    }

    /** 注销 / 恢复一台协同设备：确认后调用管理接口，成功后刷新清单 */
    async function setSyncDeviceRetired(device, btn, retired) {
      const name = device.deviceName || t("settings.sync.devices.unknownName");
      const confirmKey = retired ? "settings.sync.devices.retireConfirm" : "settings.sync.devices.reactivateConfirm";
      if (!confirm(t(confirmKey, { name }))) return;
      const busyKey = retired ? "settings.sync.devices.retiring" : "settings.sync.devices.reactivating";
      await runWithButtonState(btn, t(busyKey), async () => {
        try {
          const cfg = applySyncSettingsFromForm();
          const res = await httpRetireDevice(toTransportConfig(cfg), { deviceId: device.deviceId, retired });
          if (!res.ok) {
            toast(
              t("settings.sync.devices.retireFail", {
                reason:
                  res.reason === "unauthorized" ? t("settings.sync.unauthorized") : res.reason || res.error || "error",
              }),
              "error",
            );
            return;
          }
          toast(t(retired ? "settings.sync.devices.retireOk" : "settings.sync.devices.reactivateOk"));
          await refreshSyncDevices();
        } catch (e) {
          toast(t("settings.sync.devices.retireFail", { reason: e?.message || "error" }), "error");
        }
      }).catch((e) => {
        console.warn("setSyncDeviceRetired failed", e);
        toast(t("settings.sync.devices.retireFail", { reason: e?.message || "error" }), "error");
      });
    }

    /**
     * 拉取并渲染协同设备与健康度仪表盘。
     * 设备清单来自 /v1/sync/devices，墓碑计数来自 /health，两者并行请求。
     */
    async function refreshSyncDevices() {
      const listEl = $("syncDevicesList");
      const healthEl = $("syncDevicesHealth");
      if (!listEl || !healthEl) return;
      const reqId = ++devicesReqSeq;
      const cfg = applySyncSettingsFromForm();
      if (!cfg.url) {
        healthEl.textContent = "";
        listEl.replaceChildren();
        listEl.dataset.state = "empty";
        return;
      }
      const transportCfg = toTransportConfig(cfg);
      const localDeviceId = await getOrCreateDeviceId().catch(() => "");
      if (reqId !== devicesReqSeq || listEl.isConnected === false) return;
      listEl.dataset.state = "loading";
      healthEl.textContent = t("settings.sync.devices.loading");
      const [devicesRes, healthRes] = await Promise.all([
        httpGetDevices(transportCfg),
        httpHealth(transportCfg).catch(() => null),
      ]);
      if (reqId !== devicesReqSeq || listEl.isConnected === false) return;
      if (!devicesRes.ok) {
        listEl.dataset.state = "error";
        healthEl.textContent =
          devicesRes.reason === "unauthorized"
            ? t("settings.sync.unauthorized")
            : t("settings.sync.devices.loadFail", {
                reason: devicesRes.error || devicesRes.reason || `HTTP ${devicesRes.status ?? ""}`,
              });
        listEl.replaceChildren();
        return;
      }
      listEl.dataset.state = "ready";
      const devices = devicesRes.devices || [];
      const activeCount = devices.filter((d) => !(Number(d.retiredAt) > 0)).length;
      const tombstoneCount = Number(healthRes?.body?.tombstoneCount);
      const snapshotCount = Number(healthRes?.body?.snapshotCount);
      let healthText = t("settings.sync.devices.health", {
        revision: devicesRes.revision,
        epoch: devicesRes.epoch,
        active: activeCount,
        total: devices.length,
        tombs: Number.isFinite(tombstoneCount) ? tombstoneCount : "-",
        reclaim: devicesRes.reclaimCandidates?.length ?? "-",
      });
      if (healthRes?.body?.encrypted !== undefined || Number.isFinite(snapshotCount)) {
        const modeLabel = t(
          healthRes?.body?.encrypted ? "settings.sync.health.encrypted" : "settings.sync.health.plaintext",
        );
        const snapLabel = t("settings.sync.health.snapshots", {
          count: Number.isFinite(snapshotCount) ? snapshotCount : "-",
        });
        healthText = `${healthText} · ${modeLabel} · ${snapLabel}`;
      }
      healthEl.textContent = healthText;
      renderSyncDevicesList(listEl, devices, localDeviceId);
    }

    function openRotateE2eeModal() {
      const cfg = applySyncSettingsFromForm();
      if (!cfg.enabled || !cfg.url) {
        toast(t(cfg.url ? "settings.sync.state.off" : "settings.sync.testFail", { reason: "no_url" }), "warning");
        return;
      }
      const modalHtml = html`
        <h2>${t("settings.sync.e2ee.rotateTitle")}</h2>
        <div class="section">
          <div class="row-inline">
            <span class="inline-label">${t("settings.sync.e2ee.oldPass")}</span>
            <input id="e2eeRotateOldPass" type="password" class="inline-text" autocomplete="current-password" />
          </div>
          <div class="row-inline">
            <span class="inline-label">${t("settings.sync.e2ee.newPass")}</span>
            <input id="e2eeRotateNewPass" type="password" class="inline-text" autocomplete="new-password" />
          </div>
          <div class="row-inline">
            <span class="inline-label">${t("settings.sync.e2ee.confirmPass")}</span>
            <input id="e2eeRotateConfirmPass" type="password" class="inline-text" autocomplete="new-password" />
          </div>
        </div>
        <div class="actions">
          <button type="button" id="btnRotateE2eeConfirm" class="icon-btn primary">${t("common.confirm")}</button>
          <button type="button" id="btnRotateE2eeCancel" class="icon-btn">${t("common.cancel")}</button>
        </div>
      `;
      openModal(modalHtml);
      const oldInput = $("e2eeRotateOldPass");
      if (oldInput && getData().settings?.syncE2eePassphrase) {
        oldInput.value = getData().settings.syncE2eePassphrase;
      }
      $("btnRotateE2eeCancel")?.addEventListener("click", () => closeModal());
      $("btnRotateE2eeConfirm")?.addEventListener("click", async () => {
        const oldPassphrase = String($("e2eeRotateOldPass")?.value || "");
        const newPassphrase = String($("e2eeRotateNewPass")?.value || "");
        const confirmPassphrase = String($("e2eeRotateConfirmPass")?.value || "");
        if (!oldPassphrase || !newPassphrase) {
          toast(t("settings.sync.e2ee.passphraseRequired"), "error");
          return;
        }
        if (newPassphrase !== confirmPassphrase) {
          toast(t("settings.sync.e2ee.rotateMismatch"), "error");
          return;
        }
        await runWithButtonState($("btnRotateE2eeConfirm"), t("settings.sync.state.syncing"), async () => {
          const res = await rotateE2eePassphrase?.({ oldPassphrase, newPassphrase });
          if (!res?.ok) {
            if (res?.rotationPending && res?.remoteCommitted) {
              toast(t("settings.sync.e2ee.rotatePending"), "warning");
              void refreshSyncStatusLine();
              return;
            }
            const msg =
              res?.reason === "e2ee_decrypt_failed"
                ? t("settings.sync.e2ee.decryptFailed")
                : t("settings.sync.importFail", { reason: res?.reason || "rotate" });
            toast(msg, "error");
            return;
          }
          closeModal();
          toast(t("settings.sync.e2ee.rotateDone"));
          render();
          void refreshSyncStatusLine();
        });
      });
    }

    async function openSnapshotsModal() {
      const cfg = applySyncSettingsFromForm();
      if (!cfg.url) {
        toast(t("settings.sync.testFail", { reason: "no_url" }), "error");
        return;
      }
      const transportCfg = toTransportConfig(cfg);
      const res = await httpGetSnapshots?.(transportCfg);
      if (!res?.ok) {
        const reason = res?.reason === "unauthorized" ? t("settings.sync.unauthorized") : res?.reason || "error";
        toast(t("settings.sync.testFail", { reason }), "error");
        return;
      }
      const snapshots = res.snapshots || [];
      const modalHtml = html`
        <h2>${t("settings.sync.snapshots.title")}</h2>
        <div class="section settings-sync-device-list" id="syncSnapshotsList"></div>
        <div class="actions">
          <button type="button" id="btnSyncSnapshotsClose" class="icon-btn">${t("common.cancel")}</button>
        </div>
      `;
      openModal(modalHtml);
      const container = $("syncSnapshotsList");
      if (container) {
        container.replaceChildren();
        if (!snapshots.length) {
          const empty = document.createElement("p");
          empty.className = "settings-sync-hint";
          empty.textContent = t("settings.sync.snapshots.empty");
          container.appendChild(empty);
        } else {
          let restoringSnapshot = false;
          for (const snap of snapshots) {
            const kb = snap.bytes < 1024 ? `${snap.bytes} B` : `${(snap.bytes / 1024).toFixed(1)} KB`;
            const mode = t(snap.encrypted ? "settings.sync.health.encrypted" : "settings.sync.health.plaintext");
            const row = document.createElement("div");
            row.className = "row-inline settings-sync-device-row";
            const name = document.createElement("span");
            name.className = "settings-sync-device-name";
            name.textContent = `rev ${snap.revision} · ${mode}`;
            const seen = document.createElement("span");
            seen.className = "settings-sync-device-seen";
            seen.textContent = `${snap.createdAt ? formatSyncTime(snap.createdAt) : "-"} · ${kb}`;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "icon-btn btn-snap-restore";
            btn.textContent = t("settings.sync.snapshots.restore");
            btn.addEventListener("click", async () => {
              if (restoringSnapshot || !snap.id || !confirm(t("settings.sync.snapshots.restoreConfirm"))) return;
              restoringSnapshot = true;
              try {
                await runWithButtonState(btn, t("settings.sync.state.syncing"), async () => {
                  const restored = await httpRestoreSnapshot?.(transportCfg, snap.id);
                  if (!restored?.ok) {
                    toast(t("settings.sync.importFail", { reason: restored?.reason || "restore" }), "error");
                    return;
                  }
                  const pullRes = await pullNow?.("snapshot_restore");
                  if (pullRes?.reason === "doc_conflict") {
                    openSyncConflictModal();
                    void refreshSyncStatusLine();
                    return;
                  }
                  if (pullRes && pullRes.ok === false) {
                    toast(t("settings.sync.importFail", { reason: pullRes.reason || "pull" }), "error");
                    void refreshSyncStatusLine();
                    return;
                  }
                  closeModal();
                  render();
                  toast(t("settings.sync.snapshots.restoreDone", { revision: restored.revision }));
                });
              } finally {
                restoringSnapshot = false;
              }
            });
            row.append(name, seen, btn);
            container.appendChild(row);
          }
        }
      }
      $("btnSyncSnapshotsClose")?.addEventListener("click", () => closeModal());
    }

    function bindButtons() {
      $("btnSyncDiagnostics")?.addEventListener("click", async () => {
        await runWithButtonState($("btnSyncDiagnostics"), t("settings.sync.diagnosticsExporting"), async () => {
          try {
            const state = await reloadSyncState();
            const outbox = await getOutboxSummary();
            const report = buildSyncDiagnosticReport({ state, outbox, settings: getData().settings });
            downloadJsonFile(`homepage-diagnostics-${Date.now()}.json`, report);
            toast(t("settings.sync.diagnosticsExported"));
          } catch (error) {
            toast(t("settings.sync.diagnosticsFailed", { reason: error?.message || "export_failed" }), "error");
          }
        });
      });
      $("btnSyncTestServer")?.addEventListener("click", async () => {
        const btn = $("btnSyncTestServer");
        await runWithButtonState(btn, t("settings.sync.testing"), async () => {
          const cfg = applySyncSettingsFromForm();
          const transportCfg = toTransportConfig(cfg);
          const baseUrl = transportCfg.baseUrl;
          const token = transportCfg.token;
          if (!baseUrl) {
            toast(t("settings.sync.testFail", { reason: "no_url" }), "error");
            return;
          }
          // 先 health（可达性 + 是否需要鉴权），再 pull state（404 表示空库也算鉴权通过）
          const health = await httpHealth(transportCfg);
          if (!health.ok && health.reason === "network_error") {
            toast(
              t("settings.sync.testFail", {
                reason: `network_error · ${health.error || "服务未启动？"}`,
              }),
              "error",
            );
            return;
          }
          const pull = await httpPullState(transportCfg);
          if (pull.reason === "unauthorized") {
            const need = health?.body?.authRequired === true;
            toast(
              need || !token
                ? t("settings.sync.unauthorized")
                : t("settings.sync.testFail", { reason: "unauthorized · Token 不正确" }),
              "error",
            );
            return;
          }
          if (pull.ok || pull.reason === "no_remote") {
            toast(t("settings.sync.testOk"));
            if (ensureDevicePairing) await ensureDevicePairing();
            void refreshSyncDevices();
            return;
          }
          const detail = [pull.reason, pull.error, pull.status != null ? `HTTP ${pull.status}` : ""]
            .filter(Boolean)
            .join(" · ");
          toast(t("settings.sync.testFail", { reason: detail || health.reason || "error" }), "error");
        }).catch((e) => {
          console.warn("sync server test failed", e);
          toast(t("settings.sync.testFail", { reason: e?.message || "error" }), "error");
        });
      });

      void refreshSyncStatusLine();
      $("btnSyncRefreshDevices")?.addEventListener("click", () => void refreshSyncDevices());
      $("btnSyncNow")?.addEventListener("click", async () => {
        const btn = $("btnSyncNow");
        const originalLabel = btn?.textContent || t("settings.sync.now");
        if (btn) {
          btn.disabled = true;
          btn.setAttribute("aria-busy", "true");
          btn.textContent = t("settings.sync.state.syncing");
        }
        toast(t("settings.sync.state.syncing"));
        try {
          const prevEnabled = !!getData().settings.syncEnabled;
          const prevUrl = getData().settings.syncServerUrl || "";
          const prevToken = getData().settings.syncServerToken || "";
          const cfg = applySyncSettingsFromForm();
          if (!cfg.enabled) {
            toast(t("settings.sync.state.off"), "warning");
            void refreshSyncStatusLine();
            return;
          }
          if (!cfg.url) {
            toast(t("settings.sync.testFail", { reason: "no_url" }), "error");
            void refreshSyncStatusLine();
            return;
          }
          await persistData();
          cancelScheduledPush();
          refreshSyncInterval();
          const serverChanged = prevUrl !== cfg.url || prevToken !== cfg.token || prevEnabled !== cfg.enabled;
          if (serverChanged) {
            await onSyncEnabledChanged(true);
            const st = getSyncStatus();
            if (st.status === "need_setup") {
              setConflictButtonVisible(true);
              toast(t("settings.sync.state.conflict"), "warning");
            } else if (st.status === "device_retired") {
              toast(t("settings.sync.testFail", { reason: st.lastError || "device_retired" }), "error");
            } else if (String(st.lastError || "").includes("unauthorized"))
              toast(t("settings.sync.unauthorized"), "error");
            else if (st.status === "error" && st.lastError)
              toast(t("settings.sync.testFail", { reason: st.lastError }), "error");
            else if (st.status === "quota") toast(t("settings.sync.state.quota"), "warning");
            else toast(t("settings.sync.nowOk"));
          } else {
            const pull = await pullNow("manual");
            if (pull?.reason === "doc_conflict") {
              setConflictButtonVisible(true);
              openSyncConflictModal();
              void refreshSyncStatusLine();
              return;
            }
            if (pull?.reason === "unauthorized") {
              toast(t("settings.sync.unauthorized"), "error");
              void refreshSyncStatusLine();
              return;
            }
            if (pull?.reason === "device_retired") {
              const st = getSyncStatus();
              toast(t("settings.sync.testFail", { reason: st.lastError || "device_retired" }), "error");
              void refreshSyncStatusLine();
              return;
            }
            if (pull?.reason === "e2ee_passphrase_required" || pull?.reason === "e2ee_decrypt_failed") {
              toast(
                t(
                  pull.reason === "e2ee_passphrase_required"
                    ? "settings.sync.e2ee.passphraseRequired"
                    : "settings.sync.e2ee.decryptFailed",
                ),
                "error",
              );
              void refreshSyncStatusLine();
              return;
            }
            if (pull?.reason === "network_error" || pull?.reason === "no_url") {
              toast(
                t("settings.sync.testFail", {
                  reason: (pull.reason || "") + (pull.error ? ` · ${pull.error}` : ""),
                }),
                "error",
              );
              void refreshSyncStatusLine();
              return;
            }
            if (pull && pull.ok === false) {
              toast(
                t("settings.sync.testFail", {
                  reason: (pull.reason || "pull_failed") + (pull.error ? ` · ${pull.error}` : ""),
                }),
                "error",
              );
              void refreshSyncStatusLine();
              return;
            }
            const res = await pushNow("manual");
            if (res?.reason === "doc_conflict") {
              setConflictButtonVisible(true);
              openSyncConflictModal();
            } else if (res?.reason === "sync_quota_total" || res?.reason === "payload_too_large")
              toast(
                t("settings.sync.tooLarge", {
                  size: Math.round((getSyncStatus().maxRequestBytes || 16 * 1024 * 1024) / 1024 / 1024),
                }),
                "warning",
              );
            else if (res?.reason === "unauthorized") {
              toast(t("settings.sync.unauthorized"), "error");
            } else if (res?.reason === "device_retired") {
              const st = getSyncStatus();
              toast(t("settings.sync.testFail", { reason: st.lastError || "device_retired" }), "error");
            } else if (res?.reason === "e2ee_passphrase_required" || res?.reason === "e2ee_decrypt_failed") {
              toast(
                t(
                  res.reason === "e2ee_passphrase_required"
                    ? "settings.sync.e2ee.passphraseRequired"
                    : "settings.sync.e2ee.decryptFailed",
                ),
                "error",
              );
            } else if (res?.reason === "network_error" || res?.reason === "no_url") {
              const r = res?.reason || "error";
              const err = res?.error || "";
              toast(t("settings.sync.testFail", { reason: err ? `${r} · ${err}` : r }), "error");
            } else if (res && res.ok === false) {
              toast(t("settings.sync.importFail", { reason: res.reason || "push" }), "error");
            } else toast(t("settings.sync.nowOk"));
          }
          await refreshSyncStatusLine();
          render();
          void refreshSyncDevices();
        } catch (e) {
          toast(t("settings.sync.importFail", { reason: e?.message || "sync" }), "error");
        } finally {
          const live = $("btnSyncNow");
          if (live) {
            live.disabled = false;
            live.removeAttribute("aria-busy");
            live.textContent = originalLabel;
          }
        }
      });
      $("btnSyncResolveConflict")?.addEventListener("click", () => openSyncConflictModal());
      $("btnSyncRotateE2ee")?.addEventListener("click", () => openRotateE2eeModal());
      $("btnSyncSnapshots")?.addEventListener("click", () => {
        const btn = $("btnSyncSnapshots");
        if (btn) {
          void runWithButtonState(btn, t("settings.sync.devices.loading"), () => openSnapshotsModal());
        } else {
          void openSnapshotsModal();
        }
      });
    }

    return {
      openSyncConflictModal,
      applySyncSettingsFromForm,
      refreshSyncStatusLine,
      refreshSyncDevices,
      bindButtons,
    };
  }

  return { createSyncSettingsPanel };
})();

// ESM 构建（Chrome/Safari）从这里取；Firefox 拼接时会剥掉 export，改用上面的全局变量。
export const createSyncSettingsPanel = HomepageSyncSettingsPanel.createSyncSettingsPanel;
