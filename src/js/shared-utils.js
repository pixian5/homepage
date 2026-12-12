/**
 * 共享工具模块
 * 被 storage.js、popup.js、app.js 等共享，避免重复实现。
 */

/** @type {Set<string>} */
export const SAFE_URL_PROTOCOLS = new Set(["http:", "https:", "ftp:"]);

export const RECENT_GROUP_ID = "__recent__";

/**
 * 语言标签归一化
 * @param {string} input
 * @returns {string}
 */
export function normalizeLanguage(input) {
  if (!input) return "";
  const raw = String(input).trim().replace(/_/g, "-").toLowerCase();
  if (!raw) return "";
  if (raw === "zh" || raw.startsWith("zh-hans") || raw.startsWith("zh-cn") || raw.startsWith("zh-sg")) return "zh-CN";
  if (raw.startsWith("zh-hant") || raw.startsWith("zh-tw") || raw.startsWith("zh-hk") || raw.startsWith("zh-mo"))
    return "zh-TW";
  if (raw.startsWith("ja")) return "ja";
  if (raw.startsWith("ko")) return "ko";
  if (raw.startsWith("de")) return "de";
  if (raw.startsWith("fr")) return "fr";
  if (raw.startsWith("es")) return "es";
  if (raw.startsWith("en")) return "en";
  return "";
}

/**
 * 检测系统语言
 * @returns {string}
 */
export function detectSystemLanguage() {
  try {
    const locale = Intl?.DateTimeFormat?.().resolvedOptions?.().locale || "";
    return normalizeLanguage(locale);
  } catch (_e) {
    return "";
  }
}

/**
 * 检测浏览器语言
 * @param {string[]} supportedLanguages
 * @returns {string}
 */
export function detectBrowserLanguage(supportedLanguages) {
  const api = getChromeApi();
  const browserNavigator = globalThis.navigator;
  const candidates = [
    api?.i18n?.getUILanguage?.(),
    browserNavigator?.language,
    ...(Array.isArray(browserNavigator?.languages) ? browserNavigator.languages : []),
  ];
  for (const candidate of candidates) {
    const normalized = normalizeLanguage(candidate);
    if (supportedLanguages.includes(normalized)) return normalized;
  }
  return "";
}

/**
 * 获取首选语言
 * @param {string[]} [supportedLanguages]
 * @returns {string}
 */
export function detectPreferredLanguage(supportedLanguages = ["zh-CN", "zh-TW", "en"]) {
  const systemLanguage = detectSystemLanguage();
  if (supportedLanguages.includes(systemLanguage)) return systemLanguage;
  const browserLanguage = detectBrowserLanguage(supportedLanguages);
  if (supportedLanguages.includes(browserLanguage)) return browserLanguage;
  return "zh-CN";
}

/**
 * 获取浏览器 API（兼容 Chrome / Firefox / Safari）
 * @returns {typeof chrome | null}
 */
export function getChromeApi() {
  if (typeof chrome !== "undefined") return chrome;
  if (typeof browser !== "undefined") return browser;
  return null;
}

/**
 * localStorage 支撑的 chrome.storage 兼容层（纯 Web / PWA 模式回退）。
 * 实现 chrome.storage.StorageArea 语义（get 支持 string/array/object/null），
 * 同时兼容回调与 Promise 两种调用形态（与 Firefox hybrid 一致），值经 JSON 序列化。
 */
function createLocalStorageArea() {
  // 只有键确实不存在才返回 undefined。拒绝访问与解析失败必须进入已有的读失败保护。
  const readKey = (key) => {
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      // 原生解析异常可能带出原文片段，诊断中只记录键名。
      throw new Error(`storage_invalid_json: ${key}`);
    }
  };
  const area = {
    async get(keys, callback) {
      let result = {};
      if (keys === null || keys === undefined) {
        // 全量读取（与 chrome.storage 语义一致）
        for (let i = 0; i < localStorage.length; i += 1) {
          const key = localStorage.key(i);
          const value = readKey(key);
          if (value !== undefined) result[key] = value;
        }
      } else if (typeof keys === "string") {
        const value = readKey(keys);
        if (value !== undefined) result[keys] = value;
      } else if (Array.isArray(keys)) {
        for (const key of keys) {
          const value = readKey(key);
          if (value !== undefined) result[key] = value;
        }
      } else if (typeof keys === "object") {
        // 对象形态：缺失键使用调用方给出的默认值
        result = { ...keys };
        for (const key of Object.keys(keys)) {
          const value = readKey(key);
          if (value !== undefined) result[key] = value;
        }
      }
      if (typeof callback === "function") {
        try {
          callback(result);
        } catch (_e) {
          // 回调异常不阻断 Promise 返回
        }
      }
      return result;
    },
    async set(obj, callback) {
      // 写入失败时只拒绝 Promise，不调用成功回调，避免两种签名抢先报告成功。
      for (const [key, value] of Object.entries(obj || {})) {
        try {
          localStorage.setItem(key, JSON.stringify(value));
        } catch (err) {
          // 保留异常类型，浏览器本地化错误文案可能不含英文 quota。
          throw new Error(`${err?.name || "StorageError"}: ${key}`);
        }
      }
      callback?.();
    },
    async remove(keys, callback) {
      for (const key of Array.isArray(keys) ? keys : [keys]) localStorage.removeItem(key);
      callback?.();
    },
    async clear(callback) {
      localStorage.clear();
      callback?.();
    },
  };
  return area;
}

