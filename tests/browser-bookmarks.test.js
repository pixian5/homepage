import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createBrowserBookmarks } from "../src/js/browser-bookmarks.js";

function eventSource() {
  const listeners = new Set();
  return {
    listeners,
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
    emit: (...args) => {
      for (const listener of [...listeners]) listener(...args);
    },
  };
}

function fakeDocument() {
  const doc = { activeElement: null, visibilityState: "visible" };
  function element(tag) {
    const classes = new Set();
    const handlers = new Map();
    const node = {
      tag,
      children: [],
      dataset: {},
      attrs: {},
      textContent: "",
      disabled: false,
      classList: {
        add: (name) => classes.add(name),
        remove: (...names) => {
          for (const name of names) classes.delete(name);
        },
        contains: (name) => classes.has(name),
        toggle: (name, enabled) => (enabled ? classes.add(name) : classes.delete(name)),
      },
      setAttribute(name, value) {
        this.attrs[name] = value;
      },
      getBoundingClientRect: () => ({ top: 100, bottom: 140, height: 40 }),
      appendChild(child) {
        this.children.push(child);
      },
      replaceChildren(...children) {
        this.children = children;
      },
      addEventListener(name, callback) {
        handlers.set(name, callback);
      },
      removeEventListener(name, callback) {
        if (handlers.get(name) === callback) handlers.delete(name);
      },
      async dispatch(name, event = {}) {
        return handlers.get(name)?.({ type: name, preventDefault() {}, ...event });
      },
      focus() {
        doc.activeElement = node;
      },
      querySelectorAll(selector) {
        return this.children.flatMap((child) => [
          ...(selector === "[data-bookmark-id]" && child.dataset.bookmarkId ? [child] : []),
          ...(selector === "[data-bookmark-i18n]" && child.dataset.bookmarkI18n ? [child] : []),
          ...child.querySelectorAll(selector),
        ]);
      },
    };
    return node;
  }
  Object.assign(doc, element("document"), { createElement: element });
  return doc;
}

const controllers = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.stop();
});

function setup({ granted = true, supported = true } = {}) {
  const doc = fakeDocument();
  const state = {
    granted,
    allowRequest: true,
    reads: 0,
    requests: 0,
    expandedSidebar: 0,
    opens: [],
    moves: [],
    homeDrag: null,
    tree: [
      {
        id: "0",
        children: [
          {
            id: "bar",
            parentId: "0",
            title: "书签栏",
            children: [
              { id: "first", parentId: "bar", title: "第一条", url: "https://example.invalid/first" },
              {
                id: "nested",
                parentId: "bar",
                title: "嵌套",
                children: [{ id: "second", title: "第二条", url: "https://example.invalid/second" }],
              },
            ],
          },
        ],
      },
    ],
  };
  const bookmarks = {
    getTree(callback) {
      state.reads++;
      callback(structuredClone(state.tree));
    },
  };
  for (const name of [
    "onCreated",
    "onRemoved",
    "onChanged",
    "onMoved",
    "onChildrenReordered",
    "onImportBegan",
    "onImportEnded",
  ])
    bookmarks[name] = eventSource();
  const api = {
    runtime: { getManifest: () => (supported ? { optional_permissions: ["bookmarks"] } : {}) },
    permissions: {
      contains(_request, callback) {
        callback(state.granted);
      },
      request(_request, callback) {
        state.requests++;
        state.granted = state.allowRequest;
        callback(state.granted);
      },
      onAdded: eventSource(),
      onRemoved: eventSource(),
    },
    ...(supported ? { bookmarks } : {}),
  };
  const elements = Object.fromEntries(
    ["section", "toggle", "panel", "tree", "status", "retry"].map((name) => [name, doc.createElement(name)]),
  );
  const controller = createBrowserBookmarks({
    api,
    doc,
    elements,
    t: (key) => key,
    logger: { info() {}, warn() {} },
    openBookmark: (url, event) => state.opens.push({ url, event }),
    getHomepageDrag: () => state.homeDrag,
    moveAcross: (request) => {
      state.moves.push(request);
      return Promise.resolve();
    },
    expandSidebar: () => {
      state.expandedSidebar++;
    },
  });
  controllers.push(controller);
  const controls = () => elements.tree.querySelectorAll("[data-bookmark-id]");
  const find = (id) => controls().find((control) => control.dataset.bookmarkId === id);
  return { controller, api, doc, elements, state, find, controls };
}

