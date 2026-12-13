#!/usr/bin/env node

/**
 * 最小 HTTP JSON 同步服务（本机或远程均可）
 *
 * 协议：
 *   GET  /v1/sync/state          → 200 { revision, etag, doc } | 404 无数据
 *   PUT  /v1/sync/state          → body: SyncDocument JSON
 *                                  Header: Authorization: Bearer <token>（若设置了 TOKEN）
 *                                          或 Authorization: Device <deviceId>:<deviceSecret>（设备独立凭据）
 *                                  Header: If-Match: <etag>（可选，冲突返回 412）
 *                                  Header: Idempotency-Key: <string>（可选）
 *   POST /v1/sync/pair           → body: { deviceId, deviceName? }，仅主管理 Token 可调用，
 *                                  返回 { ok, deviceId, deviceSecret }（secret 只在下发时可见一次）
 *   GET  /health                 → 200 ok（含 tombstoneCount / reclaimCandidatesCount）
 *
 * 环境变量：
 *   PORT=8787
 *   HOST=127.0.0.1（对外监听须同时配置 TOKEN）
 *   TOKEN=可选共享密钥
 *   DATA_FILE=./data/homepage-sync-state.json
 *
 * 启动：
 *   node scripts/sync-server.mjs
 *   TOKEN=secret PORT=8787 node scripts/sync-server.mjs
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
// 显式 PORT=0 时交由系统分配空闲端口，供隔离测试使用。
const PORT = process.env.PORT === "0" ? 0 : Number(process.env.PORT) || 8787;
const HOST = String(process.env.HOST || "").trim() || "127.0.0.1";
const TOKEN = String(process.env.TOKEN || "").trim();
const MAX_REQUEST_BYTES = parseNonNegativeInt(process.env.MAX_REQUEST_BYTES, 16 * 1024 * 1024) || 16 * 1024 * 1024;
// 未配置令牌时仅供本机开发，在读盘或监听前阻止误配置。
if (!TOKEN && !["127.0.0.1", "::1", "localhost"].includes(HOST.toLowerCase())) {
  console.error("[sync-server] 非本机监听地址必须配置 TOKEN，已取消启动");
  process.exit(1);
}
const TOKEN_HASH = TOKEN ? Buffer.from(sha256Hex(TOKEN), "utf8") : null;
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, "data", "homepage-sync-state.json");
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_RPM = parseNonNegativeInt(process.env.RATE_LIMIT_RPM, 60);
const PAIR_RATE_LIMIT_RPM = parseNonNegativeInt(process.env.PAIR_RATE_LIMIT_RPM, RATE_LIMIT_RPM);
const MAX_HISTORY_SNAPSHOTS = parseNonNegativeInt(process.env.MAX_HISTORY_SNAPSHOTS, 5);
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);
/** 当前服务端协议版本；设备表随协议一起演进。 */
const SERVER_PROTOCOL = 2;
/** 设备列表上限，防止异常客户端无限撑大状态文件。 */
const MAX_DEVICES = 200;

function parseNonNegativeInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

/**
 * 服务端状态。
 * devices 收集设备与确认信息，同时登记设备独立凭据哈希（secretHash 永不下发）。
 * @type {{
 *   revision: number,
 *   etag: string,
 *   doc: object | null,
 *   updatedAt: number,
 *   epoch: number,
 *   devices: Record<string, {deviceId: string, deviceName: string, secretHash: string,
 *     firstSeenAt: number, lastSeenAt: number, lastConfirmedRevision: number,
 *     lastConfirmedEpoch: number, protocol: number, retiredAt: number}>,
 *   deletions: Record<string, number>,
 * } | null}
 */
let state = null;
const idempotency = new Map(); // key -> { status, body, requestHash, at }
const responseCors = new WeakMap();
const rateBuckets = new Map(); // `${scope}:${ip}` -> number[]
let snapshotSeq = 0;
let writeChain = Promise.resolve();

function enqueueWrite(task) {
  const run = writeChain.then(task, task);
  writeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function getClientIp(req) {
  if (TRUST_PROXY) {
    const forwarded = String(req.headers["x-forwarded-for"] || "")
      .split(",")[0]
      .trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress || "unknown";
}

function pruneRateTimestamps(list, cutoff) {
  let idx = 0;
  while (idx < list.length && list[idx] <= cutoff) idx += 1;
  return idx > 0 ? list.slice(idx) : list;
}

function checkRateLimit(scope, ip, limit, { record = false } = {}) {
  if (limit <= 0) return { allowed: true, retryAfter: 0 };
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const key = `${scope}:${ip}`;
  const current = pruneRateTimestamps(rateBuckets.get(key) || [], cutoff);
  if (current.length >= limit) {
    rateBuckets.set(key, current);
    const oldest = current[0] ?? now;
    const retryAfter = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfter };
  }
  if (record) {
    current.push(now);
    rateBuckets.set(key, current);
  } else if (current.length) {
    rateBuckets.set(key, current);
  } else {
    rateBuckets.delete(key);
  }
  if (rateBuckets.size > 500) {
    for (const [bucketKey, timestamps] of rateBuckets.entries()) {
      const pruned = pruneRateTimestamps(timestamps, cutoff);
      if (pruned.length) rateBuckets.set(bucketKey, pruned);
      else rateBuckets.delete(bucketKey);
    }
  }
  return { allowed: true, retryAfter: 0 };
}

function recordRateHit(scope, ip, limit) {
  if (limit <= 0) return;
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const key = `${scope}:${ip}`;
  const current = pruneRateTimestamps(rateBuckets.get(key) || [], cutoff);
  current.push(now);
  rateBuckets.set(key, current);
}

function buildCorsHeaders(req) {
  const base = {
    "Access-Control-Allow-Methods": "GET, PUT, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, If-Match, Idempotency-Key, X-Sync-Epoch",
    "Access-Control-Expose-Headers": "ETag, X-Sync-Revision, X-Sync-Epoch, X-Sync-Max-Bytes",
  };
  if (ALLOWED_ORIGINS.size === 0) {
    return { ...base, "Access-Control-Allow-Origin": "*", allowed: true };
  }
  const origin = String(req?.headers?.origin || "").trim();
  if (!origin) {
    return { ...base, allowed: true };
  }
  if (ALLOWED_ORIGINS.has(origin)) {
    return { ...base, "Access-Control-Allow-Origin": origin, Vary: "Origin", allowed: true };
  }
  return { ...base, Vary: "Origin", allowed: false };
}

function json(res, status, body, extraHeaders = {}) {
  const raw = JSON.stringify(body);
  const cors = responseCors.get(res);
  const corsHeaders = {};
  if (cors) {
    for (const [k, v] of Object.entries(cors)) {
      if (k !== "allowed") corsHeaders[k] = v;
    }
  } else {
    corsHeaders["Access-Control-Allow-Origin"] = "*";
    corsHeaders["Access-Control-Allow-Methods"] = "GET, PUT, POST, OPTIONS";
    corsHeaders["Access-Control-Allow-Headers"] =
      "Content-Type, Authorization, If-Match, Idempotency-Key, X-Sync-Epoch";
    corsHeaders["Access-Control-Expose-Headers"] = "ETag, X-Sync-Revision, X-Sync-Epoch, X-Sync-Max-Bytes";
  }
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Sync-Max-Bytes": String(MAX_REQUEST_BYTES),
    ...corsHeaders,
    ...extraHeaders,
  });
  res.end(raw);
}

