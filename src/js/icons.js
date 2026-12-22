import {
  getFaviconCandidates,
  getSiteKey,
  isExtensionContext,
  isHttpUrl,
  isThirdPartyFaviconUrl,
  normalizeCandidateUrl,
  shouldBypassIconFailureCache,
  shouldSkipCandidate,
} from "./icon-candidates.js";
import { ICON_CACHE_ENTRY_MAX_CHARS, loadIconCache, saveIconCache } from "./storage.js";

export { getFaviconCandidates, getSiteKey, isThirdPartyFaviconUrl } from "./icon-candidates.js";

const FINAL_URL_CACHE = new Map();
const FINAL_URL_CACHE_MAX = 200;
const ICON_FAILURE_TTL_MS = 24 * 60 * 60 * 1000;
// 失败退避表：失败次数越多下次重试等待越久，封顶 7 天，避免持续打挂的站点被反复请求。
const ICON_FAILURE_BACKOFF_STEPS = [
  15 * 60 * 1000, // 1 次：15 分钟
  60 * 60 * 1000, // 2 次：1 小时
  6 * 60 * 60 * 1000, // 3 次：6 小时
  ICON_FAILURE_TTL_MS, // 4 次：24 小时
  7 * 24 * 60 * 60 * 1000, // 5+ 次：7 天
];

/**
 * 全局抓取并发上限：tile fallback / 后台抓取共享此信号量，
 * 避免一次渲染 N 个 tile 全部并发触发请求风暴。
 */
const ICON_FETCH_CONCURRENCY = 6;
let _iconFetchActive = 0;
const _iconFetchQueue = [];

function acquireIconFetchSlot() {
  if (_iconFetchActive < ICON_FETCH_CONCURRENCY) {
    _iconFetchActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    _iconFetchQueue.push(resolve);
  });
}

function releaseIconFetchSlot() {
  _iconFetchActive = Math.max(0, _iconFetchActive - 1);
  const next = _iconFetchQueue.shift();
  if (next) {
    _iconFetchActive += 1;
    next();
  }
}

async function runWithIconFetchConcurrency(task) {
  await acquireIconFetchSlot();
  try {
    return await task();
  } finally {
    releaseIconFetchSlot();
  }
}

/**
 * 在全局抓取并发上限内执行 task。供 app.js 的 tile fallback / 后台抓取共用，
 * 避免一次渲染 N 个 tile 全部并发触发请求风暴。
 * @param {() => Promise<any>} task
 * @returns {Promise<any>}
 */
export async function withIconFetchConcurrency(task) {
  return runWithIconFetchConcurrency(task);
}

export function hashColor(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  const c = (hash & 0x00ffffff).toString(16).toUpperCase();
  return `#${"00000".substring(0, 6 - c.length)}${c}`;
}

/**
 * 字母头像：128x128 canvas + 首字母大写。被 icons.js 与 app.js 共用。
 * @param {string} text
 * @param {string} [color]
 * @returns {string} dataURL
 */
export function avatarDataUrl(text, color) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.font = "bold 64px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text.slice(0, 1).toUpperCase(), 64, 72);
  return canvas.toDataURL("image/png");
}

function sanitizeCachedIconUrl(cache, key) {
  const entry = cache[key];
  if (isFailedCacheEntry(entry)) return "";
  if (!entry?.url) return "";
  const normalized = normalizeCandidateUrl(entry.url);
  if (!normalized || shouldSkipCandidate(normalized)) {
    delete cache[key];
    return "";
  }
  if (entry.url !== normalized) {
    cache[key] = { ...entry, url: normalized };
  }
  return normalized;
}

function isFailedCacheEntry(entry) {
  if (!entry?.failed) return false;
  if (!entry.ts) return true;
  return Date.now() - entry.ts < failureTtlMs(entry);
}

/**
 * 按失败次数返回退避 TTL：次数越多等待越久，封顶 7 天。
 * 兼容旧的 { failed: true }（无 attempts 字段）→ 视为 1 次，沿用 24h。
 */
