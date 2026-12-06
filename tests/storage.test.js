import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

// 模拟 chrome.storage
let stored = {};
let lastError = null;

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
      remove: (key, cb) => {
        delete stored[key];
        cb?.();
        return Promise.resolve();
      },
    },
    sync: {
      get: (key, cb) => {
        cb({ [key]: stored[key] });
        return Promise.resolve();
      },
      set: (obj, cb) => {
        Object.assign(stored, obj);
        cb?.();
        return Promise.resolve();
      },
      remove: (key, cb) => {
        delete stored[key];
        cb?.();
        return Promise.resolve();
      },
    },
  },
  runtime: {
    get lastError() {
      return lastError;
    },
  },
};

// 每次测试前清空存储
beforeEach(() => {
  stored = {};
  lastError = null;
  delete global.chrome.runtime.getURL;
  delete global.chrome.runtime.sendNativeMessage;
});

describe("storage", async () => {
  // 动态导入以使用更新后的全局 mock
  const {
    normalizeLanguage,
    detectPreferredLanguage,
    deepClone,
    defaultData,
    createBackupSnapshot,
    saveData,
    isStorageReadFailure,
    loadData,
    clearData,
    getStorageKey,
    migrateData,
    evictIconCacheLRU,
    loadDataFromArea,
    saveIconCache,
  } = await import("../src/js/storage.js");

  it("normalizeLanguage handles zh-CN variants", () => {
    assert.equal(normalizeLanguage("zh-CN"), "zh-CN");
    assert.equal(normalizeLanguage("zh_hans"), "zh-CN");
    assert.equal(normalizeLanguage("zh"), "zh-CN");
  });

  it("normalizeLanguage handles zh-TW variants", () => {
    assert.equal(normalizeLanguage("zh-TW"), "zh-TW");
    assert.equal(normalizeLanguage("zh-HK"), "zh-TW");
    assert.equal(normalizeLanguage("zh_hant"), "zh-TW");
  });

  it("normalizeLanguage handles other languages", () => {
    assert.equal(normalizeLanguage("en-US"), "en");
    assert.equal(normalizeLanguage("ja-JP"), "ja");
    assert.equal(normalizeLanguage("ko-KR"), "ko");
    assert.equal(normalizeLanguage("de-DE"), "de");
    assert.equal(normalizeLanguage("fr-FR"), "fr");
    assert.equal(normalizeLanguage("es-ES"), "es");
  });

  it("detectPreferredLanguage returns supported language", () => {
    const lang = detectPreferredLanguage();
    assert.ok(["zh-CN", "zh-TW", "en", "ja", "ko", "de", "fr", "es"].includes(lang));
  });

  it("deepClone clones nested objects", () => {
    const obj = { a: { b: 1 }, arr: [1, 2] };
    const cloned = deepClone(obj);
    assert.deepEqual(cloned, obj);
    cloned.a.b = 2;
    assert.equal(obj.a.b, 1);
  });

  it("defaultData has required structure", () => {
    const data = defaultData();
    assert.equal(data.schemaVersion, 2);
    assert.ok(data.groups.length > 0);
    assert.ok(data.settings.language);
    assert.equal(data.settings.syncTransport, "http");
    assert.equal(data.settings.toastDuration, 5);
    assert.equal(typeof data.nodes, "object");
    assert.ok(Array.isArray(data.backups));
  });

  it("createBackupSnapshot removes backups recursively and strips sync secrets", () => {
    const data = defaultData();
    data.backups = [{ id: "old" }];
    data.settings.language = "en";
    data.settings.fontSize = 18;
    data.settings.syncServerToken = "secret-token";
    data.settings.syncE2eePassphrase = "secret-passphrase";
    data.settings.syncDeviceSecret = "secret-device-key";
    data.settings.syncDeviceSecretUrl = "https://sync.example.com";
    const snapshot = createBackupSnapshot(data);
    assert.equal(snapshot.data.backups.length, 0);
    assert.equal(snapshot.data.settings.syncServerToken, "");
    assert.equal(snapshot.data.settings.syncE2eePassphrase, "");
    assert.equal(snapshot.data.settings.syncDeviceSecret, "");
    assert.equal(snapshot.data.settings.syncDeviceSecretUrl, "");
    assert.equal(snapshot.data.settings.language, "en");
    assert.equal(snapshot.data.settings.fontSize, 18);
    assert.equal(data.settings.syncServerToken, "secret-token");
    assert.equal(data.settings.syncE2eePassphrase, "secret-passphrase");
    assert.equal(data.settings.syncDeviceSecret, "secret-device-key");
    assert.ok(snapshot.id.startsWith("bak_"));
    assert.ok(snapshot.ts > 0);
  });

  it("saveData and loadData roundtrip", async () => {
    const data = defaultData();
    data.settings.language = "en";
    await saveData(data);
    const loaded = await loadData();
    assert.equal(loaded.settings.language, "en");
    assert.ok(loaded.lastUpdated > 0);
  });

  it("loadData marks unreadable storage and saveData refuses to overwrite it", async () => {
    const realData = defaultData();
    realData.nodes.n1 = { id: "n1", type: "item", title: "保留", url: "https://example.com" };
    stored[getStorageKey()] = realData;
    const originalGet = global.chrome.storage.local.get;
    let setCount = 0;
    const originalSet = global.chrome.storage.local.set;
    global.chrome.storage.local.get = (_key, callback) => {
      lastError = new Error("read denied");
      callback({});
    };
    global.chrome.storage.local.set = (obj, callback) => {
      setCount++;
      Object.assign(stored, obj);
      callback?.();
      return Promise.resolve();
    };
    try {
      const loaded = await loadData();
      assert.equal(isStorageReadFailure(loaded), true);
      assert.equal(await saveData(loaded), "storage_read_failed");
      assert.equal(setCount, 0);
      assert.deepEqual(Object.keys(stored[getStorageKey()].nodes), ["n1"]);
    } finally {
      global.chrome.storage.local.get = originalGet;
      global.chrome.storage.local.set = originalSet;
    }
  });

  it("Safari restores non-empty App Group data when extension local storage is empty", async () => {
    const stable = defaultData();
    stable.nodes.n1 = { id: "n1", type: "item", title: "保留", url: "https://example.com" };
    stable.groups[0].nodes.push("n1");
    global.chrome.runtime.getURL = () => "safari-web-extension://test/";
    global.chrome.runtime.sendNativeMessage = (_app, message, callback) => {
      callback(message.type === "homepage.storage.read" ? { ok: true, data: stable } : { ok: true });
    };

    const loaded = await loadData();
    assert.deepEqual(Object.keys(loaded.nodes), ["n1"]);
    assert.deepEqual(Object.keys(stored[getStorageKey()].nodes), ["n1"]);
  });

  it("Safari restores App Group backups when a generated empty local payload has zero nodes", async () => {
    const local = defaultData();
    const stable = defaultData();
    stable.settings.theme = "dark";
    stable.backups = [{ id: "saved", ts: 1, data: { nodes: {}, groups: [], backups: [] } }];
    stored[getStorageKey()] = local;
    global.chrome.runtime.getURL = () => "safari-web-extension://test/";
    global.chrome.runtime.sendNativeMessage = (_app, message, callback) => {
      callback(message.type === "homepage.storage.read" ? { ok: true, data: stable } : { ok: true });
    };

    const loaded = await loadData();
    assert.equal(loaded.settings.theme, "dark");
    assert.equal(loaded.backups.length, 1);
    assert.equal(stored[getStorageKey()].backups.length, 1);
  });

  it("Safari keeps non-empty local data instead of overwriting it from App Group", async () => {
    const local = defaultData();
    local.nodes.local = { id: "local", type: "item", title: "本地", url: "https://local.example" };
    local.groups[0].nodes.push("local");
    const stable = defaultData();
    stable.nodes.stable = { id: "stable", type: "item", title: "副本", url: "https://stable.example" };
    stable.groups[0].nodes.push("stable");
    stored[getStorageKey()] = local;
    global.chrome.runtime.getURL = () => "safari-web-extension://test/";
    global.chrome.runtime.sendNativeMessage = (_app, message, callback) => {
      callback(message.type === "homepage.storage.read" ? { ok: true, data: stable } : { ok: true });
    };

    const loaded = await loadData();
    assert.deepEqual(Object.keys(loaded.nodes), ["local"]);
  });

  it("Safari seeds missing App Group storage from existing extension data", async () => {
    const local = defaultData();
    local.nodes.local = { id: "local", type: "item", title: "本地", url: "https://local.example" };
    local.groups[0].nodes.push("local");
    stored[getStorageKey()] = local;
    const writes = [];
    global.chrome.runtime.getURL = () => "safari-web-extension://test/";
    global.chrome.runtime.sendNativeMessage = (_app, message, callback) => {
      if (message.type === "homepage.storage.write") writes.push(message.data);
      callback(message.type === "homepage.storage.read" ? { ok: true, data: null } : { ok: true });
    };

    const loaded = await loadData();
    assert.deepEqual(Object.keys(loaded.nodes), ["local"]);
    assert.equal(writes.length, 1);
    assert.deepEqual(Object.keys(writes[0].nodes), ["local"]);
  });

  it("Safari mirrors successful local saves into App Group storage", async () => {
    const writes = [];
    global.chrome.runtime.getURL = () => "safari-web-extension://test/";
    global.chrome.runtime.sendNativeMessage = (_app, message, callback) => {
      if (message.type === "homepage.storage.write") writes.push(message.data);
      callback({ ok: true });
    };
    const data = defaultData();
    data.nodes.n1 = { id: "n1", type: "item", title: "镜像", url: "https://example.com" };

    assert.equal(await saveData(data), null);
    assert.equal(writes.length, 1);
    assert.deepEqual(Object.keys(writes[0].nodes), ["n1"]);
  });

  it("clearData removes root key", async () => {
    const data = defaultData();
    await saveData(data);
    await clearData();
    const loaded = await loadData();
    // clear 后再次 load 会创建默认值，不应包含之前的设置
    assert.equal(loaded.settings.language, data.settings.language);
  });

  it("getStorageKey returns root key", () => {
    assert.equal(getStorageKey(), "homepage_data");
  });

  it("migrateData returns input when schemaVersion missing", () => {
    const data = { settings: {}, groups: [] };
    const result = migrateData(data);
    assert.equal(result, data);
  });

  it("migrateData keeps data unchanged at current version", () => {
    const data = defaultData();
    const result = migrateData(data);
    assert.equal(result.schemaVersion, 2);
    assert.deepEqual(result.groups, data.groups);
    assert.deepEqual(result.settings, data.settings);
  });

  it("migrateData bumps version when missing migrator", () => {
    // 模拟一个没有对应迁移函数的未知版本（负数不会被当成“缺失”），应直接抬升到当前版本
    const data = { schemaVersion: -1, settings: { language: "en" }, groups: [], nodes: {}, backups: [] };
    const result = migrateData(data);
    assert.equal(result.schemaVersion, 2);
    assert.equal(result.settings.language, "en");
  });

  it("migrateData v1 -> v2 turns the default bing wallpaper into a solid color", () => {
    const data = {
      schemaVersion: 1,
      settings: { backgroundType: "bing", language: "zh-CN" },
      groups: [],
      nodes: {},
      backups: [],
    };
    const result = migrateData(data);
    assert.equal(result.schemaVersion, 2);
    assert.equal(result.settings.backgroundType, "color");
    // 其它设置保持不变
    assert.equal(result.settings.language, "zh-CN");
    // 输入对象不被修改
    assert.equal(data.settings.backgroundType, "bing");
  });

  it("migrateData keeps an explicitly chosen custom background", () => {
    const data = {
      schemaVersion: 1,
      settings: { backgroundType: "gradient" },
      groups: [],
      nodes: {},
      backups: [],
    };
    assert.equal(migrateData(data).settings.backgroundType, "gradient");
  });

  it("migrateData does not mutate input", () => {
    const data = defaultData();
    const snapshot = deepClone(data);
    migrateData(data);
    assert.deepEqual(data, snapshot);
  });

  it("migrateData returns input for non-object", () => {
    assert.equal(migrateData(null), null);
    assert.equal(migrateData(undefined), undefined);
    assert.equal(migrateData("str"), "str");
  });

  it("evictIconCacheLRU keeps entries within limit", () => {
    const cache = {
      a: { dataUrl: "data:a", ts: 1000 },
      b: { dataUrl: "data:b", ts: 2000 },
    };
    const result = evictIconCacheLRU(cache, 5);
    assert.equal(Object.keys(result).length, 2);
    assert.equal(result.a.dataUrl, "data:a");
    assert.equal(result.b.dataUrl, "data:b");
  });

  it("evictIconCacheLRU evicts oldest entries", () => {
    const cache = {
      old: { dataUrl: "data:old", ts: 1000 },
      mid: { dataUrl: "data:mid", ts: 2000 },
      new: { dataUrl: "data:new", ts: 3000 },
    };
    const result = evictIconCacheLRU(cache, 2);
    assert.equal(Object.keys(result).length, 2);
    assert.equal(result.mid.dataUrl, "data:mid");
    assert.equal(result.new.dataUrl, "data:new");
    assert.equal(result.old, undefined);
  });

  it("evictIconCacheLRU normalizes string entries", () => {
    const cache = {
      a: "data:image/png;base64,legacy",
    };
    const result = evictIconCacheLRU(cache, 5);
    assert.equal(result.a.dataUrl, "data:image/png;base64,legacy");
    assert.ok(result.a.ts > 0);
  });

  it("loadDataFromArea returns null when key is missing", async () => {
    const missing = await loadDataFromArea(false);
    assert.equal(missing, null);
  });

  it("loadDataFromArea returns repaired payload when present", async () => {
    const key = getStorageKey();
    stored[key] = {
      schemaVersion: 1,
      groups: [{ id: "g1", name: "A", order: 0, nodes: ["ghost"] }],
      nodes: {},
      backups: [],
      lastUpdated: 123,
      settings: { syncEnabled: true },
    };
    const loaded = await loadDataFromArea(false);
    assert.ok(loaded);
    assert.equal(loaded.lastUpdated, 123);
    assert.deepEqual(
      loaded.groups.map((group) => group.id),
      ["grp_all"],
    );
    assert.deepEqual(loaded.nodes.fld_group_g1.children, []);
  });

  it("loadData persists the one-root migration and its backup", async () => {
    const key = getStorageKey();
    stored[key] = {
      schemaVersion: 1,
      groups: [{ id: "g1", name: "工作", order: 0, nodes: ["n1"] }],
      nodes: { n1: { id: "n1", type: "item", title: "首页", url: "https://example.com" } },
      backups: [],
      lastUpdated: 123,
      settings: {},
    };
    const loaded = await loadData();
    assert.deepEqual(
      loaded.groups.map((group) => group.id),
      ["grp_all"],
    );
    assert.deepEqual(loaded.nodes.fld_group_g1.children, ["n1"]);
    assert.equal(loaded.backups.length, 1);
    assert.deepEqual(
      stored[key].groups.map((group) => group.id),
      ["grp_all"],
    );
  });

  it("evictIconCacheLRU preserves attempts on failed entries", () => {
    const cache = {
      fail: { failed: true, attempts: 4, ts: 1000 },
    };
    const result = evictIconCacheLRU(cache, 5);
    assert.equal(result.fail.failed, true);
    assert.equal(result.fail.attempts, 4);
  });

  it("saveIconCache roundtrip keeps attempts", async () => {
    await saveIconCache({
      "https://example.com/": { failed: true, attempts: 3, ts: Date.now() },
    });
    // reset memory by reloading after clearing the in-memory cache via another save path:
    // loadIconCache returns memory if set; force by reading through evict then re-import is heavy.
    // Instead verify via stored object after save.
    const key = "homepage_icon_cache";
    assert.ok(stored[key]);
    assert.equal(stored[key]["https://example.com/"].attempts, 3);
    assert.equal(stored[key]["https://example.com/"].failed, true);
  });

  it("loadIconCache does not poison memory cache when storage read fails", async () => {
    const freshStorage = await import(`../src/js/storage.js?icon_read_fail=${Date.now()}`);
    const origGet = global.chrome.storage.local.get;
    stored.homepage_icon_cache = {
      "https://ok.example/": { dataUrl: "data:image/png;base64,okicon", ts: 12345 },
    };
    try {
      global.chrome.storage.local.get = (_key, cb) => {
        lastError = { message: "transient_read_error" };
        cb?.({});
        lastError = null;
        return Promise.resolve();
      };
      const failed = await freshStorage.loadIconCache();
      assert.deepEqual(failed, {});

      global.chrome.storage.local.get = origGet;
      const recovered = await freshStorage.loadIconCache();
      assert.equal(recovered["https://ok.example/"].dataUrl, "data:image/png;base64,okicon");
    } finally {
      global.chrome.storage.local.get = origGet;
    }
  });

  it("saveData rolls back all in-memory trims when every quota retry fails", async () => {
    const data = defaultData();
    data.lastUpdated = 9000;
    data.backups = [{ id: "b1", ts: 1, data: {} }];
    data.nodes = {
      n1: {
        id: "n1",
        type: "item",
        title: "A",
        url: "https://a.test/",
        iconType: "upload",
        iconData: "data:image/png;base64,abc",
      },
    };
    data.settings.backgroundType = "custom";
    data.settings.backgroundCustom = "data:image/jpeg;base64,bg";

    const origSet = global.chrome.storage.local.set;
    global.chrome.storage.local.set = (_obj, cb) => {
      lastError = { message: "QUOTA_BYTES quota exceeded" };
      cb?.();
      lastError = null;
      return Promise.resolve();
    };
    try {
      const err = await saveData(data, false);
      assert.match(String(err), /quota/i);
      assert.equal(data.lastUpdated, 9000);
      assert.equal(data.backups.length, 1);
      assert.equal(data.nodes.n1.iconType, "upload");
      assert.equal(data.nodes.n1.iconData, "data:image/png;base64,abc");
      assert.equal(data.settings.backgroundType, "custom");
      assert.equal(data.settings.backgroundCustom, "data:image/jpeg;base64,bg");
    } finally {
      global.chrome.storage.local.set = origSet;
    }
  });

  it("saveData commits trimmed tier and writes Safari stable storage on quota recovery", async () => {
    const origSet = global.chrome.storage.local.set;
    const nativeWrites = [];
    global.chrome.runtime.getURL = (p) => `safari-web-extension://ext/${p || ""}`;
    global.chrome.runtime.sendNativeMessage = (_app, msg, cb) => {
      nativeWrites.push(msg);
      cb?.({ ok: true });
    };

    try {
      for (const { passOnAttempt, expectedSentinel, verify } of [
        {
          passOnAttempt: 2,
          expectedSentinel: "local_trimmed_backups",
          verify: (d) => {
            assert.deepEqual(d.backups, []);
            assert.equal(d.nodes.n1.iconType, "upload");
            assert.equal(d.settings.backgroundType, "custom");
          },
        },
        {
          passOnAttempt: 3,
          expectedSentinel: "local_trimmed_icons",
          verify: (d) => {
            assert.deepEqual(d.backups, []);
            assert.equal(d.nodes.n1.iconType, "auto");
            assert.equal(d.nodes.n1.iconData, "");
            assert.equal(d.settings.backgroundType, "custom");
          },
        },
        {
          passOnAttempt: 4,
          expectedSentinel: "local_trimmed_background",
          verify: (d) => {
            assert.deepEqual(d.backups, []);
            assert.equal(d.nodes.n1.iconType, "auto");
            assert.equal(d.settings.backgroundType, "color");
            assert.equal(d.settings.backgroundCustom, "");
          },
        },
      ]) {
        const data = defaultData();
        data.backups = [{ id: "b1", ts: 1, data: {} }];
        data.nodes = {
          n1: {
            id: "n1",
            type: "item",
            title: "A",
            url: "https://a.test/",
            iconType: "upload",
            iconData: "data:image/png;base64,abc",
          },
        };
        data.settings.backgroundType = "custom";
        data.settings.backgroundCustom = "data:image/jpeg;base64,bg";

        let attempt = 0;
        nativeWrites.length = 0;
        global.chrome.storage.local.set = (obj, cb) => {
          attempt += 1;
          if (attempt < passOnAttempt) {
            lastError = { message: "QUOTA_BYTES quota exceeded" };
            cb?.();
            lastError = null;
          } else {
            Object.assign(stored, obj);
            cb?.();
          }
          return Promise.resolve();
        };

        const res = await saveData(data, false);
        assert.equal(res, expectedSentinel);
        verify(data);
        assert.equal(nativeWrites.length, 1);
      }
    } finally {
      global.chrome.storage.local.set = origSet;
    }
  });

  it("saveData keeps lastUpdated strictly monotonic and rolls back on write failure", async () => {
    const data = defaultData();
    const future = Date.now() + 3600_000;
    data.lastUpdated = future;
    assert.equal(await saveData(data, false), null);
    assert.equal(data.lastUpdated, future + 1);

    const origSet = global.chrome.storage.local.set;
    global.chrome.storage.local.set = (_obj, cb) => {
      lastError = { message: "disk_error" };
      cb?.();
      lastError = null;
      return Promise.resolve();
    };
    try {
      assert.equal(await saveData(data, false), "disk_error");
      assert.equal(data.lastUpdated, future + 1);
    } finally {
      global.chrome.storage.local.set = origSet;
    }
  });

  it("saveData useSync fallback syncs Safari stable storage on success and rolls back syncEnabled on local failure", async () => {
    const origLocalSet = global.chrome.storage.local.set;
    const origSyncSet = global.chrome.storage.sync.set;
    const nativeWrites = [];
    global.chrome.runtime.getURL = (p) => `safari-web-extension://ext/${p || ""}`;
    global.chrome.runtime.sendNativeMessage = (_app, msg, cb) => {
      nativeWrites.push(msg);
      cb?.({ ok: true });
    };

    try {
      const okData = defaultData();
      okData.settings.syncEnabled = true;
      okData.lastUpdated = 1000;
      global.chrome.storage.sync.set = (_obj, cb) => {
        lastError = { message: "sync_unavailable" };
        cb?.();
        lastError = null;
        return Promise.resolve();
      };
      assert.equal(await saveData(okData, true), "sync_write_failed");
      assert.equal(okData.settings.syncEnabled, false);
      assert.equal(nativeWrites.length, 1);

      const failData = defaultData();
      failData.settings.syncEnabled = true;
      for (let i = 0; i < 60; i += 1) {
        failData.nodes[`n_${i}`] = {
          id: `n_${i}`,
          type: "item",
          title: `Bookmark-${i}-${"x".repeat(80)}`,
          url: `https://example-${i}.test/${"path/".repeat(10)}`,
          iconType: "auto",
        };
      }
      failData.lastUpdated = 2000;
      nativeWrites.length = 0;
      global.chrome.storage.local.set = (_obj, cb) => {
        lastError = { message: "local_disk_full" };
        cb?.();
        lastError = null;
        return Promise.resolve();
      };
      assert.equal(await saveData(failData, true), "sync_quota_exceeded");
      assert.equal(failData.lastUpdated, 2000);
      assert.equal(failData.settings.syncEnabled, true);
      assert.equal(nativeWrites.length, 0);

      // sync_write_failed 时若本地回退写盘同样失败，也必须同步回滚 syncEnabled 与 lastUpdated
      failData.nodes = {};
      failData.lastUpdated = 3000;
      assert.equal(await saveData(failData, true), "sync_write_failed");
      assert.equal(failData.lastUpdated, 3000);
      assert.equal(failData.settings.syncEnabled, true);
      assert.equal(nativeWrites.length, 0);
    } finally {
      global.chrome.storage.local.set = origLocalSet;
      global.chrome.storage.sync.set = origSyncSet;
    }
  });
});
