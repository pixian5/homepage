import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createBookmarkAutoTop } from "../src/js/bookmark-auto-top.js";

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

const controllers = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.stop();
});

function setup({ importEvents = true, promiseOnly = false, initialImport = false } = {}) {
  const state = { calls: [], reads: 0, failMove: false, failState: false, getGate: null, store: {}, session: {} };
  state.session.homepage_bookmark_auto_top_importing = initialImport;
  const folders = new Map([
    [
      "folder",
      [
        { id: "old-a", url: "https://old.invalid/a" },
        { id: "old-b", url: "https://old.invalid/b" },
      ],
    ],
    ["other", []],
  ]);
  const find = (id) => {
    for (const [parentId, children] of folders) {
      const index = children.findIndex((child) => child.id === id);
      if (index !== -1) return { ...children[index], parentId, index };
    }
    return undefined;
  };
  const wrap =
    (action) =>
    (...args) => {
      const callback = typeof args.at(-1) === "function" ? args.pop() : null;
      if (promiseOnly && callback) throw new TypeError("此接口仅支持 Promise（承诺对象）");
      const result = Promise.resolve().then(() => action(...args));
      if (callback) {
        result.then(callback, (error) => {
          api.runtime.lastError = { message: error.message };
          callback();
          delete api.runtime.lastError;
        });
        return undefined;
      }
      return result;
    };
  const area = (store) => ({
    get: wrap((keys) => {
      if (store === state.session && state.failState) throw new Error("状态读取失败");
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((key) => key in store).map((key) => [key, structuredClone(store[key])]));
    }),
    set: wrap((values) => Object.assign(store, structuredClone(values))),
  });
  const bookmarks = {
    get: wrap(async (id) => {
      state.reads++;
      await state.getGate;
      const node = find(id);
      if (!node) throw new Error("书签不存在");
      return [node];
    }),
    move: wrap((id, destination) => {
      state.calls.push({ id, ...destination });
      if (state.failMove) throw new Error("移动失败");
      return move(id, destination);
    }),
  };
  for (const name of ["onCreated", "onMoved", "onRemoved", "onChildrenReordered", "onImportBegan", "onImportEnded"])
    if (importEvents || !name.startsWith("onImport")) bookmarks[name] = eventSource();
  const api = {
    runtime: {},
    storage: { local: area(state.store), session: area(state.session) },
    bookmarks,
    permissions: { onAdded: eventSource(), onRemoved: eventSource() },
  };
  const logs = [];
  const logger = { info: (...args) => logs.push(args), warn: (...args) => logs.push(args) };
  const createController = () => {
    const controller = createBookmarkAutoTop({ api, logger });
    controllers.push(controller);
    controller.start();
    return controller;
  };
  const controller = createController();
  function move(id, { parentId, index }) {
    const previous = find(id);
    if (!previous) throw new Error("书签不存在");
    const source = folders.get(previous.parentId);
    const [node] = source.splice(previous.index, 1);
    const target = folders.get(parentId || previous.parentId);
    target.splice(index ?? target.length, 0, node);
    const result = find(id);
    bookmarks.onMoved.emit(id, { ...result, oldParentId: previous.parentId, oldIndex: previous.index });
    return result;
  }
  function create(id, { parentId = "folder", index, url = `https://new.invalid/${id}`, ...rest } = {}) {
    const children = folders.get(parentId);
    children.splice(index ?? children.length, 0, { id, url, ...rest });
    const node = find(id);
    bookmarks.onCreated.emit(id, node);
    return node;
  }
  function remove(id) {
    const node = find(id);
    folders.get(node.parentId).splice(node.index, 1);
    bookmarks.onRemoved.emit(id, node);
  }
  const ids = (folder = "folder") => folders.get(folder).map((node) => node.id);
  // 两轮事件循环排空模拟接口和后台队列，无需固定毫秒等待。
  const settle = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { api, controller, createController, create, move, remove, ids, state, logs, find, settle };
}

test("只置顶刚新增的网址一次，旧书签保持相对顺序，手动移动与重排不触发置顶", async () => {
  const { api, create, move, ids, state, settle } = setup();
  create("new");
  await settle();
  assert.deepEqual(ids(), ["new", "old-a", "old-b"]);
  assert.equal(state.calls.length, 1);
  move("new", { parentId: "folder", index: 2 });
  api.bookmarks.onChildrenReordered.emit("folder", { childIds: ids() });
  await settle();
  assert.deepEqual(ids(), ["old-a", "old-b", "new"]);
  assert.equal(state.calls.length, 1);
  move("new", { parentId: "other", index: 0 });
  await settle();
  assert.deepEqual(ids("other"), ["new"]);
  assert.equal(state.calls.length, 1);
});

test("启动和后台重建不扫描、不重排已有书签", async () => {
  const { controller, createController, state, ids, settle } = setup();
  await settle();
  controller.stop();
  createController();
  await settle();
  assert.equal(state.reads, 0);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(ids(), ["old-a", "old-b"]);
});