function failureTtlMs(entry) {
  const attempts = Number(entry?.attempts) || 1;
  const idx = Math.min(attempts, ICON_FAILURE_BACKOFF_STEPS.length) - 1;
  return ICON_FAILURE_BACKOFF_STEPS[Math.max(0, idx)];
}

/**
 * 记录一次失败到缓存：累加 attempts 并按退避表设置失败时刻 ts。
 * isFailedCacheEntry 用 (now - ts < failureTtlMs) 判断仍在退避期。
 * 导出供 app.js 在 tile fallback / 后台抓取失败时统一写入。
 */
export function applyFailureToCache(cache, key, prevEntry) {
  const attempts = (Number(prevEntry?.attempts) || 0) + 1;
  cache[key] = { failed: true, attempts, ts: Date.now() };
}

async function resolveFinalUrl(pageUrl, timeoutMs = 6000) {
  try {
    if (!isHttpUrl(pageUrl)) return pageUrl;
    if (isExtensionContext()) return pageUrl;
    const cached = FINAL_URL_CACHE.get(pageUrl);
    if (cached && Date.now() - cached.ts < 12 * 60 * 60 * 1000) {
      return cached.url;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(pageUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
    });
    clearTimeout(timer);
    const finalUrl = res?.url || pageUrl;
    FINAL_URL_CACHE.set(pageUrl, { url: finalUrl, ts: Date.now() });
    if (FINAL_URL_CACHE.size > FINAL_URL_CACHE_MAX) {
      const oldest = FINAL_URL_CACHE.keys().next().value;
      FINAL_URL_CACHE.delete(oldest);
    }
    return finalUrl;
  } catch (_e) {
    // fetch 失败是预期行为（网络错误、超时等）
    return pageUrl;
  }
}

function buildFaviconUrl(url, options = {}) {
  const candidates = getFaviconCandidates(url, options);
  return candidates[0] || "";
}

/**
 * 验证图片 URL/dataURL 是否可加载且尺寸达标
 * @param {string} url
 * @param {number} minSize
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
export async function probeImage(url, minSize = 16, timeoutMs = 4000) {
  // SVG 在 Image 探测上各浏览器表现不一；扩展里 dataURL/svg 直接视为可用
  if (typeof url === "string" && (/^data:image\/svg\+xml/i.test(url) || /\.svg(\?|#|$)/i.test(url))) {
    return true;
  }
  return new Promise((resolve) => {
    const img = new Image();
    let done = false;
    const timer = setTimeout(() => finish(false), timeoutMs);
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(ok);
    };
    img.onload = () => finish(img.naturalWidth >= minSize && img.naturalHeight >= minSize);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

/**
 * 将远程图片 URL 抓取为 dataURL，便于缓存后瞬显。
 * 拒绝非图片 Content-Type（例如站点把 /favicon.ico 指到 JSON 网关）。
 * 抓取失败或图片无效（如 1x1 透明像素）时返回空字符串。
 */