/** 缓存的 Web 回退存储层（同一页面内复用，保证引用稳定） */
let _webFallbackArea = null;

/**
 * 纯 Web / PWA 模式下注册离线 Service Worker（幂等）：
 * 仅在非扩展环境（无 runtime.id）且浏览器支持 serviceWorker 时注册，
 * 扩展环境自带打包资源，注册无意义。
 * @param {string} [swUrl] 相对当前页面的 SW 脚本地址，默认 "sw.js"
 * @returns {Promise<boolean>} 是否发起注册
 */
export async function registerServiceWorkerIfNeeded(swUrl = "sw.js") {
  try {
    const api = getChromeApi();
    if (api?.runtime?.id) return false; // 扩展环境
    if (typeof navigator === "undefined" || !navigator.serviceWorker) return false;
    if (typeof window === "undefined" || !window.location) return false;
    // 仅安全上下文（https / localhost）允许注册
    if (!window.isSecureContext) return false;
    await navigator.serviceWorker.register(swUrl);
    console.info("[homepage] PWA 就绪：离线缓存已启用（Service Worker）");
    return true;
  } catch (e) {
    console.warn("[homepage] Service Worker 注册失败（离线功能不可用，应用仍可在线使用）:", e?.message || e);
    return false;
  }
}

/**
 * 当前存储模式：
 * - "extension"：扩展环境（chrome.storage 可用）；
 * - "web-local"：纯 Web / PWA 模式，回退到 window.localStorage；
 * - "memory"：两者皆不可用（极端环境），调用方自行兜底。
 * @returns {"extension"|"web-local"|"memory"}
 */
export function getStorageMode() {
  const api = getChromeApi();
  if (api?.storage?.local) return "extension";
  try {
    if (globalThis.localStorage) return "web-local";
  } catch {
    // 部分浏览器在读取 localStorage 属性本身时就会拒绝访问。
    return "memory";
  }
  return "memory";
}

/**
 * 获取存储区域
 * 纯 Web / PWA 模式（无扩展 API 直接打开页面）下无缝回退到 window.localStorage，
 * 扩展环境行为完全不变。
 * @param {boolean} useSync
 * @returns {chrome.storage.StorageArea | null}
 */
export function storageArea(useSync) {
  const api = getChromeApi();
  if (api?.storage) {
    return useSync ? api.storage.sync : api.storage.local;
  }
  if (getStorageMode() !== "web-local") return null;
  if (!_webFallbackArea) {
    _webFallbackArea = createLocalStorageArea();
  }
  return _webFallbackArea;
}

let homepageWriteChain = Promise.resolve();

/** 同源各页面共用写锁；缺少浏览器锁接口的环境至少保证本执行上下文串行。 */
export function withHomepageDataLock(task) {
  const locks = globalThis.navigator?.locks;
  if (typeof locks?.request === "function") return locks.request("homepage_data_write", task);
  const pending = homepageWriteChain.then(task, task);
  homepageWriteChain = pending.catch(() => {});
  return pending;
}

/**
 * 调用扩展异步 API，同时兼容回调形态（Chrome）与 Promise 形态（Firefox / Safari）。
 * 优先传回调以读取 runtime.lastError；若同时返回 Promise 或因参数校验同步抛错，
 * 则无缝回退无回调参数调用并接管 Promise，避免未捕获异常或漏读 lastError。
 * @param {typeof chrome | null} api
 * @param {object | null | undefined} target
 * @param {string} methodName
 * @param {Array<any>} [args]
 * @returns {Promise<any>}
 */
export function callExtensionApi(api, target, methodName, args = []) {
  const method = target?.[methodName];
  if (typeof method !== "function") {
    return Promise.reject(new Error(`Missing extension API: ${methodName}`));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(err?.message || String(err)));
    };
    const callback = (result) => {
      const lastErr = api?.runtime?.lastError;
      if (lastErr) return finishReject(lastErr);
      finishResolve(result);
    };

    try {
      const maybePromise = method.apply(target, [...args, callback]);
      if (typeof maybePromise?.then === "function") {
        maybePromise.then(
          (value) => {
            const lastErr = api?.runtime?.lastError;
            if (lastErr) return finishReject(lastErr);
            finishResolve(value);
          },
          (err) => finishReject(err),
        );
      }
    } catch (firstError) {
      // Firefox / Safari 的 browser.* Promise-only 封装可能在传入额外 callback 时同步抛错
      try {
        const retryResult = method.apply(target, args);
        if (typeof retryResult?.then === "function") {
          retryResult.then(finishResolve, finishReject);
        } else {
          finishResolve(retryResult);
        }
      } catch (_retryError) {
        finishReject(firstError);
      }
    }
  });
}

