import assert from "node:assert/strict";
import { test } from "node:test";
import { createBookmarkTransfer } from "../src/js/bookmark-transfer.js";
import { defaultData } from "../src/js/storage.js";

function fixture() {
  let homepage = defaultData();
  homepage.nodes.home = { id: "home", type: "folder", title: "默认", children: ["home_link"], updatedAt: 10 };
  homepage.nodes.home_link = {
    id: "home_link",
    type: "item",
    title: "程序网址",
    url: "https://example.invalid/home",
    updatedAt: 10,
  };
  homepage.groups[0].nodes.push("home");
  const native = {
    id: "0",
    children: [
      {
        id: "1",
        parentId: "0",
        folderType: "bookmarks-bar",
        title: "书签栏",
        children: [
          {
            id: "native_folder",
            parentId: "1",
            title: "大模型",
            children: [
              {
                id: "native_link",
                parentId: "native_folder",
                title: "浏览器网址",
                url: "https://example.invalid/native",
              },
              { id: "native_nested", parentId: "native_folder", title: "嵌套", children: [] },
            ],
          },
        ],
      },
    ],
  };
  const storage = {};
  const state = {
    failHomeSave: false,
    failCreateAt: 0,
    creates: 0,
    failRemove: false,
    failRead: false,
    changes: 0,
    beforeSave: null,
  };
  const find = (id, node = native) =>
    node.id === id ? node : node.children?.map((child) => find(id, child)).find(Boolean);
  let nextId = 100;
  const api = {
    runtime: {},
    storage: {
      local: {
        get(_keys, callback) {
          callback(structuredClone(storage));
        },
        set(values, callback) {
          Object.assign(storage, structuredClone(values));
          callback();
        },
        remove(key, callback) {
          delete storage[key];
          callback();
        },
      },
    },
    bookmarks: {
      getTree(callback) {
        if (state.failRead) throw new Error("read unavailable");
        callback([structuredClone(native)]);
      },
      getSubTree(id, callback) {
        if (state.failRead) throw new Error("read unavailable");
        const node = find(id);
        if (!node) throw new Error("missing");
        callback([structuredClone(node)]);
      },
      create(details, callback) {
        state.creates++;
        if (state.creates === state.failCreateAt) return Promise.reject(new Error("create failed"));
        const parent = find(details.parentId);
        if (!parent) throw new Error("parent missing");
        const node = { ...details, id: String(++nextId) };
        if (!node.url) node.children = [];
        parent.children ||= [];
        parent.children.splice(details.index ?? parent.children.length, 0, node);
        callback(structuredClone(node));
      },
      remove(id, callback) {
        if (state.failRemove) throw new Error("remove failed");
        const node = find(id);
        if (!node || node.children?.length) throw new Error("nonempty or missing");
        const parent = find(node.parentId);
        parent.children = parent.children.filter((child) => child.id !== id);
        callback();
      },
      removeTree(id, callback) {
        const node = find(id);
        const parent = find(node.parentId);
        parent.children = parent.children.filter((child) => child.id !== id);
        callback();
      },
    },
  };
  const options = {
    api,
    logger: { info() {}, warn() {} },
    loadHomepage: async () => structuredClone(homepage),
    saveHomepage: async (next, _sync, saveOptions) => {
      await state.beforeSave?.(homepage);
      saveOptions.validateLatest?.(homepage);
      if (state.failHomeSave) return "write failed";
      homepage = structuredClone(next);
      return null;
    },
    getDeviceId: async () => "dev_transfer_test",
    onChanged: async () => {
      state.changes++;
    },
  };
  const controller = createBookmarkTransfer(options);
  return { controller, options, api, storage, state, find, homepage: () => homepage };
}

test("浏览器文件夹移入本程序保留层级，先保存完整副本再删除来源", async () => {
  const context = fixture();
  const { controller, find, homepage, storage } = context;
  await controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" });
  assert.equal(find("native_folder"), undefined);
  const folder = Object.values(homepage().nodes).find((node) => node.title === "大模型");
  assert.ok(homepage().nodes.home.children.includes(folder.id));
  assert.equal(folder.children.length, 2);
  assert.equal(homepage().nodes[folder.children[0]].url, "https://example.invalid/native");
  assert.equal(homepage().nodes[folder.children[1]].type, "folder");
  assert.equal(storage.homepage_bookmark_transfer, undefined);
});