export async function fetchAsDataUrl(url, timeoutMs = 8000) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, { signal: controller.signal, credentials: "omit", cache: "no-cache" });
    clearTimeout(timer);
    if (!res.ok) return "";
    const headerType = (res.headers.get("content-type") || "").toLowerCase();
    // 明显非图片（json/html/text）直接丢弃，避免把网关错误页当图标缓存
    if (headerType && !headerType.startsWith("image/") && !headerType.includes("svg")) {
      return "";
    }
    const blob = await res.blob();
    if (!blob || blob.size === 0 || blob.size > 512 * 1024) return "";
    // 再看 blob.type；有些环境 header 为空但 blob 能识别
    const blobType = (blob.type || "").toLowerCase();
    if (blobType && !blobType.startsWith("image/") && !blobType.includes("svg")) {
      return "";
    }
    // 魔数校验：JSON/HTML 伪装成 ico 时 blob.type 可能被误标
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    if (!looksLikeImageBytes(head, blobType || headerType)) {
      return "";
    }
    const type = blobType || headerType || "image/png";
    const safeType = type.startsWith("image/") || type.includes("svg") ? type : "image/png";
    const buffer = await blob.arrayBuffer();
    let dataUrl = bytesToDataUrl(new Uint8Array(buffer), safeType.includes("svg") ? "image/svg+xml" : safeType);
    if (!dataUrl) return "";
    // 多尺寸 ICO 等图片可正常显示，却可能超过缓存上限；先压缩，不能缓存则继续下一候选。
    if (dataUrl.length > ICON_CACHE_ENTRY_MAX_CHARS) {
      if (typeof Image !== "undefined" && typeof FileReader !== "undefined" && typeof document !== "undefined") {
        dataUrl = await compressImageFileToDataUrl(blob, 128, 0.85);
      }
      if (!dataUrl || dataUrl.length > ICON_CACHE_ENTRY_MAX_CHARS) {
        console.info("[homepage] 图标超过缓存上限，尝试下一候选", { url, maxChars: ICON_CACHE_ENTRY_MAX_CHARS });
        return "";
      }
      console.info("[homepage] 大尺寸图标已压缩，符合缓存上限", {
        url,
        sourceBytes: blob.size,
        cachedChars: dataUrl.length,
        maxChars: ICON_CACHE_ENTRY_MAX_CHARS,
      });
    }
    // SVG 在部分环境 probeImage 不可靠，对 svg 放宽：只要 dataURL 生成成功即接受
    if (safeType.includes("svg") || String(url).toLowerCase().includes(".svg")) {
      return dataUrl;
    }
    if (typeof Image !== "undefined" && (await probeImage(dataUrl))) return dataUrl;
    // 无 Image（如部分测试环境）时，魔数已通过则接受位图
    if (typeof Image === "undefined") return dataUrl;
    return "";
  } catch (_e) {
    return "";
  }
}

function bytesToDataUrl(bytes, mime) {
  try {
    if (typeof Buffer !== "undefined") {
      return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
    }
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const b64 = btoa(binary);
    return `data:${mime};base64,${b64}`;
  } catch (_e) {
    return "";
  }
}

/**
 * 粗检字节是否像图片（防 JSON/HTML 假 ico）
 * @param {Uint8Array} bytes
 * @param {string} mimeHint
 */
function looksLikeImageBytes(bytes, mimeHint = "") {
  if (!bytes || bytes.length < 4) return false;
  const hint = String(mimeHint || "").toLowerCase();
  if (hint.includes("svg") || hint.includes("image/svg")) {
    // svg 常以 < 或空白开头
    const text = String.fromCharCode(...bytes.slice(0, 16));
    return /<svg|<\?xml|<!doctype\s+svg/i.test(text) || text.trimStart().startsWith("<");
  }
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return true;
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes.length >= 12 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  // ICO / CUR
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) {
    return true;
  }
  // BMP
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return true;
  // 若声明 image/* 但魔数不认识，仍尝试（部分冷门格式）
  if (hint.startsWith("image/")) return true;
  // 明确像 JSON / HTML 则拒绝
  const headText = String.fromCharCode(...bytes.slice(0, 8)).trimStart();
  if (headText.startsWith("{") || headText.startsWith("[") || headText.startsWith("<!")) return false;
  return false;
}

