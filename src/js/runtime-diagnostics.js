import { getChromeApi } from "./shared-utils.js";

export const DEBUG_LOG_KEY = "homepage_debug_log";
export const DEBUG_PERSIST_KEY = "homepage_debug_persist";
export const DEFAULT_MAX_DEBUG_LOG_ENTRIES = 200;

/** 日志入库及导出共用脱敏，凭据字段、请求授权头和网址中的认证信息都不保留。 */
export function sanitizeDiagnosticValue(value, secrets = []) {
  const hidden = "[已隐藏]";
  const redact = (entry, depth = 0) => {
    if (depth > 12) return "[已截断]";
    if (typeof entry === "string") {
      let text = entry.replace(/\b(Bearer|Device)\s+[^\s"'<>]+/gi, "$1 " + hidden);
      text = text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1" + hidden + "@");
      text = text.replace(
        /([?&](?:[^=&\s]*(?:token|password|passphrase|secret|key)[^=&\s]*)=)[^&#\s]*/gi,
        "$1" + hidden,
      );
      text = text.replace(
        /((?:token|password|passphrase|secret|authorization|credential)\s*[=:]\s*)[^\s,;]+/gi,
        "$1" + hidden,
      );
      for (const secret of secrets.filter((item) => typeof item === "string" && item))
        text = text.split(secret).join(hidden);
      return text.slice(0, 4000);
    }
    if (Array.isArray(entry)) return entry.slice(0, 200).map((item) => redact(item, depth + 1));
    if (!entry || typeof entry !== "object") return entry;
    return Object.fromEntries(
      Object.entries(entry).map(([key, item]) => [
        key,
        /token|password|passphrase|secret|authorization|rotation|credential|cookie|recovery/i.test(key)
          ? hidden
          : redact(item, depth + 1),
      ]),
    );
  };
  return redact(value);
}

/**
 * 创建运行时诊断与调试管理器
 * @param {Object} [options]
 * @param {Storage} [options.storage] 存储后端（默认全局 localStorage）
 * @param {Function} [options.getApi] 获取 Chrome/WebExtension API（默认 getChromeApi）
 * @param {Object} [options.location] 位置信息对象（默认全局 window?.location）
 * @param {number} [options.maxEntries] 最大日志条数（默认 200）
 * @param {Console} [options.logger] 日志输出对象（默认 console）
 */
export function createRuntimeDiagnostics(options = {}) {
  const getStorage = () => {
    if (options.storage) return options.storage;
    if (typeof localStorage !== "undefined") return localStorage;
    return null;
  };

  const getApi = options.getApi || getChromeApi;
  const maxEntries = options.maxEntries || DEFAULT_MAX_DEBUG_LOG_ENTRIES;
  const logger = options.logger || console;

  function shouldDebugPersist() {
    try {
      const storage = getStorage();
      return storage?.getItem(DEBUG_PERSIST_KEY) === "1";
    } catch (e) {
      logger.warn("shouldDebugPersist failed", e);
      return false;
    }
  }

  function debugLog(event, payload = {}) {
    const entry = { ts: Date.now(), event, payload: sanitizeDiagnosticValue(payload) };
    try {
      const storage = getStorage();
      if (storage) {
        const raw = storage.getItem(DEBUG_LOG_KEY);
        const list = raw ? JSON.parse(raw) : [];
        list.unshift(entry);
        storage.setItem(DEBUG_LOG_KEY, JSON.stringify(list.slice(0, maxEntries)));
      }
    } catch (_err) {
      // 存储满或被禁用为预期边缘，不打断业务
    }
    if (shouldDebugPersist()) {
      logger.log("[debug]", entry);
    }
    return entry;
  }

  function getRuntimeInfo() {
    const api = getApi();
    const loc = options.location || (typeof window !== "undefined" ? window.location : null);
    return {
      runtimeId: api?.runtime?.id || "",
      href: loc?.href || "",
      origin: loc?.origin || "",
    };
  }

  function getAppVersion() {
    const api = getApi();
    try {
      const version = api?.runtime?.getManifest?.()?.version;
      return version ? String(version) : "";
    } catch (e) {
      logger.warn("getAppVersion failed", e);
      return "";
    }
  }

  function getDebugLogs() {
    try {
      const storage = getStorage();
      const raw = storage?.getItem(DEBUG_LOG_KEY);
      const logs = raw ? JSON.parse(raw) : [];
      return Array.isArray(logs) ? logs : [];
    } catch (_e) {
      return [];
    }
  }

  function clearDebugLogs() {
    try {
      const storage = getStorage();
      storage?.removeItem(DEBUG_LOG_KEY);
      return true;
    } catch (_e) {
      return false;
    }
  }

  /** 只导出状态摘要及日志，主页、书签与口令恢复记录不进入诊断文档。 */
  function buildSyncDiagnosticReport({ state = {}, outbox = [], settings = {}, now = Date.now() } = {}) {
    const secrets = [settings.syncServerToken, settings.syncDeviceSecret, settings.syncE2eePassphrase];
    return sanitizeDiagnosticValue(
      {
        schema: "homepage.sync.diagnostics.v1",
        exportedAt: new Date(now).toISOString(),
        appVersion: getAppVersion(),
        runtime: getRuntimeInfo(),
        sync: {
          enabled: !!settings.syncEnabled,
          status: state.status || "off",
          lastError: state.lastError || "",
          lastPullAt: state.lastPullAt || 0,
          lastPushAt: state.lastPushAt || 0,
          remoteRevision: state.lastRemoteRevision || 0,
          remoteEpoch: state.lastRemoteEpoch || 0,
        },
        outbox: outbox.map((item) => ({
          attempts: item.attempts,
          maxAttempts: item.maxAttempts,
          nextRetryAtMs: item.nextRetryAtMs,
          lastError: item.lastError,
        })),
        logs: getDebugLogs()
          .filter((entry) => entry && typeof entry === "object")
          .map((entry) => ({
            ts: entry.ts,
            event: entry.event,
            payload: entry.payload,
          })),
      },
      secrets,
    );
  }

  return {
    debugLog,
    getRuntimeInfo,
    getAppVersion,
    shouldDebugPersist,
    getDebugLogs,
    clearDebugLogs,
    buildSyncDiagnosticReport,
  };
}