test("本程序文件夹移入浏览器保留层级，来源采用同步墓碑", async () => {
  const { controller, homepage, find } = fixture();
  await controller.move({ direction: "to_browser", id: "home", targetId: "1" });
  const created = find("1").children.find((node) => node.title === "默认");
  assert.equal(created.children[0].url, "https://example.invalid/home");
  assert.equal(homepage().nodes.home, undefined);
  assert.ok(homepage()._syncMeta.nodeTombstones.home);
  assert.ok(homepage()._syncMeta.nodeTombstones.home_link);
  assert.ok(!homepage().groups[0].nodes.includes("home"));
});

test("目标保存失败保留浏览器来源，重试复用目标编号避免重复", async () => {
  const { controller, state, find, homepage, storage } = fixture();
  state.failHomeSave = true;
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /save_failed/,
  );
  assert.ok(find("native_folder"));
  assert.equal(Object.values(homepage().nodes).filter((node) => node.title === "大模型").length, 0);
  const pendingId = storage.homepage_bookmark_transfer.converted.node.id;
  state.failHomeSave = false;
  await controller.recover();
  assert.ok(homepage().nodes[pendingId]);
  assert.equal(find("native_folder"), undefined);
});

test("浏览器部分创建失败后重建控制器恢复，不重复创建已完成文件夹", async () => {
  const { controller, state, find, homepage, options } = fixture();
  state.failCreateAt = 2;
  await assert.rejects(controller.move({ direction: "to_browser", id: "home", targetId: "1" }), /create failed/);
  assert.ok(homepage().nodes.home);
  assert.equal(find("1").children.filter((node) => node.title === "默认").length, 1);
  state.failCreateAt = 0;
  await createBookmarkTransfer(options).recover();
  assert.equal(homepage().nodes.home, undefined);
  assert.equal(find("1").children.filter((node) => node.title === "默认").length, 1);
});

test("删除浏览器来源失败时保留已保存目标，重试完成剩余移除", async () => {
  const { controller, state, find, homepage } = fixture();
  state.failRemove = true;
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /remove failed/,
  );
  assert.ok(find("native_folder"));
  assert.equal(Object.values(homepage().nodes).filter((node) => node.title === "大模型").length, 1);
  state.failRemove = false;
  await controller.recover();
  assert.equal(find("native_folder"), undefined);
  assert.equal(Object.values(homepage().nodes).filter((node) => node.title === "大模型").length, 1);
});

test("本程序来源在写锁等待期间被编辑时停止删除，保留两端", async () => {
  const { controller, state, find, homepage, storage } = fixture();
  state.beforeSave = async (data) => {
    data.nodes.home_link.title = "移动期间新标题";
  };
  await assert.rejects(controller.move({ direction: "to_browser", id: "home", targetId: "1" }), /source_changed/);
  assert.equal(homepage().nodes.home_link.title, "移动期间新标题");
  assert.ok(find("1").children.find((node) => node.title === "默认"));
  assert.ok(storage.homepage_bookmark_transfer);
  await controller.cancel();
  assert.equal(storage.homepage_bookmark_transfer, undefined);
  assert.ok(homepage().nodes.home);
});

test("浏览器来源读取失败不当作已删除，系统目录与不安全网址禁止移动", async () => {
  const { controller, state, find, storage } = fixture();
  await assert.rejects(controller.move({ direction: "to_homepage", id: "1", targetId: "home" }), /unsupported/);
  find("native_link").url = "javascript:alert(1)";
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /unsupported/,
  );
  assert.equal(storage.homepage_bookmark_transfer, undefined);
  state.failRead = true;
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /read unavailable/,
  );
  assert.ok(find("native_folder"));
});

test("新建目录后日志保存失败，仅移除空目录，期间新增的浏览器内容保留", async () => {
  const context = fixture();
  const originalSet = context.api.storage.local.set;
  let journalWrites = 0;
  context.api.storage.local.set = (values, callback) => {
    if (values.homepage_bookmark_transfer) journalWrites++;
    if (journalWrites === 2) {
      const created = context.find("1").children.find((node) => node.title === "默认");
      created.children.push({
        id: "concurrent_native",
        parentId: created.id,
        title: "同时新增",
        url: "https://example.invalid/concurrent",
      });
      return Promise.reject(new Error("journal write failed"));
    }
    return originalSet(values, callback);
  };
  await assert.rejects(context.controller.move({ direction: "to_browser", id: "home", targetId: "1" }));
  assert.ok(context.homepage().nodes.home);
  assert.ok(context.find("concurrent_native"));
});