export async function resolveIcon(node, settings, preloadedCache = null) {
  const base = node.title || node.url || "?";
  const allowThirdPartyFallback = settings?.iconThirdPartyFallback !== false;
  const isHttp = node.url ? isHttpUrl(node.url) : false;
  const siteKey = node.url ? getSiteKey(node.url) : "";
  const cache = preloadedCache || (await loadIconCache());
  const cacheKey = node.url || node.id;

  if (node.url && !isHttp) {
    if (cache[cacheKey]) {
      delete cache[cacheKey];
      await saveIconCache(cache);
    }
    return avatarDataUrl(base, node.color || hashColor(base));
  }

  if (node.iconType === "upload" && node.iconData) {
    if (siteKey && !cache[siteKey]) {
      cache[siteKey] = { dataUrl: node.iconData, ts: Date.now() };
      await saveIconCache(cache);
    }
    return node.iconData;
  }

  if (node.iconType === "remote" && node.iconData) {
    const remoteUrl = normalizeCandidateUrl(node.iconData);
    if (
      !remoteUrl ||
      shouldSkipCandidate(remoteUrl) ||
      (!allowThirdPartyFallback && isThirdPartyFaviconUrl(remoteUrl))
    ) {
      return avatarDataUrl(base, node.color || hashColor(base));
    }
    if (siteKey && !cache[siteKey]) {
      cache[siteKey] = { url: remoteUrl, ts: Date.now() };
      await saveIconCache(cache);
    }
    return remoteUrl;
  }

  if (node.iconType === "color") {
    const dataUrl = avatarDataUrl(base, node.color || hashColor(base));
    if (siteKey && !cache[siteKey]) {
      cache[siteKey] = { dataUrl, ts: Date.now() };
      await saveIconCache(cache);
    }
    return dataUrl;
  }

  let cacheChanged = false;
  let bypassedSubpathFailureCache = false;
  let recoveredCachedLegacyPlaceholder = false;

  // 只识别与当前节点生成头像完全相同的旧版占位缓存，不影响其他 letter 状态。
  if (["auto", "letter"].includes(node.iconType) && settings?.iconFetch === true) {
    const placeholder = avatarDataUrl(base, node.color || hashColor(base));
    for (const key of new Set([siteKey, cacheKey].filter(Boolean))) {
      if (cache[key]?.dataUrl === placeholder) {
        delete cache[key];
        cacheChanged = true;
        recoveredCachedLegacyPlaceholder = true;
      }
    }
  }

  // 自动图标子路径可能曾把失效的根图标写成失败缓存，保留现有重试条件。
  if (
    node.url &&
    (node.iconType !== "letter" || recoveredCachedLegacyPlaceholder) &&
    settings?.iconFetch &&
    shouldBypassIconFailureCache(node.url)
  ) {
    if (siteKey && cache[siteKey]?.failed) {
      delete cache[siteKey];
      cacheChanged = true;
      bypassedSubpathFailureCache = true;
    }
    if (cache[cacheKey]?.failed) {
      delete cache[cacheKey];
      cacheChanged = true;
      bypassedSubpathFailureCache = true;
    }
  }

  if (siteKey && cache[siteKey]) {
    if (isFailedCacheEntry(cache[siteKey])) {
      if (cacheChanged) await saveIconCache(cache);
      return avatarDataUrl(base, node.color || hashColor(base));
    }
    // 优先 dataURL（瞬显，无网络请求）
    if (cache[siteKey]?.dataUrl) {
      if (cacheChanged) await saveIconCache(cache);
      return cache[siteKey].dataUrl;
    }
    // 其次远程 URL（可能是旧缓存，render 时会后台迁移为 dataUrl）
    const safeUrl = sanitizeCachedIconUrl(cache, siteKey);
    if (!safeUrl && !cache[siteKey]) cacheChanged = true;
    if (safeUrl && (allowThirdPartyFallback || !isThirdPartyFaviconUrl(safeUrl))) {
      if (cacheChanged) await saveIconCache(cache);
      return safeUrl;
    }
  }

  if (cache[cacheKey]) {
    if (isFailedCacheEntry(cache[cacheKey])) {
      if (cacheChanged) await saveIconCache(cache);
      return avatarDataUrl(base, node.color || hashColor(base));
    }
    // 优先 dataURL（瞬显，无网络请求）
    if (cache[cacheKey]?.dataUrl) {
      if (cacheChanged) await saveIconCache(cache);
      return cache[cacheKey].dataUrl;
    }
    // 其次远程 URL
    const safeUrl = sanitizeCachedIconUrl(cache, cacheKey);
    if (!safeUrl && !cache[cacheKey]) cacheChanged = true;
    if (safeUrl && (allowThirdPartyFallback || !isThirdPartyFaviconUrl(safeUrl))) {
      if (cacheChanged) await saveIconCache(cache);
      return safeUrl;
    }
  }

  if (node.iconType === "letter") {
    if (recoveredCachedLegacyPlaceholder && node.url && settings?.iconFetch) {
      const candidate = getFaviconCandidates(node.url, { allowThirdPartyFallback })[0] || "";
      if (candidate) {
        const entry = { url: candidate, ts: Date.now() };
        cache[cacheKey] = entry;
        if (siteKey) cache[siteKey] = { ...entry };
        await saveIconCache(cache);
        console.info("[homepage] 旧版自动图标字母占位已恢复为 favicon 候选", {
          id: node.id,
          url: node.url,
          candidate,
        });
        return candidate;
      }
    }
    const dataUrl = avatarDataUrl(base, node.color || hashColor(base));
    if (siteKey && !cache[siteKey]) {
      cache[siteKey] = { dataUrl, ts: Date.now() };
      await saveIconCache(cache);
    } else if (cacheChanged) {
      await saveIconCache(cache);
    }
    return dataUrl;
  }

  // 失败缓存失效后立即返回首个安全候选，让图标管理器接管加载与后续候选回退。
  if (bypassedSubpathFailureCache || (node.url && node.iconType !== "letter" && settings?.iconFetch)) {
    const candidate = getFaviconCandidates(node.url, { allowThirdPartyFallback })[0] || "";
    if (candidate) {
      const entry = { url: candidate, ts: Date.now() };
      cache[cacheKey] = entry;
      if (siteKey) cache[siteKey] = { ...entry };
      await saveIconCache(cache);
      console.info("[homepage] 自动图标无可用缓存，开始加载候选", {
        url: node.url,
        candidate,
        cacheKeys: [siteKey, cacheKey].filter(Boolean),
      });
      return candidate;
    }
  }

  // 不再自动获取图标，只返回字母头像
  // 图标应该通过 fetchFaviconInBackground() 或手动刷新获取
  if (cacheChanged) await saveIconCache(cache);
  return avatarDataUrl(base, node.color || hashColor(base));
}

