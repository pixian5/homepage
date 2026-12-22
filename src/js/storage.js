/**
 * 存储模块 - 处理浏览器扩展存储操作
 * @module storage
 *
 * @typedef {import('./types.js').HomepageData} HomepageData
 * @typedef {import('./types.js').IconCacheEntry} IconCacheEntry
 */

import { webBackupStore } from "./backup-store.js";
import { ensureAllBookmarksGroup, isAllBookmarksGroup, repairHomepageData } from "./data-utils.js";
import { rebaseHomepageChanges } from "./local-data-merge.js";
import {
  clearSafariStableHomepage,
  readSafariStableHomepage,
  shouldRestoreSafariStableHomepage,
  writeSafariStableHomepage,
} from "./safari_native_storage.js";
import {
  callExtensionApi,
  detectPreferredLanguage,
  estimateBytes,
  getChromeApi,
  normalizeLanguage,
  sanitizeForSync,
  storageArea,
  withHomepageDataLock,
} from "./shared-utils.js";
import { HOMEPAGE_SCHEMA_VERSION } from "./sync_policy.js";

// 供 app/popup 等从 storage 入口复用（避免各处直接依赖 shared-utils 路径不一致）
export { detectPreferredLanguage, getChromeApi, normalizeLanguage };

const ROOT_KEY = "homepage_data";
const ICON_CACHE_KEY = "homepage_icon_cache";
const BG_CACHE_KEY = "homepage_bg_cache";
const SYNC_ITEM_QUOTA_BYTES = 7500;
const ICON_DATA_MAX_LENGTH = 2048;
const MAX_ICON_CACHE_ENTRIES = 500;
const STORAGE_SUPPORTED_LANGUAGES = ["zh-CN", "zh-TW", "en", "ja", "ko", "de", "fr", "es"];
const STORAGE_READ_FAILED = Symbol("storageReadFailed");
// 弱引用随页面数据释放，不把用户数据或凭据额外写到磁盘。
const homepageReadBaselines = new WeakMap();
export const deepClone = (obj) =>
  typeof structuredClone === "function" ? structuredClone(obj) : JSON.parse(JSON.stringify(obj));

export function isStorageReadFailure(data) {
  return !!data?.[STORAGE_READ_FAILED];
}

function markStorageReadFailure(data) {
  Object.defineProperty(data, STORAGE_READ_FAILED, {
    value: true,
    enumerable: false,
    configurable: false,
  });
  return data;
}

function rememberHomepageRead(data) {
  homepageReadBaselines.set(data, deepClone(data));
  return data;
}

/**
 * 默认设置配置
 * @type {Object}
 */
const DEFAULT_SETTINGS = {
  language: "",
  showSearch: true,
  enableSearchEngine: true,
  searchEngineUrl: "https://www.bing.com/search?q=",
  openMode: "current",
  fixedLayout: false,
  fixedCols: 8,
  gridDensity: "standard",
  fontSize: 13,
  toastDuration: 5,
  tooltipEnabled: true,
  emptyHintDisabled: false,
  // 默认纯色：Bing 壁纸每次缓存过期都会重新下载，默认值不该产生网络请求
  backgroundType: "color",
  backgroundColor: "#0b0f14",
  backgroundGradient: "linear-gradient(120deg,#1d2a3b,#0b0f14)",
  backgroundGradientA: "#1d2a3b",
  backgroundGradientB: "#0b0f14",
  backgroundCustom: "",
  backgroundFade: true,
  backgroundOverlayStrength: 0.08,
  iconFetch: true,
  iconThirdPartyFallback: true,
  iconRetryAtSix: true,
  iconRetryHour: 18,
  syncEnabled: false,
  syncTransport: "http",
  syncServerUrl: "",
  syncServerToken: "",
  /** 周期同步间隔：off | 1m | 5m | 15m | 30m | 1h | 6h | 12h | 1d */
  syncInterval: "5m",
  syncE2eeEnabled: false,
  syncE2eePassphrase: "",
  maxBackups: 30,
  keyboardNav: true,
  lastActiveGroupId: "",
  defaultGroupMode: "last",
  defaultGroupId: "",
  theme: "system",
  lastSaveUrl: "",
  lastSaveTs: 0,
  sidebarCollapsed: false,
  sidebarHidden: false,
};