test("书签栏内容直接显示为同级条目，目录由独立视图打开，网址遵循打开方式", async () => {
  const context = setup();
  const { controller, elements, state, find, controls } = context;
  await controller.start();
  assert.equal(elements.section.classList.contains("hidden"), false);
  assert.deepEqual(
    controls().map((control) => control.dataset.bookmarkId),
    ["first", "nested"],
  );
  assert.equal(find("bar"), undefined);
  assert.ok(find("first"));
  assert.equal(find("second"), undefined);
  await find("nested").dispatch("click");
  assert.equal(controller.isActive(), true);
  assert.equal(find("second"), undefined, "嵌套内容显示在右侧，左侧保持同级目录");
  const event = { ctrlKey: true };
  await find("first").dispatch("click", event);
  assert.equal(state.opens[0].url, "https://example.invalid/first");
  assert.equal(state.opens[0].event.ctrlKey, true);
  await find("first").dispatch("auxclick", { button: 2 });
  assert.equal(state.opens.length, 1);
  await find("first").dispatch("auxclick", { button: 1 });
  assert.equal(state.opens.length, 2);
  let stopped = false;
  await elements.tree.dispatch("keydown", {
    key: "ArrowDown",
    stopPropagation: () => {
      stopped = true;
    },
  });
  assert.equal(stopped, true);
});

test("首次拒绝后可再次授权，请求在点击处理期间立即发出，连续点击去重", async () => {
  const { controller, api, elements, state, find } = setup({ granted: false });
  await controller.start();
  assert.equal(state.reads, 0);
  state.allowRequest = false;
  await elements.toggle.dispatch("click");
  assert.equal(state.requests, 1);
  assert.equal(state.reads, 0);
  let finish;
  api.permissions.request = (_request, callback) => {
    state.requests++;
    finish = callback;
  };
  const pending = elements.toggle.dispatch("click");
  assert.equal(state.requests, 2);
  await elements.toggle.dispatch("click");
  assert.equal(state.requests, 2);
  finish(true);
  await pending;
  assert.ok(find("first"));
  assert.equal(elements.toggle.disabled, false);
});

test("连续改名、移动和排序合并读取，保留展开状态与焦点", async () => {
  const { controller, api, state, find, doc } = setup();
  await controller.start();
  find("first").focus();
  state.tree[0].children[0].children[0].title = "已改名 <安全文本>";
  for (const name of ["onChanged", "onMoved", "onChildrenReordered"]) api.bookmarks[name].emit("first", {});
  await delay(160);
  assert.equal(state.reads, 2);
  assert.equal(find("first").textContent, "已改名 <安全文本>");
  assert.equal(doc.activeElement, find("first"));
  state.tree[0].children[0].children.splice(0, 1);
  api.bookmarks.onRemoved.emit("first", {});
  await delay(160);
  assert.equal(find("first"), undefined);
  assert.ok(find("nested"));
});

test("读取中发生新事件时丢弃旧结果，批量导入结束统一读取", async () => {
  const { controller, api, state, find } = setup();
  let finish;
  api.bookmarks.getTree = (callback) => {
    state.reads++;
    if (state.reads === 1) finish = callback;
    else callback(structuredClone(state.tree));
  };
  const initial = controller.start();
  await delay(0);
  api.bookmarks.onChanged.emit("bar", {});
  state.tree[0].children[0].children[0].title = "最新书签";
  finish([{ id: "0", children: [{ id: "old", title: "过期" }] }]);
  await initial;
  assert.equal(find("old"), undefined);
  assert.equal(find("first").textContent, "最新书签");
  api.bookmarks.onImportBegan.emit();
  for (let index = 0; index < 30; index++) api.bookmarks.onCreated.emit(String(index), {});
  await delay(160);
  const beforeImportEnd = state.reads;
  assert.equal(beforeImportEnd, 2);
  api.bookmarks.onImportEnded.emit();
  await delay(160);
  assert.equal(state.reads, beforeImportEnd + 1);
});