export async function refreshAllIcons(nodes, settings = null) {
  const allowThirdPartyFallback = settings?.iconThirdPartyFallback !== false;
  const cache = await loadIconCache();
  const tasks = nodes.filter((n) => n.url);
  const limit = 6;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const idx = cursor++;
      const node = tasks[idx];
      if (!node?.url) continue;
      const finalUrl = await resolveFinalUrl(node.url);
      const candidates = getFaviconCandidates(finalUrl, { allowThirdPartyFallback });
      let done = false;
      let successfulCandidate = "";
      for (const candidate of candidates) {
        if (!candidate) continue;
        const dataUrl = await fetchAsDataUrl(candidate);
        if (dataUrl) {
          cache[node.url] = { dataUrl, ts: Date.now() };
          const siteKey = getSiteKey(node.url);
          if (siteKey) cache[siteKey] = { dataUrl, ts: Date.now() };
          done = true;
          successfulCandidate = candidate;
          break;
        }
      }
      if (!done) {
        // 全部候选失败：记 failed，避免把坏 URL 当成功缓存
        applyFailureToCache(cache, node.url, cache[node.url]);
        const siteKey = getSiteKey(node.url);
        if (siteKey) applyFailureToCache(cache, siteKey, cache[siteKey]);
        console.warn("[homepage] 图标刷新候选全部失败", {
          id: node.id,
          title: node.title,
          url: node.url,
          candidateCount: candidates.length,
        });
      } else {
        console.info("[homepage] 图标刷新并写入缓存成功", {
          id: node.id,
          url: node.url,
          candidate: successfulCandidate,
          cachedChars: cache[node.url]?.dataUrl?.length || 0,
        });
      }
    }
  });
  await Promise.all(workers);
  await saveIconCache(cache);
}