test("连续新增按事件顺序处理，较新的在前，未触碰已有书签相对顺序", async () => {
  const { create, ids, state, settle } = setup();
  create("new-a");
  create("new-b");
  create("new-c");
  await settle();
  assert.deepEqual(ids(), ["new-c", "new-b", "new-a", "old-a", "old-b"]);
  assert.deepEqual(
    state.calls.map((call) => call.id),
    ["new-a", "new-b", "new-c"],
  );
});

test("新文件夹、已在首位、受管理网址和缺少父目录的事件不置顶", async () => {
  const { api, create, state, settle } = setup();
  api.bookmarks.onCreated.emit("folder-new", { id: "folder-new", parentId: "folder", index: 2, title: "新目录" });
  create("first", { index: 0 });
  create("managed", { unmodifiable: "managed" });
  api.bookmarks.onCreated.emit("orphan", { id: "orphan", url: "https://new.invalid/orphan" });
  await settle();
  assert.deepEqual(state.calls, []);
  assert.equal(state.reads, 0, "文件夹与不可处理的新增事件不应查询网址");
});

test("待处理期间移动到其它文件夹时取消，不追踪到最终目录再次置顶", async () => {
  const { create, move, ids, state, settle } = setup();
  create("new");
  move("new", { parentId: "other", index: 0 });
  await settle();
  assert.deepEqual(ids("other"), ["new"]);
  assert.deepEqual(state.calls, []);
});

test("读取在途时手动排序立即取消，不能用延迟置顶覆盖用户操作", async () => {
  const { api, create, move, ids, state, settle } = setup();
  let release;
  state.getGate = new Promise((resolve) => {
    release = resolve;
  });
  create("new");
  await settle();
  assert.equal(state.reads, 1);
  move("new", { parentId: "folder", index: 1 });
  api.bookmarks.onChildrenReordered.emit("folder", { childIds: ids() });
  release();
  await settle();
  assert.deepEqual(ids(), ["old-a", "new", "old-b"]);
  assert.deepEqual(state.calls, []);
});

test("批量导入跳过全部新增，结束后不补排，下一条普通收藏恢复置顶", async () => {
  const { api, create, ids, state, settle } = setup();
  api.bookmarks.onImportBegan.emit();
  for (let index = 0; index < 8; index++) create(`import-${index}`);
  api.bookmarks.onImportEnded.emit();
  await settle();
  const expected = ["old-a", "old-b", ...Array.from({ length: 8 }, (_, index) => `import-${index}`)];
  assert.deepEqual(ids(), expected);
  assert.deepEqual(state.calls, []);
  create("normal");
  await settle();
  assert.deepEqual(ids(), ["normal", ...expected]);
  assert.equal(state.calls.length, 1);
});

test("导入开始取消之前的排队任务，导入结束不恢复旧任务", async () => {
  const { api, create, ids, state, settle } = setup();
  create("pending");
  api.bookmarks.onImportBegan.emit();
  create("imported");
  api.bookmarks.onImportEnded.emit();
  await settle();
  assert.deepEqual(ids(), ["old-a", "old-b", "pending", "imported"]);
  assert.deepEqual(state.calls, []);
});

test("后台在导入期间重建时从会话状态恢复暂停，收到导入结束后再恢复", async () => {
  const { api, controller, createController, create, state, settle } = setup();
  api.bookmarks.onImportBegan.emit();
  await settle();
  assert.equal(state.session.homepage_bookmark_auto_top_importing, true);
  controller.stop();
  createController();
  create("imported-after-wake");
  await settle();
  assert.deepEqual(state.calls, []);
  api.bookmarks.onImportEnded.emit();
  create("normal-after-import");
  await settle();
  assert.deepEqual(
    state.calls.map((call) => call.id),
    ["normal-after-import"],
  );
  assert.equal(state.session.homepage_bookmark_auto_top_importing, false);
});

test("同步注册监听不漏掉唤醒首条事件，恢复旧状态不能覆盖刚发生的导入开始", async () => {
  const { api, create, state, settle } = setup();
  assert.equal(api.bookmarks.onCreated.listeners.size, 1);
  create("wake-event");
  api.bookmarks.onImportBegan.emit();
  await settle();
  assert.deepEqual(state.calls, []);
  api.bookmarks.onImportEnded.emit();
  create("next");
  await settle();
  assert.deepEqual(
    state.calls.map((call) => call.id),
    ["next"],
  );
});

test("删除、停止或撤销权限时取消在途任务；重新授权只处理新的事件", async () => {
  const { api, controller, create, remove, state, settle } = setup();
  create("removed");
  remove("removed");
  create("revoked");
  api.permissions.onRemoved.emit({ permissions: ["bookmarks"] });
  await settle();
  assert.deepEqual(state.calls, []);
  assert.equal(api.bookmarks.onCreated.listeners.size, 0);
  api.permissions.onAdded.emit({ permissions: ["bookmarks"] });
  create("after-grant");
  await settle();
  assert.deepEqual(
    state.calls.map((call) => call.id),
    ["after-grant"],
  );
  create("stopped");
  controller.stop();
  await settle();
  assert.equal(state.calls.length, 1);
  assert.equal(api.permissions.onAdded.listeners.size, 0);
});

