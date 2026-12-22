import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

let stored = {};

global.chrome = {
  storage: {
    local: {
      get: (key, cb) => {
        cb({ [key]: stored[key] });
        return Promise.resolve();
      },
      set: (obj, cb) => {
        Object.assign(stored, obj);
        cb?.();
        return Promise.resolve();
      },
    },
  },
  runtime: { lastError: null },
};

// 模拟 canvas toDataURL
global.document = {
  createElement: (tag) => {
    if (tag === "canvas") {
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: "",
          fillRect: () => {},
          font: "",
          textAlign: "",
          textBaseline: "",
          fillText: () => {},
        }),
        toDataURL: () => "data:image/png;base64,test",
      };
    }
    return {};
  },
};

function setNavigator(value) {
  Object.defineProperty(globalThis, "navigator", {
    value,
    writable: true,
    configurable: true,
  });
}

beforeEach(() => {
  stored = {};
  global.window = { location: { protocol: "chrome-extension:" } };
  setNavigator({ userAgent: "Chrome/120" });
});

describe("icons", async () => {
  const {
    getSiteKey,
    getFaviconCandidates,
    avatarDataUrl,
    hashColor,
    resolveIcon,
    refreshAllIcons,
    clearIconCacheForUrl,
    compressImageFileToDataUrl,
    retryFailedIconsIfDue,
  } = await import("../src/js/icons.js");
  const { loadIconCache, saveIconCache } = await import("../src/js/storage.js");

  it("getSiteKey returns empty for non-http urls", () => {
    assert.equal(getSiteKey("file:///tmp"), "");
    assert.equal(getSiteKey(""), "");
    assert.equal(getSiteKey("not-a-url"), "");
  });

  it("getSiteKey returns site key for valid urls", () => {
    assert.equal(getSiteKey("https://example.com/path"), "site:example.com");
    assert.equal(getSiteKey("https://www.example.com/"), "site:www.example.com");
  });

  it("getSiteKey ignores localhost", () => {
    assert.equal(getSiteKey("http://localhost:8080"), "");
    assert.equal(getSiteKey("http://app.local/"), "");
  });

  it("getFaviconCandidates returns candidates for known site", () => {
    const candidates = getFaviconCandidates("https://example.com");
    assert.ok(candidates.length > 0);
    assert.ok(candidates.some((c) => c.includes("favicon.ico")));
  });

  it("getFaviconCandidates returns empty for invalid url", () => {
    assert.deepEqual(getFaviconCandidates("not-a-url"), []);
  });

  it("retries Gmail with a valid root icon after bypassing a failed subpath cache", async () => {
    const url = "https://mail.google.com/mail/u/0";
    const failed = { failed: true, attempts: 5, ts: Date.now() - 8 * 24 * 60 * 60 * 1000 };
    const cache = {
      [url]: { ...failed },
      "site:mail.google.com": { ...failed },
    };

    const icon = await resolveIcon(
      { id: "gmail", title: "gmail", url, iconType: "auto" },
      { iconFetch: true, iconThirdPartyFallback: false },
      cache,
    );

    assert.equal(icon, "https://mail.google.com/favicon.ico");
    assert.equal(cache[url].url, icon);
    assert.equal(cache["site:mail.google.com"].url, icon);
    assert.equal(stored.homepage_icon_cache[url].url, icon);
  });

  it("automatically retries a Gmail card when both icon cache keys are empty", async () => {
    const url = "https://mail.google.com/mail/u/0/";
    const node = { id: "gmail", title: "gmail", url, color: "#4dd6a8", iconType: "auto" };
    const cache = {};
    const icon = await resolveIcon(node, { iconFetch: true, iconThirdPartyFallback: true }, cache);

    assert.equal(icon, getFaviconCandidates(url, { allowThirdPartyFallback: true })[0]);
    assert.equal(cache[url].url, icon);
    assert.equal(cache["site:mail.google.com"].url, icon);
  });

  it("compresses a large Gmail ICO during batch refresh so the cache keeps it", async () => {
    const originalFetch = globalThis.fetch;
    const originalImage = globalThis.Image;
    const originalFileReader = globalThis.FileReader;
    const originalDocument = globalThis.document;
    const compact = "data:image/webp;base64,COMPACT_GMAIL_ICON";
    const calls = { image: 0, reader: 0, draw: 0 };
    const bytes = new Uint8Array(27473);
    bytes[2] = 1;
    const blob = new Blob([bytes], { type: "image/x-icon" });
    globalThis.fetch = async () => new Response(blob, { status: 200, headers: { "content-type": "image/x-icon" } });
    globalThis.Image = class {
      naturalWidth = 128;
      naturalHeight = 128;
      width = 128;
      height = 128;
      set src(_value) {
        calls.image += 1;
        queueMicrotask(() => this.onload?.());
      }
    };
    globalThis.FileReader = class {
      readAsDataURL(file) {
        calls.reader += 1;
        if (file.type === "image/x-icon") {
          this.result = "data:image/x-icon;base64,OVERSIZE";
          this.onload?.();
          return;
        }
        void file.arrayBuffer().then((buffer) => {
          this.result = `data:${file.type};base64,${Buffer.from(buffer).toString("base64")}`;
          this.onload?.();
        });
      }
    };
    globalThis.document = {
      createElement: () => ({
        getContext: () => ({
          drawImage: () => {
            calls.draw += 1;
          },
        }),
        toDataURL: () => compact,
      }),
    };

    try {
      const pageUrl = "https://mail.google.com/mail/u/0/";
      const node = { id: "gmail", title: "gmail", url: pageUrl, color: "#4dd6a8", iconType: "auto" };
      await refreshAllIcons([node], { iconThirdPartyFallback: true });
      assert.equal(stored.homepage_icon_cache[pageUrl].dataUrl, compact, "压缩后的 Gmail 图标不能在缓存淘汰时消失");
      assert.equal(stored.homepage_icon_cache["site:mail.google.com"].dataUrl, compact, "站点缓存也必须保留压缩图标");
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.Image = originalImage;
      globalThis.FileReader = originalFileReader;
      globalThis.document = originalDocument;
    }
  });

  it("keeps Gmail failure cache when automatic icon fetching is disabled", async () => {
    const url = "https://mail.google.com/mail/u/0";
    const failed = { failed: true, attempts: 1, ts: Date.now() };
    const cache = {
      [url]: { ...failed },
      "site:mail.google.com": { ...failed },
    };

    const icon = await resolveIcon({ id: "gmail", title: "gmail", url, iconType: "auto" }, { iconFetch: false }, cache);

    assert.ok(icon.startsWith("data:image/png"));
    assert.deepEqual(cache[url], failed);
    assert.deepEqual(cache["site:mail.google.com"], failed);
  });

  it("recovers the exact cached Gmail letter placeholder through the normal favicon path in Chrome and Firefox", async () => {
    const url = "https://mail.google.com/mail/u/0";
    for (const browser of ["Chrome/120", "Firefox/120"]) {
      setNavigator({ userAgent: browser });
      global.window.location.protocol = browser.startsWith("Firefox") ? "moz-extension:" : "chrome-extension:";
      const expected = getFaviconCandidates(url, { allowThirdPartyFallback: false })[0];
      for (const pending of [true, false, undefined]) {
        const node = { id: "gmail", title: "gmail", url, iconType: "letter", iconPending: pending };
        const placeholder = avatarDataUrl(node.title, hashColor(node.title));
        const cache = {
          [url]: { dataUrl: placeholder, ts: Date.now() },
          "site:mail.google.com": { dataUrl: placeholder, ts: Date.now() },
        };
        const icon = await resolveIcon(node, { iconFetch: true, iconThirdPartyFallback: false }, cache);
        assert.equal(icon, expected, `${browser}: pending=${pending}`);
        assert.equal(cache[url].url, expected);
        assert.equal(cache["site:mail.google.com"].url, expected);
      }
    }
  });

  it("removes only the exact local placeholder cache and preserves other real icon entries", async () => {
    const url = "https://mail.google.com/mail/u/0";
    const node = { id: "gmail", title: "gmail", url, iconType: "letter", color: "#4dd6a8" };
    const placeholder = avatarDataUrl(node.title, node.color);
    const realIcon = "data:image/png;base64,REAL_GMAIL_ICON";
    const cases = [
      [{ [url]: { dataUrl: placeholder, ts: 1 }, "site:mail.google.com": { dataUrl: realIcon, ts: 1 } }, realIcon],
      [{ [url]: { dataUrl: realIcon, ts: 1 }, "site:mail.google.com": { dataUrl: placeholder, ts: 1 } }, realIcon],
    ];
    for (const [cache, expected] of cases) {
      assert.equal(await resolveIcon(node, { iconFetch: true, iconThirdPartyFallback: false }, cache), expected);
      assert.equal(
        Object.values(cache).some((entry) => entry.dataUrl === placeholder),
        false,
      );
    }
  });

  it("keeps real cached Gmail images for legacy letter nodes", async () => {
    const url = "https://mail.google.com/mail/u/0";
    const realIcon = "data:image/png;base64,REAL_GMAIL_ICON";
    const cache = { "site:mail.google.com": { dataUrl: realIcon, ts: 1 } };
    assert.equal(
      await resolveIcon({ id: "gmail", title: "gmail", url, iconType: "letter" }, { iconFetch: true }, cache),
      realIcon,
    );
    assert.deepEqual(cache, { "site:mail.google.com": { dataUrl: realIcon, ts: 1 } });
  });

  it("retries an automatic legacy letter after removing an adjacent failure and placeholder cache", async () => {
    const url = "https://mail.google.com/mail/u/0";
    const node = { id: "gmail", title: "gmail", url, iconType: "letter" };
    const placeholder = avatarDataUrl(node.title, hashColor(node.title));
    const failure = { failed: true, attempts: 2, ts: Date.now() };
    const cache = { [url]: { ...failure }, "site:mail.google.com": { dataUrl: placeholder, ts: Date.now() } };

    const icon = await resolveIcon(node, { iconFetch: true }, cache);

    const candidate = getFaviconCandidates(url)[0];
    assert.equal(icon, candidate, "旧自动卡片应绕过失败项开始加载 favicon");
    assert.equal(cache[url].url, candidate);
    assert.equal(cache["site:mail.google.com"].url, candidate);
    assert.equal(stored.homepage_icon_cache[url].url, candidate, "候选更新必须落盘");
    assert.equal(stored.homepage_icon_cache["site:mail.google.com"].url, candidate);
  });

  it("keeps legacy letter state when automatic fetching is disabled", async () => {
    const url = "https://mail.google.com/mail/u/0";
    const node = { id: "gmail", title: "gmail", url, iconType: "letter" };
    const placeholder = avatarDataUrl(node.title, hashColor(node.title));
    const cache = { "site:mail.google.com": { dataUrl: placeholder, ts: 1 } };
    const before = structuredClone(cache);
    assert.equal(await resolveIcon(node, { iconFetch: false }, cache), placeholder);
    assert.deepEqual(cache, before);

    const emptyCache = {};
    assert.equal(await resolveIcon(node, { iconFetch: false }, emptyCache), placeholder);
    assert.equal(emptyCache["site:mail.google.com"].dataUrl, placeholder, "关闭自动获取时保留旧版占位缓存行为");
  });

  it("keeps a regular letter node as fallback when its placeholder cache is absent", async () => {
    const url = "https://example.com/";
    const node = { id: "manual", title: "Manual", url, iconType: "letter" };
    const cache = {};
    const placeholder = avatarDataUrl(node.title, hashColor(node.title));
    assert.equal(await resolveIcon(node, { iconFetch: true }, cache), placeholder);
    assert.equal(cache["site:example.com"].dataUrl, placeholder);
  });

  it("keeps ordinary letter nodes and their failure backoff when no placeholder cache matches", async () => {
    const url = "https://example.com/";
    const failed = { failed: true, attempts: 1, ts: Date.now() };
    const cache = { [url]: { ...failed }, "site:example.com": { ...failed } };
    const before = structuredClone(cache);
    const icon = await resolveIcon({ id: "old", title: "Old", url, iconType: "letter" }, { iconFetch: true }, cache);
    assert.ok(icon.startsWith("data:image/png"));
    assert.deepEqual(cache, before);
  });

  it("keeps an ordinary site's failure backoff while removing its exact legacy placeholder", async () => {
    const url = "https://example.com/";
    const node = { id: "old", title: "Old", url, iconType: "letter" };
    const placeholder = avatarDataUrl(node.title, hashColor(node.title));
    const failure = { failed: true, attempts: 1, ts: Date.now() };
    const cache = { [url]: { ...failure }, "site:example.com": { dataUrl: placeholder, ts: Date.now() } };

    const icon = await resolveIcon(node, { iconFetch: true }, cache);

    assert.ok(icon.startsWith("data:image/png"));
    assert.deepEqual(cache[url], failure, "非 Gmail 根网址仍尊重原有失败退避");
    assert.equal(cache["site:example.com"], undefined, "只清理与当前节点完全匹配的本地占位图");
  });

  it("keeps a manually selected color avatar even when automatic fetching is enabled", async () => {
    const node = {
      id: "gmail",
      title: "gmail",
      url: "https://mail.google.com/mail/u/0",
      iconType: "color",
      color: "#123456",
    };
    const cache = { "site:mail.google.com": { url: "https://mail.google.com/favicon.ico", ts: 1 } };
    const before = structuredClone(cache);
    assert.equal(await resolveIcon(node, { iconFetch: true }, cache), avatarDataUrl(node.title, node.color));
    assert.deepEqual(cache, before);
  });

  it("getFaviconCandidates prefers own favicon for Safari/Firefox extension", () => {
    setNavigator({ userAgent: "Firefox/120" });
    global.window = { location: { protocol: "moz-extension:" } };
    const candidates = getFaviconCandidates("https://example.com");
    assert.equal(candidates[0], "https://example.com/favicon.ico");
  });

  it("resolveIcon returns avatar for non-http node", async () => {
    const icon = await resolveIcon({ id: "1", title: "Test", url: "javascript:alert(1)" });
    assert.ok(icon.startsWith("data:image/png"));
  });

  it("resolveIcon returns color icon for color type", async () => {
    const icon = await resolveIcon({
      id: "1",
      title: "Test",
      url: "https://example.com",
      iconType: "color",
      color: "#ff0000",
    });
    assert.ok(icon.startsWith("data:image/png"));
  });

  it("resolveIcon returns uploaded data", async () => {
    const dataUrl = "data:image/png;base64,uploaded";
    const icon = await resolveIcon({
      id: "1",
      title: "Test",
      url: "https://example.com",
      iconType: "upload",
      iconData: dataUrl,
    });
    assert.equal(icon, dataUrl);
  });

  it("clearIconCacheForUrl removes url and site key entries", async () => {
    stored.homepage_icon_cache = {
      "https://example.com": { dataUrl: "x" },
      "site:example.com": { dataUrl: "y" },
    };
    await clearIconCacheForUrl("https://example.com", "https://new.com");
    assert.equal(stored.homepage_icon_cache["https://example.com"], undefined);
    assert.equal(stored.homepage_icon_cache["site:example.com"], undefined);
  });

  it("getFaviconCandidates includes subpath logo/favicon for SPA hosts", () => {
    const list = getFaviconCandidates("https://new.sharedchat.cc/list/#/vibe-code/dashboard");
    assert.ok(list.some((u) => u.includes("/list/logo.svg")));
    assert.ok(list.some((u) => u.includes("/list/favicon.ico")));
  });

  it("compressImageFileToDataUrl returns empty string for null input", async () => {
    const res = await compressImageFileToDataUrl(null);
    assert.equal(res, "");
  });

  it("blocks third-party favicon services when iconThirdPartyFallback is disabled", async () => {
    const { isThirdPartyFaviconUrl } = await import("../src/js/icons.js");
    const privacyCandidates = getFaviconCandidates("https://example.com/docs", { allowThirdPartyFallback: false });
    assert.ok(privacyCandidates.length > 0);
    assert.equal(
      privacyCandidates.some((url) => isThirdPartyFaviconUrl(url)),
      false,
      "关闭第三方服务后候选不得包含 Google / DuckDuckGo",
    );

    stored.homepage_icon_cache = {
      "site:example.com": { url: "https://www.google.com/s2/favicons?sz=128&domain_url=https://example.com", ts: 1 },
    };
    const fallbackIcon = await resolveIcon(
      { id: "n1", title: "Example", url: "https://example.com", iconType: "auto" },
      { iconThirdPartyFallback: false },
    );
    assert.ok(fallbackIcon.startsWith("data:image/png"), "隐私模式下应退回本地字母头像而非返回第三方 URL");

    const remoteBlocked = await resolveIcon(
      {
        id: "n2",
        title: "Example",
        url: "https://example.com",
        iconType: "remote",
        iconData: "https://icons.duckduckgo.com/ip3/example.com.ico",
      },
      { iconThirdPartyFallback: false },
    );
    assert.ok(remoteBlocked.startsWith("data:image/png"));
  });

  it("retries expired failed icon cache entries and returns recovered count", async () => {
    const originalFetch = globalThis.fetch;
    const originalImage = globalThis.Image;
    let fetchCount = 0;
    globalThis.Image = undefined;
    globalThis.fetch = async () => {
      fetchCount += 1;
      return {
        ok: true,
        headers: { get: () => "image/png" },
        blob: async () =>
          new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }),
      };
    };
    try {
      await saveIconCache({
        "site:example.com": { failed: true, attempts: 5, ts: Date.now() - 8 * 24 * 60 * 60 * 1000 },
      });
      const recovered = await retryFailedIconsIfDue({
        iconThirdPartyFallback: true,
        iconRetryHour: new Date().getHours(),
      });
      const cache = await loadIconCache();
      assert.ok(fetchCount > 0, "过期失败缓存应该发出新图标请求");
      assert.equal(recovered, 1);
      assert.ok(cache["site:example.com"].dataUrl.startsWith("data:image/png;base64,"));
    } finally {
      if (originalFetch === undefined) delete globalThis.fetch;
      else globalThis.fetch = originalFetch;
      if (originalImage === undefined) delete globalThis.Image;
      else globalThis.Image = originalImage;
    }
  });

  it("keeps failed icons inside their backoff window without retrying", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount += 1;
      throw new Error("不应在退避期内请求");
    };
    try {
      await saveIconCache({
        "site:example.com": { failed: true, attempts: 1, ts: Date.now() - 60 * 1000 },
      });
      const recovered = await retryFailedIconsIfDue({
        iconThirdPartyFallback: true,
        iconRetryHour: new Date().getHours(),
      });
      assert.equal(recovered, 0);
      assert.equal(fetchCount, 0);
    } finally {
      if (originalFetch === undefined) delete globalThis.fetch;
      else globalThis.fetch = originalFetch;
    }
  });
});
