/**
 * 图标管线管理器（从 app.js 拆出，解耦第三阶段）。
 *
 * 职责：卡片图标的完整生命周期——字母头像占位、缓存解析、候选回退链、
 * 失败标记与退避、旧缓存迁移 dataURL、后台补抓、标题补抓、批量刷新。
 * 底层能力复用 icons.js（候选生成/探测/抓取/并发信号量）与 storage.js（图标缓存）。
 *
 * 用 IIFE 包裹：Firefox 版把所有模块拼成一个经典脚本，
 * 顶层 const/let 会和其它模块重名。IIFE 保证只暴露一个全局名。
 */

import {
  applyFailureToCache,
  avatarDataUrl,
  fetchAsDataUrl,
  getFaviconCandidates,
  getSiteKey,
  hashColor,
  isThirdPartyFaviconUrl,
  probeImage,
  refreshAllIcons,
  resolveIcon,
  withIconFetchConcurrency,
} from "./icons.js";
import { callExtensionApi, getChromeApi } from "./shared-utils.js";
import { loadIconCache, saveIconCache } from "./storage.js";

var HomepageIconManager = (() => {
  /**
   * 失败图标是否应重试（纯函数，供调度判定与单测）：
   * - 未配置重试小时（空/非法）→ 永不重试；
   * - 失败时间未知 → 允许重试；
   * - 失败当天不重试（已试过）；次日起，到达配置小时后允许重试。
   * @param {number} failedAt 上次失败时间戳（毫秒）
   * @param {number|string} retryHour 每日重试小时（0-23；""/undefined 表示禁用）
   * @param {number} [now] 当前时间戳
   * @returns {boolean}
   */
  function shouldRetryFailedIcon(failedAt, retryHour, now = Date.now()) {
    // 注意 Number("") === 0：空串（未配置）必须显式排除，否则会被当成“每天 0 点重试”
    if (retryHour === "" || retryHour === null || retryHour === undefined) return false;
    const hour = Number(retryHour);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return false;
    const failed = Number(failedAt);
    if (!Number.isFinite(failed) || failed <= 0) return true;
    if (now <= failed) return false;
    const failedDate = new Date(failed);
    const nowDate = new Date(now);
    const sameDay =
      failedDate.getFullYear() === nowDate.getFullYear() &&
      failedDate.getMonth() === nowDate.getMonth() &&
      failedDate.getDate() === nowDate.getDate();
    if (sameDay) return false;
    return nowDate.getHours() >= hour;
  }

  /** 进行中的旧缓存迁移 URL 集合（防同一站点并发迁移） */
  const _migratingIcons = new Set();

  /**
   * @param {{
   *   getData: () => object,
   *   persistData: () => Promise<void>,
   *   render: () => void,
   *   stampNodeFieldChanges?: (node: object, changes: object) => void,
   *   probeTimeoutMs?: number,
   *   titleTimeoutMs?: number,
   * }} deps
   */
  function createIconManager(deps) {
    const probeTimeoutMs = Number(deps.probeTimeoutMs) > 0 ? Number(deps.probeTimeoutMs) : 6000;
    const titleTimeoutMs = Number(deps.titleTimeoutMs) > 0 ? Number(deps.titleTimeoutMs) : 6000;

    /** Canvas 首字彩色头像（无图标时的占位/最终兜底） */
    function generateLetterAvatar(text, color) {
      const base = text || "?";
      return avatarDataUrl(base, color || hashColor(base));
    }

    /**
     * 解析节点应显示的图标 URL（或 dataURL / 字母头像）。
     * 文件夹与无 URL 节点直接用字母头像；其余走 icons.js 的缓存解析。
     * @param {object} node
     * @param {object} [preloadedCache] 预加载的图标缓存（渲染批次共享，避免逐 tile 读存储）
     */
    async function resolveIconUrl(node, preloadedCache = null) {
      if (!node) return generateLetterAvatar("?");
      if (node.type === "folder" || !node.url) return generateLetterAvatar(node.title || node.id || "?", node.color);
      return resolveIcon(node, deps.getData()?.settings, preloadedCache);
    }

    function probeImageWithIconTimeout(url) {
      // 复用 icons.js 的 probeImage（带 done 守卫与超时），仅注入本模块的超时常量
      return probeImage(url, 16, probeTimeoutMs);
    }

    async function markIconLoadFailed(url) {
      if (!url) return;
      const cache = await loadIconCache();
      applyFailureToCache(cache, url, cache[url]);
      const siteKey = getSiteKey(url);
      if (siteKey) applyFailureToCache(cache, siteKey, cache[siteKey]);
      await saveIconCache(cache);
    }

    function allowThirdPartyFallback() {
      return deps.getData()?.settings?.iconThirdPartyFallback !== false;
    }

    /**
     * 渲染期候选回退：img 加载失败后按候选顺序换下一个可用 favicon。
     * 在全局并发信号量内串行尝试，避免一次渲染 N 个 tile 全部并发触发请求风暴。
     */
    async function trySwitchToNextFavicon(url, triedCandidates) {
      if (!url) return "";
      const candidates = getFaviconCandidates(url, { allowThirdPartyFallback: allowThirdPartyFallback() });
      if (!candidates.length) return "";
      return withIconFetchConcurrency(async () => {
        const cache = await loadIconCache();
        const siteKey = getSiteKey(url);
        for (const candidate of candidates) {
          if (triedCandidates.has(candidate)) continue;
          triedCandidates.add(candidate);
          const ok = await probeImageWithIconTimeout(candidate);
          if (!ok) continue;
          // 抓取为 dataURL 后缓存，下次打开页面可瞬显
          const dataUrl = await fetchAsDataUrl(candidate);
          if (dataUrl) {
            cache[url] = { dataUrl, ts: Date.now() };
            if (siteKey) cache[siteKey] = { dataUrl, ts: Date.now() };
            await saveIconCache(cache);
            return dataUrl;
          }
          // dataURL 化失败时退回远程 URL
          cache[url] = { url: candidate, ts: Date.now() };
          if (siteKey) cache[siteKey] = { url: candidate, ts: Date.now() };
          await saveIconCache(cache);
          return candidate;
        }
        return "";
      });
    }

    /**
     * 旧缓存只有远程 URL（{ url }）：后台异步抓取为 dataURL 并更新缓存，
     * 成功后直接更新 img.src，避免全量 render 闪烁。
     */
    async function migrateIconCacheToDataUrl(node, img, isStale = null) {
      if (!node?.url || !["auto", "letter"].includes(node.iconType) || _migratingIcons.has(node.url)) return;
      _migratingIcons.add(node.url);
      try {
        const cache = await loadIconCache();
        const siteKey = getSiteKey(node.url);
        const entry = (siteKey && cache[siteKey]) || cache[node.url];
        if (!entry || entry.dataUrl || !entry.url) return;
        if (!allowThirdPartyFallback() && isThirdPartyFaviconUrl(entry.url)) return;
        const dataUrl = await fetchAsDataUrl(entry.url);
        if (!dataUrl) return;
        cache[node.url] = { dataUrl, ts: Date.now() };
        if (siteKey) cache[siteKey] = { dataUrl, ts: Date.now() };
        await saveIconCache(cache);
        if (isStale?.() || !img?.isConnected) return;
        img.onerror = null;
        img.onload = null;
        img.src = dataUrl;
      } finally {
        _migratingIcons.delete(node.url);
      }
    }

    /**
     * 绑定卡片图标：先字母头像占位，缓存解析后异步替换；
     * 远程 URL 失败时按候选回退，全部失败则标记失败并回到字母头像。
     * @param {HTMLImageElement} img
     * @param {object} node
     * @param {{cache?: object, isStale?: () => boolean}} [opts]
     *   isStale：渲染批次已过期（seq 不匹配）时放弃更新 DOM
     */
    function bindTileIcon(img, node, opts = {}) {
      const fallback = generateLetterAvatar(node.title || node.url || "?", node.color);
      img.src = fallback;
      void resolveIconUrl(node, opts.cache).then((iconSrc) => {
        if (opts.isStale?.() || !img.isConnected) return;
        const settings = deps.getData()?.settings;
        if (node.url && !iconSrc.startsWith("data:")) {
          const triedCandidates = new Set([iconSrc]);
          let switching = false;
          const tryNext = async (reason = "load_error") => {
            if (switching || opts.isStale?.() || !img.isConnected) return;
            // 自动抓取关闭时仍监听加载失败，但只回退占位图，不发起候选请求。
            if (!deps.getData()?.settings?.iconFetch) {
              console.warn("[homepage] 远程图标不可用，自动获取已关闭，回退字母头像", {
                url: node.url,
                reason,
                width: img.naturalWidth,
                height: img.naturalHeight,
              });
              img.onerror = null;
              img.onload = null;
              img.src = fallback;
              return;
            }
            switching = true;
            try {
              const nextIcon = await trySwitchToNextFavicon(node.url, triedCandidates);
              if (opts.isStale?.() || !img.isConnected) return;
              if (nextIcon) {
                if (nextIcon.startsWith("data:")) {
                  img.onerror = null;
                  img.onload = null;
                }
                img.src = nextIcon;
                return;
              }
              img.onerror = null;
              img.onload = null;
              img.src = fallback;
              console.warn("[homepage] 图标候选均不可用，回退字母头像", { url: node.url, reason });
              await markIconLoadFailed(node.url);
            } finally {
              switching = false;
            }
          };
          img.onerror = () => tryNext("load_error");
          img.onload = () => {
            if (img.naturalWidth < 16 || img.naturalHeight < 16) {
              void tryNext("undersized_image");
            }
          };
          img.src = iconSrc;
          if (settings?.iconFetch) {
            // 旧缓存只有远程 URL，后台异步抓取为 dataURL 更新缓存
            void migrateIconCacheToDataUrl(node, img, opts.isStale);
          }
          return;
        }
        img.src = iconSrc;
      });
    }

    /**
     * 立即抓取一次 favicon（编辑卡片对话框用）：
     * 只写图标缓存，不改 node、不 persist——「取消」后不落盘。
     */
    async function fetchFaviconNow(nodeId, url) {
      const candidates = getFaviconCandidates(url, { allowThirdPartyFallback: allowThirdPartyFallback() });
      if (!candidates.length) return false;
      return withIconFetchConcurrency(async () => {
        const cache = await loadIconCache();
        const siteKey = getSiteKey(url);
        for (const candidate of candidates) {
          const dataUrl = await fetchAsDataUrl(candidate);
          if (!dataUrl) continue;
          cache[url] = { dataUrl, ts: Date.now() };
          if (siteKey) cache[siteKey] = { dataUrl, ts: Date.now() };
          await saveIconCache(cache);
          const target = deps.getData()?.nodes?.[nodeId];
          // 仅当抓取的就是当前已保存 URL 时，清 pending 标记（仍不 persist，由调用方决定）
          if (target && target.url === url) {
            target.iconPending = false;
          }
          return true;
        }
        applyFailureToCache(cache, url, cache[url]);
        if (siteKey) applyFailureToCache(cache, siteKey, cache[siteKey]);
        await saveIconCache(cache);
        return false;
      });
    }

    /** 进行中的后台抓取任务集合（nodeId::url），避免重复触发并发抓取 */
    const _pendingIconFetches = new Set();
    /** 进行中的后台标题抓取集合（nodeId::url），避免重复打开静默标签页 */
    const _pendingTitleFetches = new Set();

    function isActiveItemWithUrl(node, url) {
      return !!(node && !node.deletedAt && !node.purgedAt && node.url === url);
    }

    /** 后台补抓 pending 图标：成功/失败都会清 iconPending 并持久化 */
    async function fetchFaviconInBackground(nodeId, url) {
      if (!nodeId || !url || !deps.getData()?.settings?.iconFetch) return;
      const fetchKey = `${nodeId}::${url}`;
      if (_pendingIconFetches.has(fetchKey)) return;
      const candidates = getFaviconCandidates(url, { allowThirdPartyFallback: allowThirdPartyFallback() });
      if (!candidates.length) return;
      _pendingIconFetches.add(fetchKey);
      try {
        // 在全局并发信号量内串行尝试候选，避免多节点并发抓取触发请求风暴
        await withIconFetchConcurrency(async () => {
          if (!isActiveItemWithUrl(deps.getData()?.nodes?.[nodeId], url)) return;
          const cache = await loadIconCache();
          const siteKey = getSiteKey(url);
          for (const candidate of candidates) {
            const ok = await probeImageWithIconTimeout(candidate);
            if (!ok) continue;
            const dataUrl = await fetchAsDataUrl(candidate);
            cache[url] = dataUrl ? { dataUrl, ts: Date.now() } : { url: candidate, ts: Date.now() };
            if (siteKey) cache[siteKey] = { ...cache[url] };
            await saveIconCache(cache);
            const target = deps.getData()?.nodes?.[nodeId];
            if (!isActiveItemWithUrl(target, url) || !target.iconPending) return;
            target.iconPending = false;
            await deps.persistData();
            deps.render();
            return;
          }
          // 全部候选失败：始终记录失败次数退避，仅当节点存活且 URL 未变动时才清除 pending
          applyFailureToCache(cache, url, cache[url]);
          if (siteKey) applyFailureToCache(cache, siteKey, cache[siteKey]);
          await saveIconCache(cache);
          const target = deps.getData()?.nodes?.[nodeId];
          if (isActiveItemWithUrl(target, url) && target.iconPending) {
            target.iconPending = false;
            await deps.persistData();
            deps.render();
          }
        });
      } finally {
        _pendingIconFetches.delete(fetchKey);
      }
    }

    /** 处理所有 iconPending 节点（导入/新增后调用） */
    function processPendingIconFetches() {
      const data = deps.getData();
      if (!data?.settings?.iconFetch || !data?.nodes) return;
      for (const node of Object.values(data.nodes)) {
        if (node?.type === "item" && !node.deletedAt && !node.purgedAt && node.iconPending && node.url) {
          void fetchFaviconInBackground(node.id, node.url);
        }
      }
    }

    /** 兼容 Chrome 回调与 Firefox/Safari Promise-only 的 tabs API 调用，并确保消费 runtime.lastError */
    function callTabsApi(tabs, methodName, ...args) {
      if (typeof tabs?.[methodName] !== "function") return Promise.resolve(null);
      return callExtensionApi(getChromeApi(), tabs, methodName, args)
        .then((value) => value ?? null)
        .catch(() => null);
    }

    /** 纯 Web / 无 tabs 环境返回空串（安全降级） */
    async function fetchTitleViaTab(url) {
      const api = getChromeApi();
      if (!api?.tabs?.create || !api?.tabs?.remove) return "";
      const tab = await callTabsApi(api.tabs, "create", { url, active: false });
      if (!tab?.id) return "";
      const tabId = tab.id;
      return new Promise((resolve) => {
        let settled = false;
        let removedExternally = false;
        let timeout = null;
        const onUpdated = (id, info, updatedTab) => {
          if (id === tabId && info?.status === "complete") {
            finish(updatedTab?.title || "");
          }
        };
        const onRemoved = (closedTabId) => {
          if (closedTabId !== tabId) return;
          removedExternally = true;
          finish("");
        };
        const finish = (title) => {
          if (settled) return;
          settled = true;
          if (timeout) clearTimeout(timeout);
          try {
            api.tabs.onUpdated?.removeListener?.(onUpdated);
            api.tabs.onRemoved?.removeListener?.(onRemoved);
          } catch (_e) {
            // ignore
          }
          if (removedExternally) {
            resolve(title || "");
            return;
          }
          void callTabsApi(api.tabs, "remove", tabId).finally(() => resolve(title || ""));
        };
        timeout = setTimeout(() => finish(""), titleTimeoutMs);
        try {
          if (!api.tabs.onUpdated?.addListener) {
            finish("");
            return;
          }
          api.tabs.onUpdated.addListener(onUpdated);
          api.tabs.onRemoved?.addListener?.(onRemoved);
        } catch (_e) {
          finish("");
        }
      });
    }

    /** 后台补抓标题：通过静默标签页读取页面 title 后回写节点 */
    async function fetchTitleInBackground(nodeId, url) {
      if (!nodeId || !url || !/^https?:\/\//i.test(url)) return;
      const initial = deps.getData()?.nodes?.[nodeId];
      if (!isActiveItemWithUrl(initial, url) || !initial.titlePending) return;
      const fetchKey = `${nodeId}::${url}`;
      if (_pendingTitleFetches.has(fetchKey)) return;
      _pendingTitleFetches.add(fetchKey);
      try {
        const title = await fetchTitleViaTab(url);
        if (!title) return;
        const target = deps.getData()?.nodes?.[nodeId];
        if (!isActiveItemWithUrl(target, url) || !target.titlePending) return;
        deps.stampNodeFieldChanges?.(target, { titleChanged: true });
        target.title = title;
        target.titlePending = false;
        await deps.persistData();
        deps.render();
      } finally {
        _pendingTitleFetches.delete(fetchKey);
      }
    }

    /** 批量刷新全部节点图标（复用 icons.js 的 6 路并发控制）并重渲染 */
    async function batchRefreshAllIcons(nodes) {
      const data = deps.getData();
      await refreshAllIcons(Array.isArray(nodes) ? nodes : Object.values(data?.nodes || {}), data?.settings);
      deps.render();
    }

    return {
      generateLetterAvatar,
      resolveIconUrl,
      bindTileIcon,
      markIconLoadFailed,
      trySwitchToNextFavicon,
      migrateIconCacheToDataUrl,
      fetchFaviconNow,
      fetchFaviconInBackground,
      processPendingIconFetches,
      fetchTitleInBackground,
      batchRefreshAllIcons,
    };
  }

  return { createIconManager, shouldRetryFailedIcon };
})();

// ESM 构建（Chrome/Safari）从这里取；Firefox 拼接时会剥掉 export，改用上面的全局变量。
export const createIconManager = HomepageIconManager.createIconManager;
export const shouldRetryFailedIcon = HomepageIconManager.shouldRetryFailedIcon;
