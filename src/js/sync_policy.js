/**
 * 多设备同步策略常量（与《多设备同步开发方案》对齐）
 * 供 projection / pack / outbox / UI 共用，避免 magic number 散落。
 */

/** 主页数据核心数据模型版本号 */
export const HOMEPAGE_SCHEMA_VERSION = 2;

/** 保留旧分片编解码的单片上限；服务器同步运行路径不使用分片。 */
export const SYNC_SHARD_MAX_BYTES = 7000;

/** HTTP（超文本传输）正文预算，包含加密信封，足以容纳万条书签与删除记录。 */
export const SYNC_HTTP_MAX_BYTES = 16 * 1024 * 1024;
export const SYNC_TOTAL_SOFT_BYTES = 12 * 1024 * 1024;
export const SYNC_TOTAL_HARD_BYTES = SYNC_HTTP_MAX_BYTES;

/**
 * 墓碑保留时间。
 * 当前协议没有逐设备删除确认，有限 TTL 会让长期离线设备复活旧节点，因此保守地永久保留。
 */
export const SYNC_TOMBSTONE_TTL_MS = Number.POSITIVE_INFINITY;

/** Outbox 退避（对齐 Pass 思路） */
export const SYNC_OUTBOX_MAX_ATTEMPTS = 12;
export const SYNC_OUTBOX_BASE_DELAY_MS = 5_000;
export const SYNC_OUTBOX_MAX_DELAY_MS = 60 * 60 * 1000;

export const SYNC_PUSH_DEBOUNCE_MS = 1000;
export const SYNC_REVISION_RETRY = 3;
export const SYNC_SAFETY_MAX = 5;

/**
 * 周期同步间隔（设置下拉 value → 毫秒）
 * - off: 不自动周期同步（仍支持手动 / 本地变更防抖推送 / 浏览器 onChanged）
 * - 分 / 时 / 天
 */
export const SYNC_INTERVAL_OPTIONS = [
  { value: "off", ms: 0 },
  { value: "1m", ms: 60_000 },
  { value: "5m", ms: 5 * 60_000 },
  { value: "15m", ms: 15 * 60_000 },
  { value: "30m", ms: 30 * 60_000 },
  { value: "1h", ms: 60 * 60_000 },
  { value: "6h", ms: 6 * 60 * 60_000 },
  { value: "12h", ms: 12 * 60 * 60_000 },
  { value: "1d", ms: 24 * 60 * 60_000 },
];

export const SYNC_INTERVAL_DEFAULT = "5m";

/**
 * @param {unknown} value
 * @returns {"off"|"1m"|"5m"|"15m"|"30m"|"1h"|"6h"|"12h"|"1d"}
 */
export function normalizeSyncInterval(value) {
  const v = String(value || "").trim();
  if (SYNC_INTERVAL_OPTIONS.some((o) => o.value === v)) return /** @type {any} */ (v);
  return SYNC_INTERVAL_DEFAULT;
}

/**
 * @param {unknown} value
 * @returns {number} 毫秒；0 表示关闭周期同步
 */
export function syncIntervalToMs(value) {
  const key = normalizeSyncInterval(value);
  const hit = SYNC_INTERVAL_OPTIONS.find((o) => o.value === key);
  return hit ? hit.ms : 0;
}

/** 标题进同步投影时截断，控体积 */
export const SYNC_TITLE_MAX_CHARS = 200;

/** remote iconData（URL）最大长度 */
export const SYNC_ICON_DATA_MAX_CHARS = 2048;

export const SYNC_DOC_SCHEMA = "homepage.sync.doc.v1";
export const SYNC_META_SCHEMA = "homepage.sync.meta.v1";
export const SYNC_BUNDLE_SCHEMA = "homepage.sync.bundle.v1";

export const SYNC_META_KEY = "homepage_sync_meta";
export const SYNC_SHARD_KEY_PREFIX = "homepage_sync_s";
export const SYNC_OUTBOX_KEY = "homepage_sync_outbox";
export const SYNC_STATE_KEY = "homepage_sync_state";
export const SYNC_E2EE_ROTATION_KEY = "homepage_sync_e2ee_rotation";
export const DEVICE_ID_KEY = "homepage_device_id";

/**
 * 生成严格大于已观察时钟的本地逻辑时间，避免错误的未来系统时间永久锁死编辑。
 * @param {number} wallClockNow
 * @param {...unknown} observed
 * @returns {number}
 */
export function nextSyncTimestamp(wallClockNow = Date.now(), ...observed) {
  let next = Number.isFinite(Number(wallClockNow)) ? Math.max(0, Math.floor(Number(wallClockNow))) : Date.now();
  for (const value of observed) {
    const clock = Number(value);
    if (!Number.isFinite(clock) || clock < 0) continue;
    next = Math.max(next, Math.min(Number.MAX_SAFE_INTEGER - 1, Math.floor(clock)) + 1);
  }
  return next;
}

/** 本地与云端共用位置裁决，时间相同时用设备和目标位置保证确定性。 */
export function comparePlacementVersion(left, right) {
  const finiteNumber = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const leftAt = finiteNumber(left?.deletedAt || left?.updatedAt);
  const rightAt = finiteNumber(right?.deletedAt || right?.updatedAt);
  if (leftAt !== rightAt) return leftAt - rightAt;
  if (!!left?.deletedAt !== !!right?.deletedAt) return left?.deletedAt ? 1 : -1;
  const by = String(left?.updatedBy ?? "").localeCompare(String(right?.updatedBy ?? ""));
  if (by) return by;
  const parent = `${String(left?.parentKind ?? "")}:${String(left?.parentId ?? "")}`.localeCompare(
    `${String(right?.parentKind ?? "")}:${String(right?.parentId ?? "")}`,
  );
  return parent || finiteNumber(left?.index) - finiteNumber(right?.index);
}

/** 可进入同步投影的 settings 白名单 */
export const SYNC_SETTINGS_WHITELIST = [
  "language",
  "openMode",
  "showSearch",
  "searchEngineUrl",
  "enableSearchEngine",
  "gridDensity",
  "fixedLayout",
  "fixedCols",
  "fontSize",
  "toastDuration",
  "theme",
  "tooltipEnabled",
  "keyboardNav",
  "defaultGroupMode",
  "defaultGroupId",
  "sidebarCollapsed",
  "sidebarHidden",
  "iconFetch",
  "iconThirdPartyFallback",
  "iconRetryAtSix",
  "iconRetryHour",
  "backgroundType",
  "backgroundColor",
  "backgroundGradient",
  "backgroundGradientA",
  "backgroundGradientB",
  "backgroundOverlayStrength",
  "backgroundFade",
  "maxBackups",
  "emptyHintDisabled",
];

/**
 * @param {number} attempts
 * @returns {number}
 */
export function syncOutboxRetryDelayMs(attempts) {
  const exponent = Math.max(0, Math.min(Number(attempts || 1) - 1, 8));
  return Math.min(SYNC_OUTBOX_MAX_DELAY_MS, SYNC_OUTBOX_BASE_DELAY_MS * 2 ** exponent);
}

/**
 * @param {number} bytes
 * @returns {"green"|"yellow"|"red"}
 */
export function syncBytesBudgetLevel(bytes, maxBytes = SYNC_HTTP_MAX_BYTES) {
  const n = Number(bytes) || 0;
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : SYNC_HTTP_MAX_BYTES;
  if (n >= limit) return "red";
  if (n >= Math.floor(limit * 0.75)) return "yellow";
  return "green";
}