function nowTs() {
  return Date.now();
}

function createDefaultData() {
  const language = detectPreferredLanguage(STORAGE_SUPPORTED_LANGUAGES);
  const data = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    settings: { ...DEFAULT_SETTINGS, language },
    groups: [{ id: "grp_all", name: "全部", order: -1, nodes: [], systemAllGroup: true }],
    nodes: {},
    backups: [],
    lastUpdated: nowTs(),
  };
  ensureAllBookmarksGroup(data);
  return data;
}

function isQuotaError(err) {
  return typeof err === "string" && err.toLowerCase().includes("quota");
}

function trimLocalBackups(data) {
  if (Array.isArray(data.backups) && data.backups.length) {
    data.backups = [];
    return true;
  }
  return false;
}

function trimLocalUploadIcons(data) {
  let changed = false;
  for (const node of Object.values(data.nodes || {})) {
    if (node.iconType === "upload" && node.iconData) {
      node.iconData = "";
      node.iconType = "auto";
      changed = true;
    }
  }
  return changed;
}

function trimLocalBackground(data) {
  if (data.settings?.backgroundType === "custom" && data.settings.backgroundCustom) {
    data.settings.backgroundCustom = "";
    data.settings.backgroundType = "color";
    return true;
  }
  return false;
}

/**
 * @returns {Promise<{ ok: true, value: any } | { ok: false, error: string }>}
 * ok:false = 读失败（不可当「无数据」）；ok:true 且 value undefined = 确实无 key
 */