function unauthorized(res) {
  json(res, 401, { error: "unauthorized" });
}

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

function safeEqualToken(candidate) {
  if (!TOKEN_HASH || typeof candidate !== "string") return false;
  const given = Buffer.from(sha256Hex(candidate), "utf8");
  return given.length === TOKEN_HASH.length && timingSafeEqual(given, TOKEN_HASH);
}

/**
 * 鉴权（三级）：
 * 1) 未配置全局 TOKEN：直接放行（无密单机开发模式）；
 * 2) Authorization: Bearer <TOKEN>：主管理凭据（使用 SHA-256 + timingSafeEqual 常量时间比对）；
 * 3) Authorization: Device <deviceId>:<deviceSecret>：设备独立凭据。
 *    - 已退役设备：挂载 req.authError = "device_retired" 并拒绝（路由层回 403）；
 *    - SHA-256(secret) 与登记的 secretHash 用 timingSafeEqual 常量时间比对；
 *    - 其余情况一律按未授权处理（401）。
 * 挂载：req.authKind = "open" | "master" | "device"；req.authDevice = 设备凭据的 deviceId。
 */
function checkAuth(req) {
  const h = String(req.headers.authorization || "").trim();
  if (!TOKEN) {
    req.authKind = "open";
    return true;
  }
  // 允许大小写 Bearer，以及多余空白
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (m && safeEqualToken(m[1].trim())) {
    req.authKind = "master";
    return true;
  }
  // Device 凭据：deviceId 与 secret 都不允许包含空白与冒号
  const d = /^Device\s+([^:\s]+):(\S+)$/i.exec(h);
  if (d) {
    const deviceId = d[1];
    const record = state?.devices?.[deviceId];
    req.authKind = "device";
    req.authDevice = deviceId;
    if (record?.retiredAt > 0) {
      req.authError = "device_retired";
      return false;
    }
    const secretHash = typeof record?.secretHash === "string" ? record.secretHash : "";
    if (secretHash) {
      const given = Buffer.from(sha256Hex(d[2]), "utf8");
      const expected = Buffer.from(secretHash, "utf8");
      if (given.length === expected.length && timingSafeEqual(given, expected)) {
        return true;
      }
    }
    return false;
  }
  return false;
}

/**
 * 管理类接口（配对/退役/回收）只允许主管理凭据：
 * 设备凭据不能签发新凭据或退役其它设备，避免横向提权；open 模式放行。
 */
function requireMaster(req, res) {
  if (!TOKEN || req.authKind === "master") return true;
  unauthorized(res);
  return false;
}

function etagOf(doc, revision) {
  const h = createHash("sha256");
  h.update(String(revision));
  h.update("\n");
  h.update(JSON.stringify(doc));
  return `"${h.digest("hex").slice(0, 32)}"`;
}

async function loadFromDisk() {
  try {
    const raw = await readFile(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    // 配对先于首次写入时会产生「只有设备表、doc 为 null」的占位状态：加载时按同样形态恢复
    if (parsed?.doc == null && parsed?.revision === 0) {
      state = {
        revision: 0,
        etag: "",
        doc: null,
        updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
        epoch: Number.isSafeInteger(parsed.epoch) ? Math.max(0, parsed.epoch) : 0,
        devices: normalizeDevices(parsed.devices),
        deletions: normalizeDeletions(parsed.deletions),
        reclaimedIds: normalizeReclaimedIds(parsed.reclaimedIds),
      };
      console.log(`[sync-server] loaded ${DATA_FILE} devices-only state (${Object.keys(state.devices).length})`);
      return;
    }
    const validationError = validateSyncDocument(parsed?.doc);
    const revision = parsed?.revision;
    if (
      !validationError &&
      Number.isSafeInteger(revision) &&
      revision >= 0 &&
      revision === parsed.doc.revision &&
      typeof parsed.updatedAt === "number" &&
      Number.isFinite(parsed.updatedAt)
    ) {
      state = {
        revision,
        etag: etagOf(parsed.doc, revision),
        doc: parsed.doc,
        updatedAt: parsed.updatedAt,
        // 旧状态文件没有 epoch/devices/deletions：按 0 / 空表补齐，迁移是只读的，不改盘
        epoch: Number.isSafeInteger(parsed.epoch) ? Math.max(0, parsed.epoch) : 0,
        devices: normalizeDevices(parsed.devices),
        deletions: normalizeDeletions(parsed.deletions),
        reclaimedIds: normalizeReclaimedIds(parsed.reclaimedIds),
      };
      console.log(`[sync-server] loaded ${DATA_FILE} revision=${state.revision}`);
      return;
    }
    console.warn(`[sync-server] ignored invalid state file (${validationError || "invalid_state"})`);
  } catch (e) {
    if (e && e.code !== "ENOENT") console.warn("[sync-server] load failed", e.message);
  }
  state = null;
  console.log("[sync-server] no existing state");
}

async function listSnapshotFilenames() {
  try {
    const dir = path.join(path.dirname(DATA_FILE), ".snapshots");
    const prefix = `${path.basename(DATA_FILE)}.`;
    const entries = await readdir(dir);
    return entries.filter((name) => name.startsWith(prefix) && name.endsWith(".json")).sort();
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.warn("[sync-server] snapshot listing failed:", error?.message || error);
    }
    return [];
  }
}

async function countHistorySnapshots() {
  return (await listSnapshotFilenames()).length;
}

async function listHistorySnapshots() {
  const dir = path.join(path.dirname(DATA_FILE), ".snapshots");
  const files = (await listSnapshotFilenames()).reverse();
  const out = [];
  for (const id of files) {
    try {
      const raw = await readFile(path.join(dir, id), "utf8");
      const parsed = JSON.parse(raw);
      out.push({
        id,
        createdAt: Number(parsed?.updatedAt) || 0,
        bytes: Buffer.byteLength(raw, "utf8"),
        revision: Number(parsed?.revision) || 0,
        epoch: Number(parsed?.epoch) || 0,
        encrypted: isEncryptedSyncEnvelope(parsed?.doc),
      });
    } catch {
      // 跳过损坏的历史快照文件
    }
  }
  return out;
}

function isValidSnapshotId(id) {
  if (typeof id !== "string") return false;
  const trimmed = id.trim();
  if (!trimmed || trimmed !== id) return false;
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) return false;
  return trimmed.startsWith(`${path.basename(DATA_FILE)}.`) && trimmed.endsWith(".json");
}