test("撤销权限立即清空侧栏，拒绝在途响应，重新授权可恢复", async () => {
  const { controller, api, elements, state, find } = setup();
  await controller.start();
  let finish;
  api.bookmarks.getTree = (callback) => {
    finish = callback;
  };
  const reading = controller.refresh();
  state.granted = false;
  api.permissions.onRemoved.emit({ permissions: ["bookmarks"] });
  assert.equal(elements.tree.children.length, 0);
  finish(state.tree);
  await reading;
  assert.equal(find("first"), undefined);
  assert.equal(api.bookmarks.onChanged.listeners.size, 0);
  api.bookmarks.getTree = (callback) => callback(state.tree);
  state.granted = true;
  api.permissions.onAdded.emit({ permissions: ["bookmarks"] });
  await delay(0);
  assert.ok(find("first"));
  controller.stop();
  assert.equal(api.permissions.onAdded.listeners.size, 0);
  assert.equal(api.bookmarks.onCreated.listeners.size, 0);
});

test("读取失败可重试，过滤危险网址与分隔符，标题按文本显示", async () => {
  const { controller, api, state, elements, find } = setup();
  const getTree = api.bookmarks.getTree;
  api.bookmarks.getTree = () => {
    throw new Error("synthetic read failure");
  };
  await controller.start();
  assert.equal(elements.retry.classList.contains("hidden"), false);
  state.tree[0].children.push({ id: "bad", title: "危险", url: "javascript:alert(1)" });
  state.tree[0].children.push({ id: "sep", type: "separator" });
  state.tree[0].children.push({ id: "safe", title: "<img src=x>", url: "https://example.invalid/safe" });
  api.bookmarks.getTree = getTree;
  await elements.retry.dispatch("click");
  await delay(0);
  assert.equal(find("bad"), undefined);
  assert.equal(find("sep"), undefined);
  assert.equal(find("safe").textContent, "<img src=x>");
  assert.equal(elements.retry.classList.contains("hidden"), true);
});

test("授权后隐藏书签标题入口并直接显示条目，无接口环境隐藏整个区域", async () => {
  const unsupported = setup({ supported: false });
  await unsupported.controller.start();
  assert.equal(unsupported.elements.section.classList.contains("hidden"), true);
  const context = setup();
  await context.controller.start();
  assert.equal(context.elements.toggle.classList.contains("hidden"), true);
  assert.equal(context.elements.toggle.textContent.includes("浏览器书签"), false);
  assert.equal(context.elements.panel.classList.contains("hidden"), false);
  await context.doc.dispatch("visibilitychange");
  await delay(0);
  assert.equal(context.elements.panel.classList.contains("hidden"), false);
});

test("文件夹为长方形类型，网址为胶囊类型；右侧程序卡片可放到左侧空白或网址前后", async () => {
  const context = setup();
  await context.controller.start();
  assert.equal(context.find("nested").classList.contains("sidebar-folder"), true);
  assert.equal(context.find("first").classList.contains("sidebar-folder"), false);
  assert.equal(context.find("first").dataset.nodeKind, "item");
  context.state.homeDrag = "home_item";
  const event = {
    clientY: 104,
    stopPropagation() {},
    dataTransfer: { getData: () => "", types: ["application/x-homepage-node"] },
  };
  await context.find("first").dispatch("drop", event);
  await context.elements.tree.dispatch("drop", event);
  assert.deepEqual(context.state.moves, [
    { direction: "to_browser", id: "home_item", targetId: "bar", index: 0 },
    { direction: "to_browser", id: "home_item", targetId: "bar", index: undefined },
  ]);
});

test("触摸投放按目录中间移入和网址边缘排序，禁止目录移入自身或后代", async () => {
  const context = setup();
  await context.controller.start();
  const point = (id) => ({ closest: () => context.find(id) });
  const target = context.controller.resolveTouchDrop({ kind: "home", id: "home_item" }, point("nested"), 10, 120);
  assert.ok(target);
  await target.perform();
  assert.deepEqual(context.state.moves[0], {
    direction: "to_browser",
    id: "home_item",
    targetId: "nested",
    index: undefined,
  });
  const before = context.controller.resolveTouchDrop({ kind: "home", id: "home_item" }, point("first"), 10, 102);
  await before.perform();
  assert.equal(context.state.moves[1].index, 0);
  assert.equal(context.controller.resolveTouchDrop({ kind: "native", id: "nested" }, point("nested"), 10, 120), null);
});