/**
 * 判断 saveData 返回值是否为“配额自动裁剪后已成功写入”的非阻断警告哨兵。
 * @param {unknown} err
 * @returns {boolean}
 */
export function isLocalTrimWarning(err) {
  return typeof err === "string" && err.startsWith("local_trimmed_");
}

/**
 * 获取最后一个 runtime 错误
 * @returns {chrome.runtime.LastError | null}
 */
export function getLastError() {
  const api = getChromeApi();
  return api?.runtime?.lastError || null;
}

/**
 * 估算 JSON 序列化后的字节大小
 * @param {any} value
 * @returns {number}
 */
export function estimateBytes(value) {
  const str = JSON.stringify(value);
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str).length;
  }
  return str.length;
}

/**
 * 清理数据以适应同步存储配额
 * @param {any} data
 * @param {number} iconDataMaxLength
 * @returns {any}
 */
export function sanitizeForSync(data, iconDataMaxLength) {
  const clone = typeof structuredClone === "function" ? structuredClone(data) : JSON.parse(JSON.stringify(data));
  if (clone.settings) {
    if (clone.settings.backgroundType === "custom") {
      clone.settings.backgroundCustom = "";
    }
  }
  clone.backups = [];
  for (const node of Object.values(clone.nodes || {})) {
    if (node.iconType === "upload" && node.iconData && node.iconData.length > iconDataMaxLength) {
      node.iconData = "";
      node.iconType = "auto";
    }
  }
  return clone;
}

/**
 * 从存储区域读取指定 key（空区域安全：返回 undefined；兼容回调与 Promise-only）
 * @param {chrome.storage.StorageArea} area
 * @param {string} key
 * @returns {Promise<any>}
 */
export function storageGet(area, key) {
  if (!area) return Promise.resolve(undefined);
  return callExtensionApi(getChromeApi(), area, "get", [key])
    .then((res) => res?.[key])
    .catch(() => undefined);
}

/**
 * 写入存储区域（空区域安全：返回错误串；兼容回调与 Promise-only）
 * @param {chrome.storage.StorageArea} area
 * @param {object} obj
 * @returns {Promise<string | null>}
 */
export function storageSet(area, obj) {
  if (!area) return Promise.resolve("no_storage_area");
  return callExtensionApi(getChromeApi(), area, "set", [obj])
    .then(() => null)
    .catch((err) => err?.message || String(err));
}

/**
 * 规范化 URL，仅允许安全协议
 * @param {string} input
 * @returns {string}
 */
export function normalizeUrl(input) {
  if (!input) return "";
  try {
    const url = new URL(input);
    if (!SAFE_URL_PROTOCOLS.has(url.protocol)) return "";
    return url.href;
  } catch (_e) {
    try {
      const url = new URL(`https://${input}`);
      if (!SAFE_URL_PROTOCOLS.has(url.protocol)) return "";
      return url.href;
    } catch (_e2) {
      return "";
    }
  }
}

/**
 * 标准化 URL 并支持指定回退协议（默认 https）
 * @param {string} input
 * @param {string} [scheme="https"]
 * @returns {string}
 */
export function normalizeUrlWithScheme(input, scheme = "https") {
  if (!input) return "";
  const raw = String(input).trim();
  if (!raw) return "";
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw);
  const fallback = scheme || "https";
  const candidate = hasScheme ? raw : `${fallback}://${raw.replace(/^\/+/, "")}`;
  try {
    const url = new URL(candidate);
    if (!SAFE_URL_PROTOCOLS.has(url.protocol)) return "";
    return url.href;
  } catch (_e) {
    return "";
  }
}

/**
 * 检测当前是否为 Safari 浏览器
 * @param {string} [customUa] 可选注入 userAgent，方便测试
 * @returns {boolean}
 */
export function isSafariBrowser(customUa) {
  const ua =
    typeof customUa === "string" ? customUa : (typeof navigator !== "undefined" ? navigator.userAgent : "") || "";
  return /safari/i.test(ua) && !/chrome|crios|chromium|android/i.test(ua);
}

/**
 * 检测扩展运行平台（firefox | safari | chrome）
 * @param {string} [customUa] 可选注入 userAgent
 * @returns {"firefox" | "safari" | "chrome"}
 */
export function detectExtensionPlatform(customUa) {
  const ua =
    typeof customUa === "string" ? customUa : (typeof navigator !== "undefined" ? navigator.userAgent : "") || "";
  if (/firefox/i.test(ua)) return "firefox";
  if (isSafariBrowser(ua)) return "safari";
  return "chrome";
}

/**
 * 将 File/Blob 读取为 DataURL
 * @param {Blob|File} file
 * @returns {Promise<string>}
 */
export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve("");
    if (typeof FileReader === "undefined") return resolve("");
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