test("移动失败只尝试一次，不因移动事件再次置顶，后续新收藏仍可处理", async () => {
  const { create, move, state, logs, settle } = setup();
  state.failMove = true;
  create("failed");
  await settle();
  assert.equal(state.calls.length, 1);
  state.failMove = false;
  move("failed", { parentId: "folder", index: 1 });
  create("next");
  await settle();
  assert.deepEqual(
    state.calls.map((call) => call.id),
    ["failed", "next"],
  );
  assert.ok(logs.some((entry) => entry[0].includes("不自动重试")));
});

test("本程序批量迁移遵循指定顺序，完成后新收藏继续置顶", async () => {
  const { create, ids, state, settle } = setup();
  state.store.homepage_bookmark_transfer = {
    direction: "to_browser",
    created: { first: "transferred-a", second: "transferred-b" },
  };
  create("transferred-a");
  create("transferred-b");
  await settle();
  assert.deepEqual(ids(), ["old-a", "old-b", "transferred-a", "transferred-b"]);
  assert.deepEqual(state.calls, []);
  delete state.store.homepage_bookmark_transfer;
  create("normal");
  await settle();
  assert.equal(ids()[0], "normal");
});

test("未完成移动不影响其它目录和同目录的普通收藏置顶", async () => {
  const { create, ids, state, settle } = setup();
  create("other-existing", { parentId: "other", index: 0 });
  state.store.homepage_bookmark_transfer = {
    direction: "to_browser",
    created: { source: "moved-id" },
    pendingCreate: { parentId: "folder", marker: "【首页移动:test:source】程序迁移" },
  };
  create("normal-same-folder");
  create("normal-other-folder", { parentId: "other" });
  await settle();
  assert.equal(ids()[0], "normal-same-folder");
  assert.equal(ids("other")[0], "normal-other-folder");
  assert.ok(state.calls.some((call) => call.id === "normal-same-folder"));
  assert.ok(state.calls.some((call) => call.id === "normal-other-folder"));
});

test("迁移创建事件早于返回编号时通过唯一标记跳过置顶", async () => {
  const { create, ids, state, settle } = setup();
  const title = "【首页移动:test:source】迁移网址";
  state.store.homepage_bookmark_transfer = {
    direction: "to_browser",
    created: {},
    pendingCreate: { parentId: "folder", marker: title },
  };
  create("transferred", { title });
  await settle();
  assert.equal(ids().at(-1), "transferred");
  assert.deepEqual(state.calls, []);
});

test("迁移创建事件在待办清除后到达时仍保留迁移顺序", async () => {
  const { create, ids, state, settle } = setup();
  create("late-transfer", { title: "【首页移动:123e4567-e89b-12d3-a456-426614174000:source】迁移网址" });
  await settle();
  assert.equal(ids().at(-1), "late-transfer");
  assert.deepEqual(state.calls, []);
});

test("后台恢复状态之前收到导入末条和结束事件时，仅普通收藏置顶", async () => {
  const { api, create, state, settle } = setup({ initialImport: true });
  create("last-imported");
  api.bookmarks.onImportEnded.emit();
  create("first-normal");
  await settle();
  assert.deepEqual(
    state.calls.map((call) => call.id),
    ["first-normal"],
  );
});

test("恢复状态之前手动移动出去又移回原位时也取消新增置顶", async () => {
  const { create, move, state, settle } = setup();
  create("moved-before-ready");
  move("moved-before-ready", { parentId: "other", index: 0 });
  move("moved-before-ready", { parentId: "folder", index: 2 });
  await settle();
  assert.deepEqual(state.calls, []);
});

test("缺少批量导入事件时停用，避免误改不支持平台的导入顺序", async () => {
  const { api, create, state, settle } = setup({ importEvents: false });
  create("firefox");
  await settle();
  assert.equal(api.bookmarks.onCreated.listeners.size, 0);
  assert.deepEqual(state.calls, []);
  const absent = createBookmarkAutoTop({ api: {}, logger: { info() {}, warn() {} } });
  absent.start();
  absent.stop();
});

test("导入状态未知时保守跳过；显式导入结束后恢复正常收藏", async () => {
  const { api, controller, createController, create, state, settle } = setup();
  await settle();
  controller.stop();
  state.failState = true;
  createController();
  create("unknown");
  await settle();
  assert.deepEqual(state.calls, []);
  state.failState = false;
  api.bookmarks.onImportEnded.emit();
  create("normal");
  await settle();
  assert.deepEqual(
    state.calls.map((call) => call.id),
    ["normal"],
  );
});

test("支持只返回 Promise（承诺对象）的扩展接口", async () => {
  const { create, ids, state, settle } = setup({ promiseOnly: true });
  create("promise-api");
  await settle();
  assert.equal(ids()[0], "promise-api");
  assert.equal(state.calls.length, 1);
});
