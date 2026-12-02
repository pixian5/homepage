import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { initPopup, showPopupError } from "../src/popup.js";

const realChrome = globalThis.chrome;
const realDocument = globalThis.document;
const realWindow = globalThis.window;

function createFakePopupDom() {
  const byId = new Map();
  const bySelector = new Map();

  class MockEl {
    constructor(tag = "div", id = "") {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.className = "";
      this.textContent = "";
      this.title = "";
      this.type = "";
      this.disabled = false;
      this.children = [];
      this.attrs = {};
      this.listeners = new Map();
      this._classSet = new Set();
      this.classList = {
        add: (...names) => {
          for (const n of names) this._classSet.add(n);
        },
        remove: (...names) => {
          for (const n of names) this._classSet.delete(n);
        },
        toggle: (name) => {
          if (this._classSet.has(name)) {
            this._classSet.delete(name);
            return false;
          }
          this._classSet.add(name);
          return true;
        },
        contains: (name) => this._classSet.has(name),
      };
      if (id) byId.set(id, this);
    }

    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    getAttribute(k) {
      return this.attrs[k];
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    append(...items) {
      this.children.push(...items);
    }
    replaceChildren(...items) {
      this.children = [...items];
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    click(ev = {}) {
      for (const fn of this.listeners.get("click") || []) {
        fn({ stopPropagation() {}, ...ev });
      }
    }
  }

  const body = new MockEl("body");
  body.classList.add("hidden");
  const documentElement = new MockEl("html");

  for (const id of [
    "addBookmarkMenu",
    "addBookmarkToggle",
    "addBookmarkLabel",
    "bookmarkFolderMenu",
    "saveAllTabsMenu",
    "saveAllTabsToggle",
    "saveAllTabsLabel",
    "saveAllTabsFolderMenu",
    "btnOpenLeftSidebar",
    "btnOpenRightSidebar",
    "popupBookmarks",
    "popupBookmarksTitle",
    "popupBookmarkList",
    "empty",
    "btnSave",
  ]) {
    new MockEl(id.startsWith("btn") ? "button" : "div", id);
  }
  byId.get("empty").classList.add("hidden");

  const headerTitle = new MockEl("div");
  const menuNav = new MockEl("nav");
  const sectionLabel = new MockEl("div");
  bySelector.set(".header .title", headerTitle);
  bySelector.set("nav.bookmark-menu", menuNav);
  bySelector.set(".section .label", sectionLabel);

  const doc = {
    body,
    documentElement,
    title: "",
    createElement: (tag) => new MockEl(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => bySelector.get(sel) || null,
  };

  return { doc, byId, bySelector };
}

afterEach(() => {
  globalThis.chrome = realChrome;
  globalThis.document = realDocument;
  globalThis.window = realWindow;
});

describe("popup UI rendering and i18n", () => {
  it("applies i18n, renders folders + bookmarks tree, toggles folders, and handles empty data cleanly", async () => {
    const { doc, byId } = createFakePopupDom();
    globalThis.document = doc;
    let closedCount = 0;
    globalThis.window = {
      close: () => {
        closedCount += 1;
      },
    };

    const storedData = {
      schemaVersion: 2,
      settings: { language: "en", openMode: "current" },
      groups: [{ id: "grp_all", name: "全部", order: -1, systemAllGroup: true, nodes: ["fld_work", "itm_root"] }],
      nodes: {
        fld_work: { id: "fld_work", type: "folder", title: "Work", children: ["itm_in_folder"] },
        itm_in_folder: { id: "itm_in_folder", type: "item", title: "Docs", url: "https://docs.example.test/" },
        itm_root: { id: "itm_root", type: "item", title: "Home", url: "https://home.example.test/" },
      },
      backups: [],
      lastUpdated: 1000,
    };

    const messagesSent = [];
    globalThis.chrome = {
      runtime: {
        lastError: null,
        sendMessage: (msg, cb) => {
          messagesSent.push(msg);
          cb?.({ ok: true });
        },
        getURL: (p) => `chrome-extension://ext/${p}`,
      },
      tabs: {
        query: (_q, cb) => cb?.([{ id: 7, url: "https://tab.example.test/", title: "Active Tab" }]),
      },
      storage: {
        local: {
          get: (_keys, cb) => cb?.({ homepage_data: storedData }),
          set: (_obj, cb) => cb?.(),
        },
      },
    };

    await initPopup();

    assert.equal(doc.documentElement.lang, "en");
    assert.equal(byId.get("popupBookmarksTitle").textContent, "All Bookmarks");
    assert.equal(doc.body.classList.contains("hidden"), false);

    // 验证文件夹与根目录书签均已渲染，且点击文件夹折叠开关会切换 menu-open 类
    const bookmarkList = byId.get("popupBookmarkList");
    assert.equal(bookmarkList.children.length, 2);
    assert.equal(bookmarkList.children[0].className.includes("popup-bookmark-folder"), true);
    assert.equal(bookmarkList.children[1].className.includes("popup-bookmark-item"), true);

    const menuToggle = byId.get("addBookmarkToggle");
    const addMenu = byId.get("addBookmarkMenu");
    menuToggle.click();
    assert.equal(addMenu.classList.contains("menu-open"), true);

    // 验证 showPopupError 显示空状态/错误栏
    showPopupError("custom error");
    assert.equal(byId.get("empty").textContent, "custom error");
    assert.equal(byId.get("empty").classList.contains("hidden"), false);
    assert.equal(closedCount, 0);
  });

  it("refuses to render save menu or overwrite storage on read failure, and deduplicates rapid double clicks", async () => {
    const { doc, byId } = createFakePopupDom();
    globalThis.document = doc;
    let closedCount = 0;
    globalThis.window = {
      close: () => {
        closedCount += 1;
      },
    };

    // 场景 1：initPopup 读取阶段遇到 storage.local 持续报错 → 显示 loadFailed 且不写回默认空数据
    let writeCalls = 0;
    globalThis.chrome = {
      runtime: {
        lastError: { message: "io_read_denied" },
        sendMessage: (_msg, cb) => cb?.({ ok: true }),
        getURL: (p) => `chrome-extension://ext/${p}`,
      },
      tabs: { query: (_q, cb) => cb?.([]) },
      storage: {
        local: {
          get: (_keys, cb) => cb?.({}),
          set: () => {
            writeCalls += 1;
          },
        },
      },
    };

    await initPopup();
    assert.equal(byId.get("empty").classList.contains("hidden"), false);
    assert.equal(writeCalls, 0, "读取失败不得调用 storage.set 写入默认值覆盖库");

    // 场景 2：正常初始化后，先验证保存阶段遇读取失败时不写盘覆盖，再验证连点文件夹仅写盘一次
    const storedData = {
      schemaVersion: 2,
      settings: { language: "zh-CN", openMode: "current" },
      groups: [{ id: "grp_all", name: "全部", order: -1, systemAllGroup: true, nodes: [] }],
      nodes: {},
      backups: [],
      lastUpdated: 1000,
    };
    let simulateReadError = false;
    const dataWrites = [];
    let releaseFirstWrite = null;
    globalThis.chrome = {
      runtime: {
        get lastError() {
          return simulateReadError ? { message: "transient_read_fail" } : null;
        },
        sendMessage: (_msg, cb) => cb?.({ ok: true }),
        getURL: (p) => `chrome-extension://ext/${p}`,
      },
      tabs: {
        query: (_q, cb) => cb?.([{ id: 7, url: "https://tab.example.test/", title: "Tab" }]),
        sendMessage: (_tabId, _msg, cb) => cb?.({ ok: true }),
      },
      storage: {
        local: {
          get: (keys, cb) => {
            const list = Array.isArray(keys) ? keys : [keys];
            if (list.includes("homepage_data"))
              cb?.(simulateReadError ? {} : { homepage_data: structuredClone(storedData) });
            else cb?.({});
          },
          set: (obj, cb) => {
            if ("homepage_data" in obj) {
              dataWrites.push(structuredClone(obj.homepage_data));
              releaseFirstWrite = () => cb?.();
              return;
            }
            cb?.();
          },
        },
      },
    };

    await initPopup();
    const folderBtn = byId.get("bookmarkFolderMenu").children[0].children[0];
    assert.ok(folderBtn);

    // 2a. 保存期间读取失败：不覆盖 homepage_data 且按钮解锁可重试
    simulateReadError = true;
    folderBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(dataWrites.length, 0);
    assert.equal(folderBtn.disabled, false);

    // 2b. 恢复正常后连点两次：仅触发一次写盘，不重复添加节点
    simulateReadError = false;
    folderBtn.click();
    folderBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(dataWrites.length, 1);
    assert.equal(dataWrites[0].groups[0].nodes.length, 1);
    releaseFirstWrite?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(closedCount, 1);
  });
});