async function rotateHistorySnapshot() {
  if (MAX_HISTORY_SNAPSHOTS <= 0) return;
  try {
    const dir = path.join(path.dirname(DATA_FILE), ".snapshots");
    const prefix = `${path.basename(DATA_FILE)}.`;
    await mkdir(dir, { recursive: true });
    snapshotSeq = (snapshotSeq + 1) % 10000;
    const stamp = `${String(Date.now()).padStart(15, "0")}-${String(snapshotSeq).padStart(4, "0")}`;
    const snapPath = path.join(dir, `${prefix}${stamp}.json`);
    await copyFile(DATA_FILE, snapPath);
    const matching = await listSnapshotFilenames();
    const overflow = matching.length - MAX_HISTORY_SNAPSHOTS;
    if (overflow > 0) {
      await Promise.all(matching.slice(0, overflow).map((name) => rm(path.join(dir, name), { force: true })));
    }
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.warn("[sync-server] snapshot rotation skipped:", error?.message || error);
    }
  }
}

async function saveToDisk(snapshot = state, { rotateSnapshot = true } = {}) {
  if (!snapshot) return;
  await mkdir(path.dirname(DATA_FILE), { recursive: true });
  if (rotateSnapshot) {
    await rotateHistorySnapshot();
  }
  const tmp = `${DATA_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const payload = JSON.stringify(
    {
      revision: snapshot.revision,
      etag: snapshot.etag,
      updatedAt: snapshot.updatedAt,
      epoch: snapshot.epoch || 0,
      devices: snapshot.devices || {},
      deletions: snapshot.deletions || {},
      reclaimedIds: snapshot.reclaimedIds || [],
      doc: snapshot.doc,
    },
    null,
    2,
  );
  try {
    await writeFile(tmp, payload, "utf8");
    await rename(tmp, DATA_FILE);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function hashSyncDocument(doc) {
  const clone = { ...doc, contentHash: "" };
  const str = JSON.stringify(clone);
  let hash = 2166136261;
  for (let index = 0; index < str.length; index += 1) {
    hash ^= str.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isTimestamp(value) {
  return isFiniteNumber(value) && value >= 0;
}

function hasOptionalTimestamp(record, key) {
  return record[key] === undefined || isTimestamp(record[key]);
}

function isEncryptedSyncEnvelope(doc) {
  return !!doc && typeof doc === "object" && doc.schema === "homepage.sync.e2ee.v1" && doc.schemaVersion === 1;
}

function validateSyncDocument(doc) {
  if (!isRecord(doc)) return "invalid_doc";
  if (isEncryptedSyncEnvelope(doc)) {
    if (doc.alg !== "PBKDF2-SHA256+AES-256-GCM") return "invalid_e2ee_alg";
    if (!Number.isSafeInteger(doc.iterations) || doc.iterations < 10000) return "invalid_e2ee_iterations";
    if (typeof doc.docId !== "string" || !doc.docId.trim()) return "invalid_doc_id";
    if (!Number.isSafeInteger(doc.revision) || doc.revision < 0) return "invalid_revision";
    if (typeof doc.deviceId !== "string" || !doc.deviceId.trim()) return "invalid_device_id";
    if (!isTimestamp(doc.writtenAt)) return "invalid_written_at";
    if (typeof doc.contentHash !== "string" || doc.contentHash !== hashSyncDocument(doc)) return "invalid_content_hash";
    for (const field of ["salt", "iv", "ciphertext"]) {
      if (typeof doc[field] !== "string" || !doc[field].trim()) return `invalid_e2ee_${field}`;
    }
    return null;
  }
  if (doc.schema !== "homepage.sync.doc.v1" || doc.schemaVersion !== 1) return "invalid_schema";
  if (typeof doc.docId !== "string" || !doc.docId.trim()) return "invalid_doc_id";
  if (!Number.isSafeInteger(doc.revision) || doc.revision < 0) return "invalid_revision";
  if (typeof doc.deviceId !== "string" || !doc.deviceId.trim()) return "invalid_device_id";
  if (!isTimestamp(doc.writtenAt)) return "invalid_written_at";
  if (typeof doc.contentHash !== "string" || doc.contentHash !== hashSyncDocument(doc)) return "invalid_content_hash";
  if (!isRecord(doc.settings)) return "invalid_settings";
  if (doc.settingsMeta !== undefined) {
    if (!isRecord(doc.settingsMeta)) return "invalid_settings_meta";
    for (const clock of Object.values(doc.settingsMeta)) {
      if (!isRecord(clock) || !isTimestamp(clock.updatedAt) || typeof clock.updatedBy !== "string") {
        return "invalid_settings_meta";
      }
    }
  }
  if (!Array.isArray(doc.groups) || !Array.isArray(doc.nodes) || !Array.isArray(doc.placements))
    return "invalid_collections";

  const groupIds = new Set();
  for (const group of doc.groups) {
    if (!isRecord(group) || typeof group.id !== "string" || !group.id) return "invalid_group";
    if (groupIds.has(group.id)) return "duplicate_group";
    groupIds.add(group.id);
    if (typeof group.name !== "string" || !isFiniteNumber(group.order)) return "invalid_group";
    if (!isTimestamp(group.updatedAt) || typeof group.updatedBy !== "string") return "invalid_group";
    if (!hasOptionalTimestamp(group, "deletedAt") || !hasOptionalTimestamp(group, "purgedAt")) return "invalid_group";
  }

  const nodes = new Map();
  for (const node of doc.nodes) {
    if (!isRecord(node) || typeof node.id !== "string" || !node.id) return "invalid_node";
    if (nodes.has(node.id)) return "duplicate_node";
    nodes.set(node.id, node);
    if (node.type !== "item" && node.type !== "folder") return "invalid_node_type";
    if (typeof node.title !== "string" || !isTimestamp(node.updatedAt) || typeof node.updatedBy !== "string") {
      return "invalid_node";
    }
    if (node.type === "item" && typeof node.url !== "string") return "invalid_node";
    for (const key of ["iconType", "iconData", "color"]) {
      if (node[key] !== undefined && typeof node[key] !== "string") return "invalid_node";
    }
    for (const key of ["titleUpdatedAt", "urlUpdatedAt", "deletedAt", "purgedAt"]) {
      if (!hasOptionalTimestamp(node, key)) return "invalid_node";
    }
  }

  const placedNodeIds = new Set();
  for (const placement of doc.placements) {
    if (!isRecord(placement) || typeof placement.nodeId !== "string" || !placement.nodeId) return "invalid_placement";
    if (!nodes.has(placement.nodeId) || placedNodeIds.has(placement.nodeId)) return "invalid_placement";
    placedNodeIds.add(placement.nodeId);
    if (placement.parentKind !== "group" && placement.parentKind !== "folder") return "invalid_placement_parent";
    if (typeof placement.parentId !== "string" || !placement.parentId) return "invalid_placement_parent";
    if (!Number.isSafeInteger(placement.index) || placement.index < 0) return "invalid_placement_index";
    if (!isTimestamp(placement.updatedAt) || typeof placement.updatedBy !== "string") return "invalid_placement";
    if (!hasOptionalTimestamp(placement, "deletedAt")) return "invalid_placement";
    if (placement.parentKind === "group" && !groupIds.has(placement.parentId)) return "invalid_placement_parent";
    if (placement.parentKind === "folder" && nodes.get(placement.parentId)?.type !== "folder") {
      return "invalid_placement_parent";
    }
  }
  return null;
}

/**
 * 规范化设备表：丢弃结构不合法的条目，并限制总数。
 * 设备表只保存标识与确认进度，不保存任何书签内容。
 */
function normalizeDevices(input) {
  const out = {};
  if (!isRecord(input)) return out;
  const entries = Object.entries(input)
    .filter(([id, value]) => typeof id === "string" && id && isRecord(value))
    .map(([id, value]) => [
      id,
      {
        deviceId: id,
        // 设备显示名：仅用于前端仪表盘展示，不参与任何协议判定
        deviceName: typeof value.deviceName === "string" ? value.deviceName.trim().slice(0, 64) : "",
        // 设备凭据哈希：sha256(deviceSecret) 的 hex；非法形态一律清空（等于吊销该设备凭据）
        secretHash:
          typeof value.secretHash === "string" && /^[0-9a-f]{64}$/.test(value.secretHash) ? value.secretHash : "",
        firstSeenAt: isTimestamp(value.firstSeenAt) ? value.firstSeenAt : 0,
        lastSeenAt: isTimestamp(value.lastSeenAt) ? value.lastSeenAt : 0,
        lastConfirmedRevision: Number.isSafeInteger(value.lastConfirmedRevision)
          ? Math.max(0, value.lastConfirmedRevision)
          : 0,
        lastConfirmedEpoch: Number.isSafeInteger(value.lastConfirmedEpoch) ? Math.max(0, value.lastConfirmedEpoch) : 0,
        protocol: Number.isSafeInteger(value.protocol) ? value.protocol : 1,
        // 退役时间戳：非 0 表示该设备已被显式退役。
        // 服务端拒绝其写入，也不再参与墓碑回收的「所有设备已确认」判定，
        // 否则一台废弃设备会永久卡住回收（永远等不到它的确认）。
        retiredAt: isTimestamp(value.retiredAt) ? value.retiredAt : 0,
      },
    ])
    .sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt)
    .slice(0, MAX_DEVICES);
  for (const [id, value] of entries) out[id] = value;
  return out;
}

/**
 * 规范化删除版本索引：只保留「ID -> 正整数 revision」。
 * 客户端传来的删除时间戳不可信，删除版本一律由服务端在提交时写入。
 */
/**
 * 已回收 ID 集合：防止墓碑回涌。
 * 回收后旧客户端可能仍持带 deletedAt 的整包并重推；collectNewDeletions 若不区分，
 * 会把已回收墓碑再次记为新删除，回收被完全抵消并无限循环（本地演练实测发生过）。
 * 记录最近回收过的 ID，PUT 时跳过它们；只作防御，不参与候选判定。
 */
function normalizeReclaimedIds(input, max = 1000) {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((id) => typeof id === "string" && id))].slice(-max);
}

function normalizeDeletions(input) {
  const out = {};
  if (!isRecord(input)) return out;
  for (const [id, value] of Object.entries(input)) {
    if (typeof id !== "string" || !id) continue;
    if (!Number.isSafeInteger(value) || value <= 0) continue;
    out[id] = value;
  }
  return out;
}

/**
 * 计算本次提交新增的删除版本。
 * 节点/分组在本次文档里带 deletedAt/purgedAt，且 revisions 里还没有记录时，
 * 记为当前提交的 revision。
 */
function collectNewDeletions(doc, revision, previous = {}, reclaimedIds = []) {
  const next = { ...normalizeDeletions(previous) };
  if (isEncryptedSyncEnvelope(doc)) return next;
  const reclaimed = new Set(normalizeReclaimedIds(reclaimedIds));
  const mark = (id, entity) => {
    if (!entity || typeof id !== "string" || !id) return;
    const deleted = Number(entity.deletedAt || entity.purgedAt || 0) > 0;
    if (!deleted) return;
    // 已回收的墓碑再次出现视为旧客户端回推，跳过——否则回收会被抵消并无限循环
    if (reclaimed.has(id)) return;
    if (!next[id]) next[id] = revision;
  };
  for (const node of doc.nodes || []) mark(node.id, node);
  for (const group of doc.groups || []) mark(group.id, group);
  return next;
}

/**
 * 计算「所有有效设备都已确认」的墓碑候选集。
 * 第一阶段只输出诊断信息，不删除任何数据；真正回收需要递增 epoch 并原子落盘。
 *
 * 判定：某条墓碑的删除 revision 必须小于等于每台设备的 lastConfirmedRevision，
 * 且设备确认的 epoch 与当前 epoch 一致（旧代际的确认不算数）。
 */
function computeReclaimCandidates(snapshot) {
  if (!snapshot || isEncryptedSyncEnvelope(snapshot.doc)) return [];
  const epoch = snapshot.epoch || 0;
  const devices = Object.values(snapshot.devices || {});
  if (!devices.length) return [];
  const active = devices.filter((d) => !d.retiredAt && (d.lastConfirmedEpoch ?? epoch) >= epoch);
  if (!active.length) return [];
  const minConfirmed = Math.min(...active.map((d) => Number(d.lastConfirmedRevision) || 0));
  const out = [];
  for (const [id, deletedAtRevision] of Object.entries(snapshot.deletions || {})) {
    if (Number(deletedAtRevision) <= minConfirmed) out.push(id);
  }
  return out.sort();
}

/**
 * 返回登记了一次设备活动后的新设备表（纯函数，不改入参）。
 * 只在写入成功或设备确认时调用。
 */
function withDeviceTouched(devices, deviceId, { now = Date.now(), confirmedRevision, epoch, protocol } = {}) {
  if (typeof deviceId !== "string" || !deviceId.trim()) return normalizeDevices(devices);
  const id = deviceId.trim();
  const previous = devices?.[id];
  const next = {
    deviceId: id,
    // 常规写入不得抹掉配对时登记的设备名与凭据哈希，也不得意外复活已退役设备
    deviceName: typeof previous?.deviceName === "string" ? previous.deviceName : "",
    secretHash: typeof previous?.secretHash === "string" ? previous.secretHash : "",
    firstSeenAt: previous?.firstSeenAt || now,
    lastSeenAt: now,
    lastConfirmedRevision: previous?.lastConfirmedRevision || 0,
    lastConfirmedEpoch: previous?.lastConfirmedEpoch || 0,
    protocol: Number.isSafeInteger(protocol) ? protocol : previous?.protocol || SERVER_PROTOCOL,
    retiredAt: isTimestamp(previous?.retiredAt) ? previous.retiredAt : 0,
  };
  if (Number.isSafeInteger(confirmedRevision)) {
    next.lastConfirmedRevision = Math.max(next.lastConfirmedRevision, confirmedRevision);
  }
  if (Number.isSafeInteger(epoch)) {
    next.lastConfirmedEpoch = Math.max(next.lastConfirmedEpoch, epoch);
  }
  return normalizeDevices({ ...devices, [id]: next });
}

function readBody(req, limit = MAX_REQUEST_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on("data", (c) => {
      if (settled) return;
      size += c.length;
      if (size > limit) {
        settled = true;
        const error = new Error("payload_too_large");
        error.maxRequestBytes = limit;
        reject(error);
        // 继续消耗请求，保证客户端能收到明确的 413，连接保持可用。
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function parseUrl(req) {
  try {
    return new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    return new URL("/", "http://localhost");
  }
}

const server = createServer(async (req, res) => {
  const url = parseUrl(req);
  const method = (req.method || "GET").toUpperCase();
  const cors = buildCorsHeaders(req);
  responseCors.set(res, cors);

  if (method === "OPTIONS") {
    if (!cors.allowed) {
      json(res, 403, { error: "origin_not_allowed" });
      return;
    }
    const headers = {
      "Access-Control-Allow-Methods": cors["Access-Control-Allow-Methods"],
      "Access-Control-Allow-Headers": cors["Access-Control-Allow-Headers"],
      "Access-Control-Max-Age": "86400",
    };
    if (cors["Access-Control-Allow-Origin"]) {
      headers["Access-Control-Allow-Origin"] = cors["Access-Control-Allow-Origin"];
    }
    if (cors.Vary) {
      headers.Vary = cors.Vary;
    }
    res.writeHead(204, headers);
    res.end();
    return;
  }

  if (url.pathname === "/health") {
    json(res, 200, {
      ok: true,
      service: "homepage-sync",
      hasState: !!state,
      encrypted: isEncryptedSyncEnvelope(state?.doc),
      // 客户端可据此区分：open 时可留空 Token；true 时需填与启动 TOKEN 一致
      authRequired: !!TOKEN,
      // 便于判断「服务活着但数据停滞」：revision/updatedAt 是否在推进
      revision: state?.revision ?? null,
      updatedAt: state?.updatedAt ?? null,
      epoch: state?.epoch ?? 0,
      deviceCount: state ? Object.keys(state.devices || {}).length : 0,
      snapshotCount: await countHistorySnapshots(),
      // 墓碑与可回收计数：前端健康度仪表盘直接展示，无需另拉设备表
      tombstoneCount: state ? Object.keys(state.deletions || {}).length : 0,
      reclaimCandidatesCount: state ? computeReclaimCandidates(state).length : 0,
      protocol: SERVER_PROTOCOL,
      maxRequestBytes: MAX_REQUEST_BYTES,
    });
    return;
  }

  const clientIp = getClientIp(req);
  if (url.pathname.startsWith("/v1/")) {
    const authGate = checkRateLimit("authFail", clientIp, RATE_LIMIT_RPM);
    if (!authGate.allowed) {
      json(
        res,
        429,
        { error: "rate_limited", retryAfter: authGate.retryAfter },
        { "Retry-After": String(authGate.retryAfter) },
      );
      return;
    }
  }

  // Token 只允许通过 Authorization 请求头传输，避免出现在 URL、日志和代理记录中。
  const authOk = checkAuth(req);
  if (url.pathname.startsWith("/v1/") && !authOk) {
    // 退役设备与「未授权」必须区分：前者 403 + device_retired，客户端据此提示设备已被注销
    if (req.authError === "device_retired") {
      json(res, 403, { error: "device_retired", deviceId: req.authDevice || "unknown" });
    } else {
      recordRateHit("authFail", clientIp, RATE_LIMIT_RPM);
      unauthorized(res);
    }
    return;
  }

  // 设备配对：为主管理 Token 持有者签发设备独立凭据。
  // secret 明文只在响应里出现一次；服务端只保存 SHA-256 哈希。
  // body: { deviceId: string, deviceName?: string }
  if (url.pathname === "/v1/sync/pair" && method === "POST") {
    if (!requireMaster(req, res)) return;
    const pairGate = checkRateLimit("pair", clientIp, PAIR_RATE_LIMIT_RPM, { record: true });
    if (!pairGate.allowed) {
      json(
        res,
        429,
        { error: "rate_limited", retryAfter: pairGate.retryAfter },
        { "Retry-After": String(pairGate.retryAfter) },
      );
      return;
    }
    let raw;
    try {
      raw = await readBody(req, 16 * 1024);
    } catch (e) {
      json(res, e.message === "payload_too_large" ? 413 : 400, {
        error: e.message || "bad_body",
        maxRequestBytes: e.maxRequestBytes,
      });
      return;
    }
    let body;
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      json(res, 400, { error: "invalid_json" });
      return;
    }
    const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim() : "";
    if (!deviceId || deviceId.length > 128 || /[:\s]/.test(deviceId)) {
      json(res, 400, { error: "invalid_device_id" });
      return;
    }
    const deviceName =
      typeof body?.deviceName === "string" && body.deviceName.trim()
        ? body.deviceName.trim().slice(0, 64)
        : "未命名设备";
    const deviceSecret = randomBytes(32).toString("hex");
    const secretHash = sha256Hex(deviceSecret);
    const result = await enqueueWrite(async () => {
      // 尚无任何文档时也允许先配对：建立只含设备表的占位状态（doc 为 null）
      const base = state || {
        revision: 0,
        etag: "",
        doc: null,
        updatedAt: 0,
        epoch: 0,
        devices: {},
        deletions: {},
        reclaimedIds: [],
      };
      const previous = base.devices?.[deviceId] || {};
      const devices = normalizeDevices({
        ...base.devices,
        [deviceId]: {
          ...previous,
          deviceId,
          deviceName,
          secretHash,
          firstSeenAt: previous.firstSeenAt || Date.now(),
          lastSeenAt: Date.now(),
          // 重新配对即视为复活：旧退役标记随新凭据一并清除
          retiredAt: 0,
        },
      });
      const next = { ...base, devices };
      try {
        await saveToDisk(next, { rotateSnapshot: false });
      } catch (e) {
        console.error("[sync-server] pair save failed", e);
        return { status: 500, body: { error: "save_failed" }, headers: {} };
      }
      state = next;
      return { status: 200, body: { ok: true, deviceId, deviceSecret }, headers: {} };
    });
    json(res, result.status, result.body, result.headers || {});
    return;
  }

  // 设备确认：客户端已把 revision 持久保存到本地后调用。
  // 只记录确认进度，不做任何删除或回收决定。
  if (url.pathname === "/v1/sync/confirm" && method === "POST") {
    let raw;
    try {
      raw = await readBody(req, 64 * 1024);
    } catch (e) {
      json(res, e.message === "payload_too_large" ? 413 : 400, {
        error: e.message || "bad_body",
        maxRequestBytes: e.maxRequestBytes,
      });
      return;
    }
    let body;
    try {
      body = JSON.parse(raw || "null");
    } catch {
      json(res, 400, { error: "invalid_json" });
      return;
    }
    const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim() : "";
    const confirmedRevision = body?.revision;
    if (!deviceId) {
      json(res, 400, { error: "invalid_device_id" });
      return;
    }
    if (req.authKind === "device" && deviceId !== req.authDevice) {
      json(res, 403, { error: "device_mismatch", deviceId, expectedDeviceId: req.authDevice || "" });
      return;
    }
    if (!Number.isSafeInteger(confirmedRevision) || confirmedRevision < 0) {
      json(res, 400, { error: "invalid_revision" });
      return;
    }
    const result = await enqueueWrite(async () => {
      if (!state) {
        return { status: 409, body: { error: "no_state" }, headers: {} };
      }
      // 已退役设备不得确认：否则它的确认会错误地让墓碑被判定为「全员已确认」。
      if (state.devices?.[deviceId]?.retiredAt) {
        return { status: 403, body: { error: "device_retired", deviceId }, headers: {} };
      }
      // 只接受不超前于当前服务端 revision 的确认，防止伪造未来确认。
      if (confirmedRevision > state.revision) {
        return { status: 409, body: { error: "revision_ahead", revision: state.revision }, headers: {} };
      }
      const nextState = {
        ...state,
        devices: withDeviceTouched(state.devices, deviceId, {
          now: Date.now(),
          confirmedRevision,
          epoch: state.epoch || 0,
          protocol: Number.isSafeInteger(body?.protocol) ? body.protocol : SERVER_PROTOCOL,
        }),
      };
      try {
        await saveToDisk(nextState, { rotateSnapshot: false });
      } catch (e) {
        console.error("[sync-server] confirm save failed", e);
        return { status: 500, body: { error: "save_failed" }, headers: {} };
      }
      state = nextState;
      return {
        status: 200,
        body: { ok: true, revision: state.revision, epoch: state.epoch || 0 },
        headers: {},
      };
    });
    json(res, result.status, result.body, result.headers || {});
    return;
  }

  // 设备表只读视图：用于排查「谁确认到哪个版本」，不含任何书签内容。
  if (url.pathname === "/v1/sync/devices" && method === "GET") {
    if (!requireMaster(req, res)) return;
    if (!state) {
      json(res, 404, { error: "not_found" });
      return;
    }
    json(res, 200, {
      revision: state.revision,
      epoch: state.epoch || 0,
      devices: Object.values(state.devices || {}).map((device) => {
        // secretHash 绝不出网：设备列表响应必须先剥掉凭据哈希再序列化
        const safe = { ...device };
        delete safe.secretHash;
        return safe;
      }),
      deletions: state.deletions || {},
      // 只读诊断：哪些墓碑已经可以被回收（本阶段不执行回收）
      reclaimCandidates: computeReclaimCandidates(state),
    });
    return;
  }

  // 设备退役 / 复职：显式管理设备表，避免废弃设备永久卡住墓碑回收。
  // 管理操作，仅主管理 Token 可调用。
  // body: { deviceId: string, retired: boolean }
  if (url.pathname === "/v1/sync/devices/retire" && method === "POST") {
    if (!requireMaster(req, res)) return;
    let raw;
    try {
      raw = await readBody(req, 16 * 1024);
    } catch (e) {
      json(res, e.message === "payload_too_large" ? 413 : 400, {
        error: e.message || "bad_body",
        maxRequestBytes: e.maxRequestBytes,
      });
      return;
    }
    let body;
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      json(res, 400, { error: "invalid_json" });
      return;
    }
    const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim() : "";
    if (!deviceId) {
      json(res, 400, { error: "invalid_device_id" });
      return;
    }
    const retired = body?.retired !== false;
    const result = await enqueueWrite(async () => {
      if (!state) return { status: 409, body: { error: "no_state" }, headers: {} };
      const existing = state.devices?.[deviceId];
      if (!existing) return { status: 404, body: { error: "device_not_found", deviceId }, headers: {} };
      const devices = normalizeDevices({
        ...state.devices,
        [deviceId]: { ...existing, retiredAt: retired ? Date.now() : 0 },
      });
      const next = { ...state, devices };
      try {
        await saveToDisk(next, { rotateSnapshot: false });
      } catch (e) {
        console.error("[sync-server] retire save failed", e);
        return { status: 500, body: { error: "save_failed" }, headers: {} };
      }
      state = next;
      idempotency.clear();
      return {
        status: 200,
        body: {
          ok: true,
          deviceId,
          retired,
          deviceCount: Object.keys(devices).length,
          reclaimCandidates: computeReclaimCandidates(state),
        },
        headers: {},
      };
    });
    json(res, result.status, result.body, result.headers);
    return;
  }

  // 管理操作，仅主管理 Token 可调用。
  // body: { dryRun?: boolean, confirm?: "RECLAIM", maxCandidates?: number }
  if (url.pathname === "/v1/sync/snapshots" && method === "GET") {
    if (!requireMaster(req, res)) return;
    json(res, 200, { ok: true, snapshots: await listHistorySnapshots() });
    return;
  }

  if (url.pathname === "/v1/sync/snapshots/restore" && method === "POST") {
    if (!requireMaster(req, res)) return;
    let raw;
    try {
      raw = await readBody(req, 16 * 1024);
    } catch (e) {
      json(res, e.message === "payload_too_large" ? 413 : 400, {
        error: e.message || "bad_body",
        maxRequestBytes: e.maxRequestBytes,
      });
      return;
    }
    let body = {};
    try {
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      json(res, 400, { error: "invalid_json" });
      return;
    }
    if (body?.confirm !== "RESTORE") {
      json(res, 400, { error: "confirmation_required", expected: "RESTORE" });
      return;
    }
    const snapId = typeof body?.id === "string" ? body.id.trim() : "";
    if (!isValidSnapshotId(snapId)) {
      json(res, 400, { error: "invalid_snapshot_id" });
      return;
    }
    const result = await enqueueWrite(async () => {
      const snapPath = path.join(path.dirname(DATA_FILE), ".snapshots", snapId);
      let snapRaw;
      try {
        snapRaw = await readFile(snapPath, "utf8");
      } catch (e) {
        if (e?.code === "ENOENT") return { status: 404, body: { error: "snapshot_not_found" }, headers: {} };
        return { status: 500, body: { error: "snapshot_read_failed" }, headers: {} };
      }
      let snap;
      try {
        snap = JSON.parse(snapRaw);
      } catch {
        return { status: 400, body: { error: "invalid_snapshot_payload" }, headers: {} };
      }
      const docErr = validateSyncDocument(snap?.doc);
      if (docErr) {
        return { status: 400, body: { error: "invalid_snapshot_payload", detail: docErr }, headers: {} };
      }
      const nextRevision = Math.max(state?.revision || 0, Number(snap?.revision) || 0) + 1;
      const nextEpoch = (state?.epoch || 0) + 1;
      const nextDoc = { ...snap.doc, revision: nextRevision };
      nextDoc.contentHash = hashSyncDocument(nextDoc);
      const nextDevices = {};
      for (const [id, device] of Object.entries(state?.devices || snap?.devices || {})) {
        nextDevices[id] = {
          ...device,
          lastConfirmedEpoch: 0,
          lastConfirmedRevision: 0,
          lastSeenAt: device.lastSeenAt,
        };
      }
      const nextState = {
        revision: nextRevision,
        etag: etagOf(nextDoc, nextRevision),
        doc: nextDoc,
        updatedAt: Date.now(),
        epoch: nextEpoch,
        devices: normalizeDevices(nextDevices),
        deletions: normalizeDeletions(snap?.deletions),
        reclaimedIds: normalizeReclaimedIds(snap?.reclaimedIds),
      };
      try {
        await saveToDisk(nextState);
      } catch (e) {
        console.error("[sync-server] snapshot restore save failed", e);
        return { status: 500, body: { error: "save_failed" }, headers: {} };
      }
      state = nextState;
      idempotency.clear();
      return {
        status: 200,
        body: {
          ok: true,
          restoredFrom: snapId,
          revision: nextRevision,
          epoch: nextEpoch,
          encrypted: isEncryptedSyncEnvelope(nextDoc),
        },
        headers: {
          ETag: nextState.etag,
          "X-Sync-Revision": String(nextRevision),
          "X-Sync-Epoch": String(nextEpoch),
        },
      };
    });
    json(res, result.status, result.body, result.headers || {});
    return;
  }

  // 墓碑回收：默认只做演练（dryRun），真正执行需要显式 {"dryRun": false}。
  // 管理操作，仅主管理 Token 可调用。
  // 执行时递增 epoch，并原子落盘文档 + 设备表 + 删除索引。
  if (url.pathname === "/v1/sync/reclaim" && method === "POST") {
    if (!requireMaster(req, res)) return;
    let raw;
    try {
      raw = await readBody(req, 64 * 1024);
    } catch (e) {
      json(res, e.message === "payload_too_large" ? 413 : 400, {
        error: e.message || "bad_body",
        maxRequestBytes: e.maxRequestBytes,
      });
      return;
    }
    let body = {};
    if (raw.trim()) {
      try {
        body = JSON.parse(raw);
      } catch {
        json(res, 400, { error: "invalid_json" });
        return;
      }
    }
    const dryRun = body?.dryRun !== false;
    const maxCandidates =
      Number.isSafeInteger(body?.maxCandidates) && body.maxCandidates >= 0 ? body.maxCandidates : null;
    const result = await enqueueWrite(async () => {
      if (!state) return { status: 409, body: { error: "no_state" }, headers: {} };
      if (isEncryptedSyncEnvelope(state.doc)) {
        if (dryRun) {
          return {
            status: 200,
            body: {
              ok: true,
              dryRun: true,
              encrypted: true,
              candidates: [],
              candidateCount: 0,
              epoch: state.epoch || 0,
              revision: state.revision,
            },
            headers: {},
          };
        }
        return {
          status: 409,
          body: {
            error: "reclaim_unsupported_for_e2ee",
            encrypted: true,
            epoch: state.epoch || 0,
            revision: state.revision,
          },
          headers: {},
        };
      }
      const candidates = computeReclaimCandidates(state);
      if (dryRun) {
        return {
          status: 200,
          body: {
            ok: true,
            dryRun: true,
            candidates,
            candidateCount: candidates.length,
            epoch: state.epoch || 0,
            revision: state.revision,
          },
          headers: {},
        };
      }
      if (body?.confirm !== "RECLAIM") {
        return {
          status: 400,
          body: { error: "confirmation_required", expected: "RECLAIM" },
          headers: {},
        };
      }
      if (maxCandidates !== null && candidates.length > maxCandidates) {
        return {
          status: 409,
          body: { error: "candidate_limit_exceeded", candidateCount: candidates.length, maxCandidates },
          headers: {},
        };
      }
      if (!candidates.length) {
        return {
          status: 200,
          body: {
            ok: true,
            dryRun: false,
            reclaimed: [],
            candidateCount: 0,
            epoch: state.epoch || 0,
            revision: state.revision,
          },
          headers: {},
        };
      }
      const remove = new Set(candidates);
      const nextDoc = {
        ...state.doc,
        nodes: (state.doc.nodes || []).filter((node) => !remove.has(node.id)),
        groups: (state.doc.groups || []).filter((group) => !remove.has(group.id)),
        placements: (state.doc.placements || []).filter(
          (p) => !remove.has(p.nodeId) && !(p.parentKind === "folder" && remove.has(p.parentId)),
        ),
      };
      const nextRevision = state.revision + 1;
      const nextEpoch = (state.epoch || 0) + 1;
      nextDoc.revision = nextRevision;
      nextDoc.contentHash = hashSyncDocument(nextDoc);
      const nextDeletions = { ...state.deletions };
      for (const id of remove) delete nextDeletions[id];
      // 回收后所有设备必须重新确认新一代基线
      const nextDevices = {};
      for (const [id, device] of Object.entries(state.devices || {})) {
        nextDevices[id] = { ...device, lastConfirmedEpoch: 0, lastConfirmedRevision: 0, lastSeenAt: device.lastSeenAt };
      }
      const nextState = {
        revision: nextRevision,
        etag: etagOf(nextDoc, nextRevision),
        doc: nextDoc,
        updatedAt: Date.now(),
        epoch: nextEpoch,
        devices: nextDevices,
        deletions: nextDeletions,
        // 记录本次回收的 ID：旧客户端若重推这些墓碑，PUT 不再把它们记为新删除（防回涌）
        reclaimedIds: normalizeReclaimedIds([...(state.reclaimedIds || []), ...candidates]),
      };
      try {
        await saveToDisk(nextState);
      } catch (e) {
        console.error("[sync-server] reclaim save failed", e);
        return { status: 500, body: { error: "save_failed" }, headers: {} };
      }
      state = nextState;
      idempotency.clear();
      return {
        status: 200,
        body: {
          ok: true,
          dryRun: false,
          reclaimed: candidates,
          candidateCount: candidates.length,
          epoch: nextEpoch,
          revision: nextRevision,
        },
        headers: { "X-Sync-Epoch": String(nextEpoch) },
      };
    });
    json(res, result.status, result.body, result.headers || {});
    return;
  }

  if (url.pathname === "/v1/sync/state" && method === "GET") {
    // 占位状态（只配对过、从未写入文档）对客户端等价于「云端尚无数据」
    if (!state?.doc) {
      json(res, 404, { error: "not_found" });
      return;
    }
    json(
      res,
      200,
      {
        revision: state.revision,
        etag: state.etag,
        updatedAt: state.updatedAt,
        doc: state.doc,
      },
      {
        ETag: state.etag,
        "X-Sync-Revision": String(state.revision),
        "X-Sync-Epoch": String(state.epoch || 0),
      },
    );
    return;
  }

  if (url.pathname === "/v1/sync/state" && method === "PUT") {
    const idem = String(req.headers["idempotency-key"] || "").trim();

    let raw;
    try {
      raw = await readBody(req);
    } catch (e) {
      json(res, e.message === "payload_too_large" ? 413 : 400, {
        error: e.message || "bad_body",
        maxRequestBytes: e.maxRequestBytes,
      });
      return;
    }

    let doc;
    try {
      doc = JSON.parse(raw || "null");
    } catch {
      json(res, 400, { error: "invalid_json" });
      return;
    }
    if (!isRecord(doc)) {
      json(res, 400, { error: "invalid_doc" });
      return;
    }
    // 允许 { doc, revision } 包装或裸 SyncDocument
    if (doc.doc && typeof doc.doc === "object" && !Array.isArray(doc.doc)) {
      doc = doc.doc;
    }
    const result = await enqueueWrite(async () => {
      const validationError = validateSyncDocument(doc);
      if (validationError) {
        return { status: 400, body: { error: validationError }, headers: {} };
      }

      if (req.authKind === "device" && doc.deviceId.trim() !== req.authDevice) {
        return {
          status: 403,
          body: { error: "device_mismatch", deviceId: doc.deviceId, expectedDeviceId: req.authDevice || "" },
          headers: {},
        };
      }

      // 已退役设备不得写入：退役是显式动作，之后该设备再推任何数据都拒绝。
      // 用 403 而不是 401，便于客户端区分「令牌错误」与「设备已被移除」。
      if (state?.devices?.[doc.deviceId]?.retiredAt) {
        return {
          status: 403,
          body: { error: "device_retired", deviceId: doc.deviceId },
          headers: {},
        };
      }

      // 压缩代际栅栏：客户端若显式声明 epoch 且落后，拒绝旧整包回推。
      // 未声明 epoch 的旧客户端在第一阶段放行（继续永久保留墓碑）。
      const clientEpoch = req.headers["x-sync-epoch"];
      if (clientEpoch !== undefined && clientEpoch !== "") {
        const parsed = Number(clientEpoch);
        if (Number.isSafeInteger(parsed) && parsed < (state?.epoch || 0)) {
          return {
            status: 409,
            body: { error: "stale_epoch", epoch: state.epoch, revision: state.revision },
            headers: { "X-Sync-Epoch": String(state.epoch) },
          };
        }
      }

      if (idem && idempotency.has(idem)) {
        const cached = idempotency.get(idem);
        const requestHash = sha256Hex(
          JSON.stringify({
            raw,
            ifMatch: String(req.headers["if-match"] || ""),
            epoch: String(req.headers["x-sync-epoch"] || ""),
          }),
        );
        if (cached.requestHash !== requestHash) {
          return {
            status: 409,
            body: { error: "idempotency_key_reused", idempotencyKey: idem },
            headers: {},
          };
        }
        return { status: cached.status, body: cached.body, headers: cached.headers };
      }

      const ifMatch = String(req.headers["if-match"] || "").trim();
      // If-Match 只与「真实文档」比较：只配对过的占位状态（doc 为 null）等价于云端无数据，
      // 此时旧客户端带着别的服务器的 etag 前来首写不应被 412 拦截（否则它永远写不进来）
      if (state?.doc && ifMatch && ifMatch !== state.etag && ifMatch !== "*") {
        return {
          status: 412,
          body: {
            error: "precondition_failed",
            revision: state.revision,
            epoch: state.epoch || 0,
            etag: state.etag,
            doc: state.doc,
          },
          headers: {
            ETag: state.etag,
            "X-Sync-Revision": String(state.revision),
            "X-Sync-Epoch": String(state.epoch || 0),
          },
        };
      }

      const nextRevision = state ? state.revision + 1 : Math.max(1, Number(doc.revision) || 1);
      const nextDoc = { ...doc, revision: nextRevision };
      nextDoc.contentHash = hashSyncDocument(nextDoc);
      const now = Date.now();
      // 第一阶段：只记录设备与它最后写入的 revision，不做任何回收。
      // 文档与设备表在同一次落盘里提交，避免只写一半。
      const nextState = {
        revision: nextRevision,
        etag: etagOf(nextDoc, nextRevision),
        doc: nextDoc,
        updatedAt: now,
        epoch: state?.epoch || 0,
        devices: withDeviceTouched(state?.devices, doc.deviceId, {
          now,
          confirmedRevision: nextRevision,
        }),
        // 删除版本由服务端写入，客户端不可伪造
        deletions: collectNewDeletions(nextDoc, nextRevision, state?.deletions, state?.reclaimedIds),
        // PUT 也要原样保留 reclaimedIds：否则任何一次推送落盘都会把防御集合抹空
        reclaimedIds: normalizeReclaimedIds(state?.reclaimedIds),
      };
      try {
        await saveToDisk(nextState);
      } catch (e) {
        console.error("[sync-server] save failed", e);
        return { status: 500, body: { error: "save_failed" }, headers: {} };
      }
      state = nextState;

      const body = {
        ok: true,
        revision: state.revision,
        epoch: state.epoch || 0,
        etag: state.etag,
        updatedAt: state.updatedAt,
      };
      const headers = {
        ETag: state.etag,
        "X-Sync-Revision": String(state.revision),
        "X-Sync-Epoch": String(state.epoch || 0),
      };
      const cached = {
        status: 200,
        body,
        headers,
        requestHash: sha256Hex(
          JSON.stringify({
            raw,
            ifMatch: String(req.headers["if-match"] || ""),
            epoch: String(req.headers["x-sync-epoch"] || ""),
          }),
        ),
        at: Date.now(),
      };
      if (idem) {
        idempotency.set(idem, cached);
        // 简单清理：超过 200 条丢最旧
        if (idempotency.size > 200) {
          const first = idempotency.keys().next().value;
          idempotency.delete(first);
        }
      }
      return cached;
    });
    json(res, result.status, result.body, result.headers || {});
    return;
  }

  json(res, 404, { error: "not_found", path: url.pathname });
});

await loadFromDisk();
server.listen(PORT, HOST, () => {
  const address = server.address();
  console.log(`[sync-server] http://${HOST}:${address.port}`);
  console.log(`[sync-server] GET/PUT /v1/sync/state  GET /health`);
  console.log(`[sync-server] auth: ${TOKEN ? "Bearer token required" : "open (no TOKEN)"}`);
  console.log(`[sync-server] data: ${DATA_FILE}`);
  // 仅向启动本进程的父进程报告就绪；测试不再把其他服务的健康响应当作启动成功。
  if (process.send) process.send({ type: "sync-server-ready", port: address.port, pid: process.pid });
});