export async function retryFailedIconsIfDue(settings) {
  const allowThirdPartyFallback = settings?.iconThirdPartyFallback !== false;
  const retryHour = settings.iconRetryHour ?? (settings.iconRetryAtSix ? 18 : "");
  if (retryHour === "" || retryHour === null || retryHour === undefined) return 0;
  const targetHour = Number(retryHour);
  if (!Number.isInteger(targetHour) || targetHour < 0 || targetHour > 23) return 0;
  const now = new Date();
  if (now.getHours() !== targetHour) return 0;
  const cache = await loadIconCache();
  let changed = false;
  // 只在退避期结束后重试失败条目；旧代码反而挑中退避期内的条目，导致过期失败缓存永远不重试。
  const keys = Object.keys(cache).filter((key) => {
    const entry = cache[key];
    return entry?.failed && (!entry.ts || !isFailedCacheEntry(entry));
  });
  if (!keys.length) return 0;
  const limit = 6;
  let cursor = 0;
  let recoveredCount = 0;
  const workers = Array.from({ length: Math.min(limit, keys.length) }, async () => {
    while (cursor < keys.length) {
      const idx = cursor++;
      const key = keys[idx];
      if (!cache[key]) continue;
      const raw = key.startsWith("site:") ? `https://${key.slice(5)}` : key;
      const candidates = getFaviconCandidates(raw, { allowThirdPartyFallback });
      let recovered = false;
      for (const candidate of candidates.length ? candidates : [buildFaviconUrl(raw, { allowThirdPartyFallback })]) {
        if (!candidate) continue;
        const dataUrl = await fetchAsDataUrl(candidate);
        if (dataUrl) {
          cache[key] = { dataUrl, ts: Date.now() };
          recovered = true;
          recoveredCount += 1;
          break;
        }
      }
      if (!recovered) {
        // 重试仍失败：累加 attempts 走退避表
        applyFailureToCache(cache, key, cache[key]);
      }
      changed = true;
    }
  });
  await Promise.all(workers);
  if (changed) await saveIconCache(cache);
  return recoveredCount;
}

export async function clearIconCacheForUrl(oldUrl, newUrl) {
  const cache = await loadIconCache();
  let changed = false;

  // 清除旧 URL 的缓存
  if (oldUrl && cache[oldUrl]) {
    delete cache[oldUrl];
    changed = true;
  }

  // 清除旧 URL 的站点缓存
  const oldSiteKey = getSiteKey(oldUrl);
  if (oldSiteKey && cache[oldSiteKey]) {
    delete cache[oldSiteKey];
    changed = true;
  }

  // 如果 URL 改变，也清除新 URL 的缓存，强制重新获取
  if (newUrl && oldUrl !== newUrl) {
    if (cache[newUrl]) {
      delete cache[newUrl];
      changed = true;
    }
    const newSiteKey = getSiteKey(newUrl);
    if (newSiteKey && cache[newSiteKey]) {
      delete cache[newSiteKey];
      changed = true;
    }
  }

  if (changed) await saveIconCache(cache);
}

/**
 * 将用户上传的图片文件通过 Canvas 压缩为指定最大尺寸的 WebP/PNG DataURL
 * @param {File|Blob} file
 * @param {number} maxDimension
 * @param {number} quality
 * @returns {Promise<string>}
 */
export async function compressImageFileToDataUrl(file, maxDimension = 128, quality = 0.85) {
  if (!file) return "";
  // 非标准图片类型或无 DOM 环境（测试态），走原生 FileReader 兜底
  if (typeof Image === "undefined" || typeof document === "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const dataUrl = reader.result;
      if (typeof dataUrl !== "string") {
        resolve("");
        return;
      }
      // svg 矢量图直接保留原样，无需 rasterize 压缩
      if (file.type === "image/svg+xml" || dataUrl.startsWith("data:image/svg+xml")) {
        resolve(dataUrl);
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          let { width, height } = img;
          if (!width || !height) {
            resolve(dataUrl);
            return;
          }
          if (width > maxDimension || height > maxDimension) {
            if (width > height) {
              height = Math.round((height * maxDimension) / width);
              width = maxDimension;
            } else {
              width = Math.round((width * maxDimension) / height);
              height = maxDimension;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          let compressed = canvas.toDataURL("image/webp", quality);
          // 若浏览器不支持 webp 导出，降级回 png
          if (!compressed?.startsWith("data:image/webp")) {
            compressed = canvas.toDataURL("image/png");
          }
          resolve(compressed);
        } catch {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * 读取图片文件并压缩为适合图标大小的 DataURL
 * @param {Blob|File} file
 * @returns {Promise<string>}
 */
export async function readIconAsDataUrl(file) {
  return compressImageFileToDataUrl(file, 128, 0.85);
}
