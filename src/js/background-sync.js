/** 后台同步使用持久待办与浏览器闹钟恢复，首页全部关闭后仍能发送已保存的修改。 */
import { callExtensionApi } from "./shared-utils.js";
import { loadDataFromArea, saveData } from "./storage.js";
import {
  cancelOutboxRetry,
  cancelScheduledPush,
  flushOutbox,
  initSyncEngine,
  pushNow,
  reloadSyncState,
} from "./sync_engine.js";
import { SYNC_OUTBOX_KEY } from "./sync_policy.js";

var HomepageBackgroundSync = (() => {
  const pendingKey = "homepage_background_sync";
  const alarmName = "homepage_background_sync";

  function createBackgroundSync({ api, delayMs = 800, logger = console } = {}) {
    let current = null;
    let timer = null;
    let active = null;
    let pendingChain = Promise.resolve();
    const area = api?.storage?.local;
    const get = (keys) => callExtensionApi(api, area, "get", [keys]);
    const set = (values) => callExtensionApi(api, area, "set", [values]);
    const serialPending = (task) => {
      const next = pendingChain.then(task, task);
      pendingChain = next.catch(() => {});
      return next;
    };

    async function configureAlarm(enabled) {
      if (!api?.alarms) return;
      if (enabled) await api.alarms.create(alarmName, { delayInMinutes: 1, periodInMinutes: 1 });
      else await api.alarms.clear(alarmName);
    }

    async function wake() {
      if (active) return active;
      active = (async () => {
        await pendingChain;
        current = await loadDataFromArea();
        if (!current?.settings?.syncEnabled) {
          await configureAlarm(false);
          return { ok: true, skipped: true };
        }
        await configureAlarm(true);
        const saved = await get([pendingKey, SYNC_OUTBOX_KEY]);
        const pending = saved[pendingKey];
        if (pending?.blocked) return { ok: false, reason: pending.blocked };
        if (!pending && !saved[SYNC_OUTBOX_KEY]?.length) return { ok: true, skipped: true };
        // 首页存活时由页面引擎处理，避免后台与手动同步交替抢锁、反复改写状态。
        if (api.tabs?.query && api.runtime?.getURL) {
          const tabs = await callExtensionApi(api, api.tabs, "query", [{}]);
          const homepage = api.runtime.getURL("newtab.html");
          if (tabs.some((tab) => tab.url?.startsWith(homepage))) return { ok: true, deferredToPage: true };
        }
        initSyncEngine({
          backgroundMode: true,
          getData: () => current,
          setData: (next) => {
            current = next;
          },
          // 等待共享同步锁后重新读取，后台休眠或其它页面写入不能留下陈旧整库。
          beforeOperation: async () => {
            const latest = await loadDataFromArea();
            if (!latest) throw new Error("background_storage_unavailable");
            current = latest;
          },
          saveLocal: (next, options) => saveData(next, false, options),
        });
        const state = await reloadSyncState();
        if (
          ["need_setup", "device_retired"].includes(state.status) ||
          (!pending &&
            ["unauthorized", "e2ee_passphrase_required", "e2ee_decrypt_failed", "payload_too_large"].includes(
              state.lastError,
            ))
        )
          return { ok: false, reason: state.lastError || state.status };
        const result = pending ? await pushNow("background") : await flushOutbox();
        if (
          !result.ok &&
          ["unauthorized", "e2ee_passphrase_required", "e2ee_decrypt_failed", "payload_too_large"].includes(
            result.reason,
          )
        )
          await serialPending(async () => {
            const latest = await get([pendingKey]);
            if (pending && latest[pendingKey]?.id === pending.id)
              await set({ [pendingKey]: { ...pending, blocked: result.reason } });
          });
        if (result.ok)
          await serialPending(async () => {
            const latest = await get([pendingKey]);
            if (latest[pendingKey]?.id === pending?.id) await set({ [pendingKey]: null });
          });
        logger.info("[sync] 后台同步完成", { ok: result.ok, reason: result.reason || "", pendingId: pending?.id });
        return result;
      })().finally(() => {
        active = null;
        cancelOutboxRetry();
        cancelScheduledPush();
      });
      return active;
    }

    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void wake().catch((error) => logger.warn("[sync] 后台同步失败", error?.message));
      }, delayMs);
      timer.unref?.();
    }

    async function markPending(data) {
      if (!data?.settings?.syncEnabled) {
        await configureAlarm(false);
        return;
      }
      await serialPending(() =>
        set({
          [pendingKey]: {
            id: globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random(),
            updatedAt: Number(data.lastUpdated) || Date.now(),
          },
        }),
      );
      await configureAlarm(true);
      schedule();
    }

    function start() {
      if (!area) return;
      api.storage.onChanged?.addListener((changes, areaName) => {
        const data = changes?.homepage_data?.newValue;
        if (areaName !== "local" || !data) return;
        const source = data._syncMeta?.lastWriteSource;
        if (source === "sync_meta" || source === "sync_merge") return;
        void markPending(data).catch((error) => logger.warn("[sync] 保存后台待办失败", error?.message));
      });
      api.alarms?.onAlarm?.addListener((alarm) => {
        if (alarm.name === alarmName) void wake().catch((error) => logger.warn("[sync] 后台唤醒失败", error?.message));
      });
      api.runtime?.onStartup?.addListener(() => {
        void wake().catch((error) => logger.warn("[sync] 启动恢复失败", error?.message));
      });
      api.tabs?.onRemoved?.addListener(schedule);
      void wake().catch((error) => logger.warn("[sync] 恢复后台待办失败", error?.message));
    }

    return {
      start,
      wake,
      markPending,
      stop: () => {
        clearTimeout(timer);
        cancelOutboxRetry();
        cancelScheduledPush();
      },
    };
  }

  return { createBackgroundSync };
})();

export const createBackgroundSync = HomepageBackgroundSync.createBackgroundSync;