async function storageGetLocal(area, key) {
  try {
    const result = await callExtensionApi(getChromeApi(), area, "get", [key]);
    return { ok: true, value: result?.[key] };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

async function storageSetLocal(area, obj) {
  try {
    await callExtensionApi(getChromeApi(), area, "set", [obj]);
    return null;
  } catch (error) {
    return error?.message || String(error);
  }
}

async function storageRemoveLocal(area, key) {
  try {
    await callExtensionApi(getChromeApi(), area, "remove", [key]);
    return null;
  } catch (error) {
    return error?.message || String(error);
  }
}

export const CURRENT_SCHEMA_VERSION = HOMEPAGE_SCHEMA_VERSION;

/**
 * 已注册的迁移函数：键为起始版本号，值为将该版本数据升级到下一版本的函数。
 * 新增 schema 升级时，只需在这里追加一个版本号 -> 迁移函数的映射。
 * 每个迁移函数必须返回新数据对象（或原对象），并保证不抛错。
 */
const MIGRATIONS = {
  // v1 -> v2：默认背景从 Bing 壁纸改为纯色。
  // 旧版本把 "bing" 作为默认值写进了数据，无法区分“用户主动选的”和“从没改过”，
  // 按项目约定（开发测试版、可合理重构）统一改为纯色；需要壁纸仍可在设置里重新选。
  1: (data) => {
    if (data?.settings?.backgroundType === "bing") {
      data.settings.backgroundType = "color";
    }
    data.schemaVersion = 2;
    return data;
  },
};

/**
 * 按版本号顺序执行数据迁移。
 * - 没有 schemaVersion 的旧数据直接返回（视为最新）。
 * - 缺失的迁移步骤会被跳过，最终统一抬升到 CURRENT_SCHEMA_VERSION。
 * - 任何迁移函数抛错都会被吞掉，返回当前已迁移到的副本，避免阻塞加载。
 * @param {HomepageData | object} data
 * @returns {HomepageData | object}
 */
export function migrateData(data) {
  if (!data || typeof data !== "object") return data;
  if (!data.schemaVersion) return data;

  let current = deepClone(data);
  let version = Number(data.schemaVersion) || 0;
  const maxSteps = 32; // 防御性上限，避免错误数据导致死循环

  for (let i = 0; i < maxSteps && version < CURRENT_SCHEMA_VERSION; i++) {
    const migrator = MIGRATIONS[version];
    if (typeof migrator !== "function") {
      // 没有对应迁移函数，直接抬升版本号
      version = CURRENT_SCHEMA_VERSION;
      break;
    }
    try {
      current = migrator(current) || current;
      version = Number(current.schemaVersion) || version + 1;
    } catch (_err) {
      // 单步迁移失败：保留已有结果并停止
      version = CURRENT_SCHEMA_VERSION;
      break;
    }
  }

  current.schemaVersion = CURRENT_SCHEMA_VERSION;
  return current;
}

/**
 * 加载本地数据
 * @param {{ onBeforeInternalWrite?: () => void }} [options]
 * @returns {Promise<HomepageData>}
 */
export async function loadData(options = {}) {
  // 首次初始化和迁移会写入主键，也必须与其它标签页的保存互斥。
  return withHomepageDataLock(() => loadHomepageData(options));
}

async function loadHomepageData(options) {
  const onBeforeInternalWrite =
    typeof options?.onBeforeInternalWrite === "function" ? options.onBeforeInternalWrite : null;
  const base = createDefaultData();
  const api = getChromeApi();
  const local = storageArea(false);
  // 无扩展 API 且无 Web 回退存储（极端环境）才退回内存默认值
  if (!local) return markStorageReadFailure(base);
  // 读失败时最多重试 2 次，避免瞬时错误被当成「无数据」并覆盖默认主页
  let got = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    got = await storageGetLocal(local, ROOT_KEY);
    if (got.ok) break;
    console.warn("loadData storage read failed", got.error, "attempt", attempt + 1);
    if (attempt < 2) await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
  }
  if (!got?.ok) {
    // 失败关闭：返回内存默认值，但不写盘，避免冲掉真实数据
    console.error("loadData: storage unreadable, using in-memory defaults without overwrite");
    return markStorageReadFailure(base);
  }
  let data;
  try {
    data = await webBackupStore.hydrate(got.value);
  } catch (error) {
    console.error("[homepage] 历史备份读取失败，保留磁盘原值", error?.message);
    return markStorageReadFailure(base);
  }
  const stableData = await readSafariStableHomepage(api);
  if (shouldRestoreSafariStableHomepage(data, stableData, base)) {
    data = stableData;
    onBeforeInternalWrite?.();
    const restoreError = await storageSetLocal(local, { [ROOT_KEY]: data });
    if (restoreError) console.error("loadData: failed to restore Safari stable homepage storage");
  }
  if (!data) {
    onBeforeInternalWrite?.();
    const initError = await storageSetLocal(local, { [ROOT_KEY]: base });
    if (initError) {
      console.error("[homepage] 无法初始化本地存储", initError);
      return base;
    }
    await writeSafariStableHomepage(base, api);
    return rememberHomepageRead(base);
  }
  const schemaBeforeMigration = Number(data?.schemaVersion) || 0;
  data = migrateData(data) || base;
  data.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  const migratedRootModel = Array.isArray(data.groups) && data.groups.some((group) => !isAllBookmarksGroup(group));
  const migratedSchema = Number(data.schemaVersion) > schemaBeforeMigration;
  data = repairHomepageData(data, DEFAULT_SETTINGS);
  if (migratedRootModel || migratedSchema) {
    onBeforeInternalWrite?.();
    if (webBackupStore.enabled()) await saveDataToArea(data, false);
    else await storageSetLocal(local, { [ROOT_KEY]: data });
  }
  if (!stableData) await writeSafariStableHomepage(data, api);
  return rememberHomepageRead(data);
}

/**
 * 从指定存储区域加载数据。
 * 注意：key 缺失时返回 null（不再伪造带 now 时间戳的默认数据），
 * 避免 LWW 把空 sync 当成“更新的空主页”覆盖本地真数据。
 * @param {boolean} useSync
 * @returns {Promise<HomepageData | null>}
 */
export async function loadDataFromArea(useSync = false) {
  // 网页引用与独立快照一起读取，避免另一页保存后的清理抢在快照读取之前。
  if (!useSync && webBackupStore.enabled()) return withHomepageDataLock(() => readDataFromArea(false));
  return readDataFromArea(useSync);
}

async function readDataFromArea(useSync) {
  const api = getChromeApi();
  const area = storageArea(useSync);
  // 无扩展 API 但有 Web 回退存储（localStorage）时照常读写
  if (!api && !area) return null;
  const got = await storageGetLocal(area, ROOT_KEY);
  // 读失败与「无 key」都返回 null，由调用方按「无远端数据」处理，避免用错误默认覆盖
  if (!got?.ok || got.value == null) return null;
  let data;
  try {
    data = migrateData(await webBackupStore.hydrate(got.value));
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  data.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  data = repairHomepageData(data, DEFAULT_SETTINGS);
  return useSync ? data : rememberHomepageRead(data);
}

async function fallbackSyncToLocal(data, prevLastUpdated, prevSyncEnabled, sentinel, api) {
  if (data.settings) data.settings.syncEnabled = false;
  data.lastUpdated = Math.max(nowTs(), (Number(data.lastUpdated) || 0) + 1);
  const localErr = await storageSetLocal(storageArea(false), { [ROOT_KEY]: data });
  if (localErr) {
    data.lastUpdated = prevLastUpdated;
    if (data.settings && prevSyncEnabled !== undefined) data.settings.syncEnabled = prevSyncEnabled;
  } else {
    await writeSafariStableHomepage(data, api);
  }
  return sentinel;
}

/**
 * 保存数据
 * @param {HomepageData} data
 * @param {boolean} useSync
 * @returns {Promise<string | null>}
 */
export async function saveData(data, useSync = false, options = {}) {
  if (isStorageReadFailure(data)) return "storage_read_failed";
  if (useSync) return withHomepageDataLock(() => saveDataToArea(data, true));
  // 同步合并会创建新对象，继承原页面的磁盘基线，并在等待写锁前固定它。
  const source = options.baselineSource;
  const inheritedBaseline = source ? deepClone(homepageReadBaselines.get(source) || source) : null;
  return withHomepageDataLock(async () => {
    const area = storageArea(false);
    if (!area) return "no_api";
    const baseline = inheritedBaseline || homepageReadBaselines.get(data);
    const snapshot = deepClone(data);
    // 三方合并本身生成独立结果，只有无读取基线时才额外复制待写快照。
    let candidate;
    let rebased = false;
    if (baseline) {
      const latest = await storageGetLocal(area, ROOT_KEY);
      if (!latest.ok) return "storage_read_failed";
      // 其它页面清除了整库时不允许旧页面重建它。
      if (!latest.value || typeof latest.value !== "object") return "storage_conflict";
      // 跨浏览器移动在同一写锁内核对来源，避免删除等待期间被其它页面编辑的书签。
      options.validateLatest?.(latest.value);
      let latestData;
      try {
        latestData = await webBackupStore.hydrate(latest.value);
      } catch {
        return "backup_read_failed";
      }
      candidate = rebaseHomepageChanges(baseline, snapshot, latestData);
      candidate.lastUpdated = Math.max(Number(snapshot.lastUpdated) || 0, Number(latest.value.lastUpdated) || 0);
      const latestTs = Number(latest.value.lastUpdated) || 0;
      if (latestTs !== Number(baseline.lastUpdated || 0)) {
        rebased = true;
        console.info("[homepage] 合并其它标签页更新", { baselineTs: baseline.lastUpdated, latestTs });
      }
    } else {
      candidate = deepClone(snapshot);
    }
    const err = await saveDataToArea(candidate, false);
    if (!err || err.startsWith("local_trimmed_")) {
      // 写盘等待期间本页可能又被编辑：保存基线仍是磁盘快照，新的内存改动留给下次提交。
      if (rebased || err) {
        const inMemory = rebaseHomepageChanges(snapshot, data, candidate);
        Object.assign(data, inMemory);
      }
      data.lastUpdated = candidate.lastUpdated;
      homepageReadBaselines.set(data, deepClone(candidate));
      if (rebased) {
        try {
          options.onRebased?.();
        } catch (error) {
          console.warn("[homepage] 已完成保存，合并后刷新失败", error?.message);
        }
      }
    }
    return err;
  });
}

async function saveDataToArea(data, useSync) {
  const api = getChromeApi();
  const area = storageArea(useSync);
  // 无扩展 API 但有 Web 回退存储（localStorage）时照常读写
  if (!area) return "no_api";
  const prevLastUpdated = data.lastUpdated;
  const prevSyncEnabled = data.settings?.syncEnabled;
  data.lastUpdated = Math.max(nowTs(), (Number(prevLastUpdated) || 0) + 1);
  let payload = useSync ? sanitizeForSync(data, ICON_DATA_MAX_LENGTH) : data;
  if (!useSync && webBackupStore.enabled()) {
    try {
      payload = await webBackupStore.stage(data);
    } catch (error) {
      data.lastUpdated = prevLastUpdated;
      console.warn("[homepage] 独立备份写入失败，主库未更新", error?.name || error?.message);
      return `backup_write_failed:${error?.name || "storage"}`;
    }
  }
  if (useSync) {
    const size = estimateBytes(payload);
    if (size > SYNC_ITEM_QUOTA_BYTES) {
      return fallbackSyncToLocal(data, prevLastUpdated, prevSyncEnabled, "sync_quota_exceeded", api);
    }
  }
  let err = await storageSetLocal(area, { [ROOT_KEY]: payload });
  if (!useSync && err && isQuotaError(err)) {
    // 在副本上逐级裁剪试写：任一级成功再同步回真实数据与 Safari 稳定存储，全失败则内存零污染
    const candidate = deepClone(payload);
    const stages = [
      {
        trim: () => !webBackupStore.enabled() && trimLocalBackups(candidate),
        sentinel: "local_trimmed_backups",
        commit: () => {
          data.backups = candidate.backups;
        },
      },
      {
        trim: () => trimLocalUploadIcons(candidate),
        sentinel: "local_trimmed_icons",
        commit: () => {
          if (!webBackupStore.enabled()) data.backups = candidate.backups;
          data.nodes = candidate.nodes;
        },
      },
      {
        trim: () => trimLocalBackground(candidate),
        sentinel: "local_trimmed_background",
        commit: () => {
          if (!webBackupStore.enabled()) data.backups = candidate.backups;
          data.nodes = candidate.nodes;
          data.settings.backgroundCustom = candidate.settings.backgroundCustom;
          data.settings.backgroundType = candidate.settings.backgroundType;
        },
      },
    ];
    for (const stage of stages) {
      if (!stage.trim()) continue;
      err = await storageSetLocal(area, { [ROOT_KEY]: candidate });
      if (!err) {
        stage.commit();
        await writeSafariStableHomepage(data, api);
        return stage.sentinel;
      }
    }
  }
  if (err && useSync) {
    // 远端同步写入失败：回退本地存储并把同步开关关闭，返回 sentinel 让 UI 给出准确提示。
    return fallbackSyncToLocal(data, prevLastUpdated, prevSyncEnabled, "sync_write_failed", api);
  }
  if (err) {
    // 写盘失败：回滚 lastUpdated，避免 LWW 把“内存新、磁盘旧”当成权威
    data.lastUpdated = prevLastUpdated;
  } else if (!useSync) {
    await writeSafariStableHomepage(data, api);
    if (payload.backupRefs) {
      try {
        await webBackupStore.prune(payload.backupRefs);
      } catch (error) {
        console.warn("[homepage] 已保存，暂留未引用备份待下次整理", error?.message);
      }
    }
  }
  return err;
}

export async function clearData(useSync = false) {
  return withHomepageDataLock(async () => clearDataFromArea(useSync));
}

async function clearDataFromArea(useSync) {
  const api = getChromeApi();
  const area = storageArea(useSync);
  if (!area) throw new Error("no_storage_area");
  const err = await storageRemoveLocal(area, ROOT_KEY);
  if (err) throw new Error(err);
  if (!useSync && webBackupStore.enabled()) await webBackupStore.prune([]);
  if (!useSync) await clearSafariStableHomepage(api);
}

let _iconCacheMemory = null;

/**
 * 规范化图标缓存条目，兼容旧版字符串格式。
 * 保留磁盘上的 ts（上次访问/失败时间），不要在此覆写成 now，
 * 否则跨会话 LRU 信息在加载瞬间全部丢失。
 * @param {IconCacheEntry | string} entry
 * @returns {IconCacheEntry}
 */
function normalizeIconCacheEntry(entry) {
  const now = Date.now();
  if (typeof entry === "string") {
    // 旧字符串格式没有 ts，只能用 now 兜底
    return { dataUrl: entry, ts: now };
  }
  if (entry && typeof entry === "object") {
    return {
      dataUrl: entry.dataUrl || "",
      url: entry.url || "",
      // ts 用 nullish 判断：合法的时间戳 0 不该被当成「缺失」而刷成 now，
      // 否则极旧的条目会变成最新，LRU 淘汰顺序被破坏。
      ts: Number.isFinite(entry.ts) && entry.ts > 0 ? entry.ts : now,
      hits: entry.hits || 0,
      failed: entry.failed ? true : undefined,
      // 保留失败退避次数，否则每次 save 都会把 attempts 抹成 1
      attempts: entry.attempts ? Number(entry.attempts) || undefined : undefined,
    };
  }
  return { dataUrl: "", url: "", ts: now, hits: 0 };
}

/**
 * 图标缓存 LRU 淘汰
 * @param {Record<string, IconCacheEntry | string>} cache
 * @param {number} maxEntries
 * @returns {Record<string, IconCacheEntry>}
 */
/**
 * 图标缓存单条上限。抓取到的原始 favicon 常是几百 KB 的 PNG，
 * 原样存进 storage.local 会让缓存膨胀到 MB 级（实测单条均值 9.9KB，最大 42KB）。
 * 超过上限的条目直接丢弃，渲染时回退字母头像：视觉损失很小，体积收益很大。
 */
export const ICON_CACHE_ENTRY_MAX_CHARS = 16 * 1024;

export function evictIconCacheLRU(cache, maxEntries = MAX_ICON_CACHE_ENTRIES) {
  const entries = Object.entries(cache).map(([key, value]) => [key, normalizeIconCacheEntry(value)]);
  // 先按单条体积过滤，再按数量淘汰：两条都要做，否则少量超大图标就能撑爆配额
  const withinSize = entries.filter(([, entry]) => (entry.dataUrl || "").length <= ICON_CACHE_ENTRY_MAX_CHARS);
  if (withinSize.length <= maxEntries) {
    return Object.fromEntries(withinSize);
  }
  withinSize.sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
  const kept = withinSize.slice(withinSize.length - maxEntries);
  return Object.fromEntries(kept);
}

/**
 * 清理图标缓存中已不再需要的条目（孤儿清理）。
 *
 * 缓存有两个维度：
 *  - `https://xxx/page`   具体页面 URL
 *  - `site:example.com`   站点根域（同站点的其它页面复用）
 *
 * 判定规则：只保留「当前书签仍引用到的」条目。
 *  - URL 维度：书签里存在同 URL 才保留；
 *  - site 维度：书签里存在同根域的 URL 才保留。
 *
 * 注意：`site:` 条目即使没有精确 URL 匹配也可能被同站点的新书签命中，
 * 所以按根域判断而非直接删除，避免删掉后立刻又要重新抓取。
 *
 * @param {Record<string, any>} cache 图标缓存
 * @param {string[]} bookmarkUrls 当前数据中所有书签 URL
 * @param {(url: string) => string} siteKeyOf 站点键生成函数（复用 icons.js 的 getSiteKey，保证规则一致）
 * @returns {{kept: Record<string, any>, removed: number}}
 */
export function pruneIconCacheOrphans(cache, bookmarkUrls, siteKeyOf) {
  const urlSet = new Set();
  const siteSet = new Set();
  for (const raw of Array.isArray(bookmarkUrls) ? bookmarkUrls : []) {
    const url = String(raw || "").trim();
    if (!url) continue;
    urlSet.add(url);
    if (typeof siteKeyOf === "function") {
      const site = siteKeyOf(url);
      if (site) siteSet.add(site);
    }
  }
  const kept = {};
  let removed = 0;
  for (const [key, value] of Object.entries(cache || {})) {
    const isSiteKey = key.startsWith("site:");
    const alive = isSiteKey ? siteSet.has(key) : urlSet.has(key);
    if (alive) kept[key] = value;
    else removed += 1;
  }
  return { kept, removed };
}

/**
 * 加载图标缓存，并迁移旧格式。
 * 不再在加载时把所有 ts 刷成 now：保留磁盘上的真实访问/失败时间，
 * 让 evictIconCacheLRU 跨会话仍能按真实热度淘汰（以前一加载全部 ts 相同，
 * 首次保存只能按插入顺序任意淘汰，等于丢失了 LRU 语义）。
 * @returns {Promise<Record<string, IconCacheEntry>>}
 */
export async function loadIconCache() {
  if (_iconCacheMemory) return _iconCacheMemory;
  const api = getChromeApi();
  const local = storageArea(false);
  if (!api && !local) return {};
  const got = await storageGetLocal(local, ICON_CACHE_KEY);
  // 存储临时读取失败时不污染内存缓存，避免后续写入覆盖磁盘已有图标
  if (!got?.ok) return {};
  const raw = got.value && typeof got.value === "object" ? got.value : {};
  const normalized = {};
  for (const [key, value] of Object.entries(raw)) {
    normalized[key] = normalizeIconCacheEntry(value);
  }
  _iconCacheMemory = normalized;
  return _iconCacheMemory;
}

/**
 * 图标缓存刷盘：把并发的多次 saveIconCache 合并成尽量少的 storageSet。
 * 多个 resolveIcon 在一次渲染批次里并发调用 saveIconCache 时，共享同一个
 * _iconCacheMemory，这里只在「上一次写盘未结束时」排队再刷一次最新值，
 * 避免每个 tile 各写一次盘。await 语义保留：调用方 await 后能保证其值已落盘
 * （若期间有更新的并发写入，则以最新值为准）。
 */
let _iconCacheSaveInFlight = false;
let _iconCacheSaveQueued = false;
let _iconCacheSavePromise = null;
let _iconCacheSaveResolve = null;

async function flushIconCacheOnce() {
  try {
    while (true) {
      const api = getChromeApi();
      const local = storageArea(false);
      if (!api && !local) break;
      await storageSetLocal(local, { [ICON_CACHE_KEY]: _iconCacheMemory });
      if (!_iconCacheSaveQueued) break;
      _iconCacheSaveQueued = false;
    }
  } finally {
    const resolve = _iconCacheSaveResolve;
    _iconCacheSaveInFlight = false;
    _iconCacheSaveQueued = false;
    _iconCacheSavePromise = null;
    _iconCacheSaveResolve = null;
    if (resolve) resolve();
  }
}

function scheduleIconCacheFlush() {
  if (_iconCacheSaveInFlight) {
    _iconCacheSaveQueued = true;
    return _iconCacheSavePromise;
  }
  _iconCacheSaveInFlight = true;
  _iconCacheSaveQueued = false;
  _iconCacheSavePromise = new Promise((resolve) => {
    _iconCacheSaveResolve = resolve;
  });
  void flushIconCacheOnce();
  return _iconCacheSavePromise;
}

/**
 * 保存图标缓存，写入前执行 LRU 淘汰；并发调用会合并写盘。
 * @param {Record<string, IconCacheEntry | string>} cache
 * @returns {Promise<void>}
 */
export async function saveIconCache(cache) {
  const trimmed = evictIconCacheLRU(cache || {}, MAX_ICON_CACHE_ENTRIES);
  _iconCacheMemory = trimmed;
  await scheduleIconCacheFlush();
}

export async function loadBgCache() {
  const api = getChromeApi();
  const local = storageArea(false);
  if (!api && !local) return {};
  const got = await storageGetLocal(local, BG_CACHE_KEY);
  if (!got?.ok || !got.value || typeof got.value !== "object") return {};
  return got.value;
}

export async function saveBgCache(cache) {
  const api = getChromeApi();
  const local = storageArea(false);
  if (!api && !local) return;
  await storageSetLocal(local, { [BG_CACHE_KEY]: cache });
}

/**
 * 清理无用缓存（启动时调用一次，失败静默不影响主流程）。
 *
 * 1. 图标缓存孤儿清理：删除当前书签已不再引用的条目。
 *    实测本机 82 条缓存里大量条目来自已删除的书签，长期只增不减。
 * 2. 背景缓存清理：当背景类型不是 bing 时，缓存的壁纸 dataURL 完全不会被读取
 *    （loadBackground 只有 backgroundType === "bing" 才会调 getBingWallpaper）。
 *    实测单张壁纸就占 442KB，占本地存储约 23%，属于纯浪费。
 *
 * @param {{
 *   bookmarkUrls: string[],
 *   backgroundType: string,
 *   siteKeyOf: (url: string) => string,
 *   loadIcon: () => Promise<Record<string, any>>,
 *   saveIcon: (cache: Record<string, any>) => Promise<any>,
 *   loadBg: () => Promise<Record<string, any>>,
 *   saveBg: (cache: Record<string, any>) => Promise<any>,
 * }} deps
 * @returns {Promise<{iconRemoved: number, bgCleared: boolean}>}
 */
export async function pruneUnusedCaches(deps) {
  const result = { iconRemoved: 0, bgCleared: false };
  try {
    const cache = await deps.loadIcon();
    const { kept, removed } = pruneIconCacheOrphans(cache || {}, deps.bookmarkUrls, deps.siteKeyOf);
    // 存量数据里可能已有超限巨图（本上限是后加的），一并在这里清掉
    const afterSize = evictIconCacheLRU(kept, MAX_ICON_CACHE_ENTRIES);
    const sizeRemoved = Object.keys(kept).length - Object.keys(afterSize).length;
    const totalRemoved = removed + sizeRemoved;
    if (totalRemoved > 0) {
      await deps.saveIcon(afterSize);
      result.iconRemoved = totalRemoved;
    }
  } catch (e) {
    console.warn("pruneUnusedCaches: icon prune failed", e);
  }
  try {
    if (String(deps.backgroundType || "") !== "bing") {
      const bg = await deps.loadBg();
      if (bg && (bg.dataUrl || bg.url)) {
        // 只清壁纸内容，保留结构避免读取方拿到 null 时出错
        await deps.saveBg({ ts: 0, url: "", dataUrl: "", date: "" });
        result.bgCleared = true;
      }
    }
  } catch (e) {
    console.warn("pruneUnusedCaches: bg prune failed", e);
  }
  return result;
}

/**
 * 创建备份快照
 * @param {HomepageData | object} data - 要备份的数据
 * @returns {object} - 备份快照对象
 */
export function createBackupSnapshot(data) {
  const snapshotData = deepClone({ ...(data || {}), backups: [] });
  // 备份快照不携带历史备份，避免递归膨胀导致存储清空
  snapshotData.backups = [];
  // 备份快照不留存明文同步凭据与设备私钥，防止通过快照/导出泄漏
  if (snapshotData.settings && typeof snapshotData.settings === "object") {
    for (const key of ["syncServerToken", "syncE2eePassphrase", "syncDeviceSecret", "syncDeviceSecretUrl"]) {
      if (Object.hasOwn(snapshotData.settings, key) || snapshotData.settings[key]) {
        snapshotData.settings[key] = "";
      }
    }
  }
  return {
    id: `bak_${nowTs()}_${crypto.randomUUID()}`,
    ts: nowTs(),
    data: snapshotData,
  };
}

/**
 * 获取默认设置
 * @returns {import('./types.js').Settings}
 */
export function defaultSettings() {
  return { ...DEFAULT_SETTINGS };
}

/**
 * 获取默认数据结构
 * @returns {HomepageData}
 */
export function defaultData() {
  return createDefaultData();
}

/**
 * 获取存储键名
 * @returns {string}
 */
export function getStorageKey() {
  return ROOT_KEY;
}
