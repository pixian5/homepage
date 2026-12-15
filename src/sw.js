/**
 * PWA 离线 Service Worker（纯 Web / PWA 模式）。
 *
 * 策略：
 * - install：完整预缓存本次发布的页面、样式和前端模块，任一失败保留旧版本；
 * - activate：旧页面关闭后切换，保留前一版完整缓存供回退；
 * - fetch：发布内静态资源固定从该版缓存读取，避免新旧模块混用，
 *   导航请求无缓存时回退 newtab.html——离线打开即是完整应用。
 *
 * 仅在非扩展环境注册（见 shared-utils.registerServiceWorkerIfNeeded）；
 * 扩展环境自带打包资源，Service Worker 无意义且会干扰调试。
 */

const RELEASE_VERSION = "27.8.9";
const CACHE_VERSION = "homepage-pwa-" + RELEASE_VERSION;

/** 预缓存清单：页面外壳 + 样式 + 前端模块（与 scripts/firefox-modules.json 的 app 链路对应） */
const PRECACHE_URLS = [
  "newtab.html",
  "styles.css",
  "manifest.webmanifest",
  "logo.png",
  "js/error-bootstrap.js",
  "js/app.js",
  "js/app-actions.js",
  "js/app-i18n.js",
  "js/shared-utils.js",
  "js/storage-listener.js",
  "js/pinyin-match.js",
  "js/search-manager.js",
  "js/command-palette.js",
  "js/sync_policy.js",
  "js/data-utils.js",
  "js/dedupe-bookmarks.js",
  "js/bookmark-html.js",
  "js/drag-geometry.js",
  "js/keyboard-navigator.js",
  "js/drag-manager.js",
  "js/touch-drag-manager.js",
  "js/safari_native_storage.js",
  "js/local-data-merge.js",
  "js/storage.js",
  "js/backup-store.js",
  "js/runtime-diagnostics.js",
  "js/notification-hub.js",
  "js/icon-candidates.js",
  "js/icons.js",
  "js/cache-cleaner.js",
  "js/icon-manager.js",
  "js/bing-wallpaper.js",
  "js/visit-history.js",
  "js/history-manager.js",
  "js/sync_settings.js",
  "js/sync_ids.js",
  "js/sync_projection.js",
  "js/sync_crypto.js",
  "js/sync_merge.js",
  "js/sync_bundle.js",
  "js/sync_pack.js",
  "js/sync_outbox.js",
  "js/sync_http_transport.js",
  "js/sync_device_auth.js",
  "js/sync_state_store.js",
  "js/sync_conflict_resolver.js",
  "js/sync_engine.js",
  "js/background-sync.js",
  "js/sync-banner.js",
  "js/sync-startup-coordinator.js",
  "js/ui-utils.js",
  "js/context-menu.js",
  "js/modal-manager.js",
  "js/import-export.js",
  "js/sync-settings-panel.js",
  "js/settings-form-renderer.js",
  "js/settings-controller.js",
  "js/settings-state-coordinator.js",
  "js/app-reload-coordinator.js",
  "js/app-events-binder.js",
  "js/view-renderer.js",
  "js/selection-manager.js",
  "js/toast-manager.js",
  "js/folder-manager.js",
  "js/tooltip-manager.js",
  "js/grid-renderer.js",
  "js/persistence-coordinator.js",
  "js/node-ops-manager.js",
  "js/i18n-manager.js",
  "js/sidebar-manager.js",
  "js/sidebar-resizer.js",
  "js/browser-bookmarks.js",
  "js/bookmark-transfer.js",
  "js/theme-manager.js",
  "js/open-mode-manager.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const existed = (await caches.keys()).includes(CACHE_VERSION);
      try {
        const cache = await caches.open(CACHE_VERSION);
        await cache.addAll(
          PRECACHE_URLS.map((url) => new Request(new URL(url, self.location.href), { cache: "reload" })),
        );
        console.info("[sw] 发布资源完整缓存，等待旧页面退出", RELEASE_VERSION);
      } catch (error) {
        if (!existed) await caches.delete(CACHE_VERSION);
        console.warn("[sw] 新版本缓存失败，继续使用旧版本", RELEASE_VERSION, error?.message);
        throw error;
      }
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      const releases = names.filter((name) => /^homepage-pwa-\d+\.\d+\.\d+$/.test(name) && name !== CACHE_VERSION);
      releases.sort((left, right) => {
        const a = left.slice("homepage-pwa-".length).split(".").map(Number);
        const b = right.slice("homepage-pwa-".length).split(".").map(Number);
        return b[0] - a[0] || b[1] - a[1] || b[2] - a[2];
      });
      const previous = releases[0];
      await Promise.all(
        names
          .filter((name) => name.startsWith("homepage-pwa-") && name !== CACHE_VERSION && name !== previous)
          .map((name) => caches.delete(name)),
      );
      // 不强行接管仍使用旧模块的页面，浏览器在安全的页面生命周期中激活。
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // 只接管同源静态资源，不碰同步服务器与壁纸 API
  if (url.pathname.startsWith("/v1/") || url.pathname === "/health") return;
  if (request.headers?.has?.("Authorization")) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      const relativePath = url.pathname.slice(new URL("./", self.location.href).pathname.length);
      if (PRECACHE_URLS.includes(relativePath)) {
        console.warn("[sw] 发布资源缓存缺失", RELEASE_VERSION, relativePath);
        return new Response("release resource unavailable", { status: 503 });
      }
      try {
        const fresh = await fetch(request);
        return fresh;
      } catch (_e) {
        // 导航请求无缓存也无网络：回退应用外壳
        if (request.mode === "navigate") {
          const shell = await cache.match("newtab.html", { ignoreSearch: true });
          if (shell) return shell;
        }
        return new Response("offline", { status: 503, statusText: "offline" });
      }
    })(),
  );
});
