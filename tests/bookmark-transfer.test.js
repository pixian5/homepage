import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNetscapeBookmarksHtml } from "../src/js/bookmark-html.js";
import { createBookmarkTransfer } from "../src/js/bookmark-transfer.js";
import { defaultData, loadDataFromArea, saveData } from "../src/js/storage.js";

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
    beforeRemove: null,
    failCreateAfterInsertAt: 0,
    homeReads: 0,
    treeReads: 0,
    itemReads: 0,
    listenerAdds: 0,
    listenerRemoves: 0,
    removals: [],
    sendReceipt: null,
    afterReadHome: null,
    afterSave: null,
  };
  const find = (id, node = native) =>
    node.id === id ? node : node.children?.map((child) => find(id, child)).find(Boolean);
  let nextId = 100;
  const removedListeners = new Set();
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
        remove(keys, callback) {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete storage[key];
          callback();
        },
      },
    },
    bookmarks: {
      get(id, callback) {
        state.itemReads++;
        if (state.failRead) throw new Error("read unavailable");
        const node = find(id);
        if (!node) throw new Error("missing");
        callback([structuredClone(node)]);
      },
      onRemoved: {
        addListener(listener) {
          state.listenerAdds++;
          removedListeners.add(listener);
        },
        removeListener(listener) {
          if (removedListeners.delete(listener)) state.listenerRemoves++;
        },
      },
      getTree(callback) {
        state.treeReads++;
        if (state.failRead) throw new Error("read unavailable");
        callback([structuredClone(native)]);
      },
      getSubTree(id, callback) {
        if (state.failRead) throw new Error("read unavailable");
        const node = find(id);
        if (!node) throw new Error("missing");
        callback([structuredClone(node)]);
      },
      getChildren(id, callback) {
        if (state.failRead) throw new Error("read unavailable");
        const parent = find(id);
        if (!parent) throw new Error("parent missing");
        callback(structuredClone(parent.children || []));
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
        if (state.creates === state.failCreateAfterInsertAt) return Promise.reject(new Error("create response lost"));
        callback(structuredClone(node));
      },
      update(id, changes, callback) {
        const node = find(id);
        if (!node) throw new Error("missing");
        Object.assign(node, changes);
        callback(structuredClone(node));
      },
      remove(id, callback) {
        void state.beforeRemove?.(id);
        if (state.failRemove) throw new Error("remove failed");
        const node = find(id);
        if (!node || node.children?.length) throw new Error("nonempty or missing");
        const parent = find(node.parentId);
        parent.children = parent.children.filter((child) => child.id !== id);
        state.removals.push(id);
        const emit = (eventId = id, data = node) => {
          for (const listener of removedListeners)
            listener(eventId, { parentId: node.parentId, node: structuredClone(data) });
        };
        if (state.sendReceipt) state.sendReceipt(emit, id);
        else emit();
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
    loadHomepage: async () => {
      state.homeReads++;
      const result = structuredClone(homepage);
      await state.afterReadHome?.(homepage, state.homeReads);
      return result;
    },
    saveHomepage: async (next, _sync, saveOptions) => {
      await state.beforeSave?.(homepage);
      saveOptions.validateLatest?.(homepage);
      if (state.failHomeSave) return "write failed";
      homepage = structuredClone(next);
      await state.afterSave?.(homepage);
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

// 同一网址故意重复使用，恢复只能根据编号和临时标记判断归属。
function largeFixture() {
  const context = fixture();
  const data = context.homepage();
  for (let i = 1; i < 70; i++) {
    const id = "link_" + i;
    data.nodes[id] = { ...data.nodes.home_link, id, title: "标题" + i };
    data.nodes.home.children.push(id);
  }
  const links = data.nodes.home.children.map((id) => data.nodes[id]);
  const verify = () => {
    const copies = context.find("1").children.filter((node) => node.title === "默认");
    assert.equal(copies.length, 1);
    const children = copies[0].children;
    assert.deepEqual(
      children.map((node) => node.title),
      links.map((node) => node.title),
    );
    assert.equal(new Set(children.map((node) => node.id)).size, links.length);
    assert.equal(context.state.creates, links.length + 1);
    assert.ok(children.every((node, index) => node.parentId === copies[0].id && node.url === links[index].url));
    for (const id of ["home", ...links.map((link) => link.id)]) {
      assert.equal(context.homepage().nodes[id], undefined);
      assert.ok(context.homepage()._syncMeta.nodeTombstones[id]?.deletedAt);
    }
    assert.equal(
      Object.keys(context.storage).some(
        (key) => key.includes("_progress_") || key.includes("_payload_") || key === "homepage_bookmark_transfer",
      ),
      false,
    );
  };
  return {
    ...context,
    verify,
    start: () => context.controller.move({ direction: "to_browser", id: "home", targetId: "1" }),
  };
}

for (const at of [17, 33, 34, 71]) {
  test("大目录第 " + at + " 次创建响应丢失，重启后顺序、归属与删除记录完整", async () => {
    const context = largeFixture();
    context.state.failCreateAfterInsertAt = at;
    await assert.rejects(context.start(), /response lost/);
    assert.equal(context.homepage().nodes.home.children.length, 70);
    await createBookmarkTransfer(context.options).recover();
    context.verify();
  });
}

test("同级 70 条分三批提交，进度与快照写入次数受限", async () => {
  const context = largeFixture();
  const area = context.api.storage.local;
  const original = area.set;
  let writes = 0;
  let snapshots = 0;
  area.set = (values, callback) => {
    if (values.homepage_bookmark_transfer) writes++;
    if (Object.keys(values).some((key) => key.startsWith("homepage_bookmark_transfer_payload_"))) snapshots++;
    original(values, callback);
  };
  await context.start();
  context.verify();
  assert.equal(snapshots, 1);
  assert.ok(writes <= 77, "进度写入超过 77 次");
});

test("多批网址之间嵌套目录，中断后逐层恢复原序和父目录", async () => {
  const context = largeFixture();
  const { nodes } = context.homepage();
  nodes.sub = { id: "sub", title: "子目录", type: "folder", children: nodes.home.children.splice(33, 3), updatedAt: 1 };
  nodes.home.children.splice(33, 0, "sub");
  context.state.failCreateAfterInsertAt = 36;
  await assert.rejects(context.start(), /response lost/);
  assert.equal(context.storage.homepage_bookmark_transfer.pendingCreate.sourceId, "link_33");
  await createBookmarkTransfer(context.options).recover();
  const verifyTree = (parent, source) => {
    assert.deepEqual(
      parent.children.map((child) => child.title),
      source.children.map((id) => nodes[id].title),
    );
    parent.children.forEach((child, index) => {
      assert.equal(child.parentId, parent.id);
      const original = nodes[source.children[index]];
      if (original.type === "folder") verifyTree(child, original);
      else assert.equal(child.url, original.url);
    });
  };
  verifyTree(context.find("1").children.at(-1), nodes.home);
  assert.equal(context.state.creates, 72);
  assert.ok(context.homepage()._syncMeta.nodeTombstones.sub);
});

for (const action of ["改名", "删除", "复制"]) {
  test("批次中断后临时标记被" + action + "，不猜测相同网址、不删除来源", async () => {
    const context = largeFixture();
    context.state.failCreateAfterInsertAt = 17;
    await assert.rejects(context.start(), /response lost/);
    const links = context.find("1").children.at(-1).children;
    if (action === "改名") links.at(-1).title = "用户编辑";
    if (action === "删除") links.pop();
    if (action === "复制") links.push({ ...links.at(-1), id: "duplicate" });
    await assert.rejects(
      createBookmarkTransfer(context.options).recover(),
      action === "复制" ? /target_ambiguous/ : /creation_unconfirmed/,
    );
    assert.equal(context.state.creates, 17);
    assert.equal(context.homepage().nodes.home.children.length, 70);
    assert.equal(context.storage.homepage_bookmark_transfer.pendingCreate.sourceId, "link_15");
  });
}

for (const id of ["link_12", "link_31", "link_63", "link_69"]) {
  test("大目录进度写入失败，重启后从最后持久标记恢复 " + id, async () => {
    const context = largeFixture();
    const area = context.api.storage.local;
    const original = area.set;
    area.set = (values, callback) => {
      if (Object.keys(values).some((key) => key.endsWith("_" + id))) return Promise.reject(new Error("进度写入失败"));
      original(values, callback);
    };
    await assert.rejects(context.start(), /进度写入失败/);
    assert.equal(context.storage.homepage_bookmark_transfer.pendingCreate.sourceId, id);
    assert.equal(
      Object.keys(context.storage).filter((key) => key.includes("_progress_")).length,
      context.state.creates - 1,
    );
    assert.ok(context.homepage().nodes.home);
    area.set = original;
    await createBookmarkTransfer(context.options).recover();
    context.verify();
  });
}

test("主动保留副本时只统计本次移动的标记，原样保留改名和重复项", async () => {
  const context = largeFixture();
  context.state.failCreateAfterInsertAt = 17;
  await assert.rejects(context.start(), /response lost/);
  const links = context.find("1").children.at(-1).children;
  links[0].title = "用户改名";
  links.push({ ...links[1], id: "duplicate" }, { ...links[2], id: "other", title: "【首页移动:other:abc】其他任务" });
  const snapshot = structuredClone(links);
  const result = await createBookmarkTransfer(context.options).cancel();
  assert.equal(result.markerCount, 16);
  assert.deepEqual(links, snapshot);
  assert.equal(context.storage.homepage_bookmark_transfer, undefined);
  assert.equal(context.homepage().nodes.home.children.length, 70);
  assert.ok((await context.controller.exportRecovery()).includes("https://example.invalid/home"));
});

test("无法读取临时标记时仍可保留副本，报告未知且保留恢复档案", async () => {
  const context = largeFixture();
  context.state.failCreateAfterInsertAt = 2;
  await assert.rejects(context.start(), /response lost/);
  context.state.failRead = true;
  assert.equal((await context.controller.cancel()).markerCount, null);
  assert.equal(context.storage.homepage_bookmark_transfer, undefined);
  assert.ok((await context.controller.exportRecovery()).includes("https://example.invalid/home"));
});

test("移除临时标记时中断，已持久化的编号在重启后不得重复创建", async () => {
  const context = largeFixture();
  const original = context.api.bookmarks.update;
  context.api.bookmarks.update = (id, changes, callback) => {
    if (changes.title === "标题13") return Promise.reject(new Error("更新中断"));
    original(id, changes, callback);
  };
  await assert.rejects(context.start(), /更新中断/);
  assert.ok(context.homepage().nodes.home);
  context.api.bookmarks.update = original;
  await createBookmarkTransfer(context.options).recover();
  context.verify();
});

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
  const pendingId =
    storage[`homepage_bookmark_transfer_payload_${storage.homepage_bookmark_transfer.id}`].converted.node.id;
  state.failHomeSave = false;
  await controller.recover();
  assert.ok(homepage().nodes[pendingId]);
  assert.equal(find("native_folder"), undefined);
});

test("浏览器创建失败且结果无法确认时保留已创建目录和来源，不盲目重建", async () => {
  const { controller, state, find, homepage, options } = fixture();
  state.failCreateAt = 2;
  await assert.rejects(controller.move({ direction: "to_browser", id: "home", targetId: "1" }), /create failed/);
  assert.ok(homepage().nodes.home);
  assert.equal(find("1").children.filter((node) => node.title === "默认").length, 1);
  state.failCreateAt = 0;
  await assert.rejects(createBookmarkTransfer(options).recover(), /creation_unconfirmed/);
  // 创建没有可确认的编号或唯一标记时保留来源，由用户保留现有副本后重新移动。
  await controller.cancel();
  await controller.move({ direction: "to_browser", id: "home_link", targetId: "1" });
  assert.equal(homepage().nodes.home_link, undefined);
  assert.equal(find("1").children.filter((node) => node.title === "默认").length, 1);
});

test("创建成功但编号持久化前中断时重建控制器按唯一标记复用", async () => {
  const context = fixture();
  const set = context.api.storage.local.set;
  let writes = 0;
  context.api.storage.local.set = (values, callback) => {
    if (values.homepage_bookmark_transfer && ++writes === 3)
      return Promise.reject(new Error("interrupted before mapping"));
    return set(values, callback);
  };
  await assert.rejects(context.controller.move({ direction: "to_browser", id: "home", targetId: "1" }));
  assert.ok(context.storage.homepage_bookmark_transfer.pendingCreate);
  assert.equal(context.find("1").children.filter((node) => node.title.startsWith("【首页移动:")).length, 1);
  await createBookmarkTransfer(context.options).recover();
  assert.equal(context.find("1").children.filter((node) => node.title === "默认").length, 1);
  assert.equal(context.state.creates, 2, "仅各创建一次目录和网址");
});

test("本程序来源在等待删除期间被移到其它目录时保留用户移动", async () => {
  const { controller, state, homepage, storage } = fixture();
  state.beforeSave = async (data) => {
    data.groups[0].nodes.push("home_link");
    data.nodes.home.children = [];
  };
  await assert.rejects(controller.move({ direction: "to_browser", id: "home_link", targetId: "1" }), /source_changed/);
  assert.ok(homepage().nodes.home_link);
  assert.ok(homepage().groups[0].nodes.includes("home_link"));
  assert.ok(storage.homepage_bookmark_transfer);
});

test("恢复材料写入失败时不清除待办，不报告成功", async () => {
  const { controller, api, storage, state } = fixture();
  const set = api.storage.local.set;
  api.storage.local.set = (values, callback) => {
    if (values.homepage_bookmark_transfer_last_completed) return Promise.reject(new Error("archive unavailable"));
    return set(values, callback);
  };
  await assert.rejects(controller.move({ direction: "to_browser", id: "home", targetId: "1" }), /archive unavailable/);
  assert.ok(storage.homepage_bookmark_transfer);
  assert.equal(state.changes, 0);
  api.storage.local.set = set;
  await controller.recover();
  assert.equal(state.changes, 1);
});

test("浏览器目标创建成功但响应丢失时恢复识别唯一临时标记，不重复创建", async () => {
  const context = fixture();
  const { controller, state, find, homepage } = context;
  state.failCreateAfterInsertAt = 1;
  await assert.rejects(controller.move({ direction: "to_browser", id: "home", targetId: "1" }), /create response lost/);
  assert.ok(homepage().nodes.home, "未确认目标前保留主页来源");
  assert.equal(find("1").children.filter((node) => node.title.startsWith("【首页移动:")).length, 1);

  state.failCreateAfterInsertAt = 0;
  await createBookmarkTransfer(context.options).recover();
  assert.equal(find("1").children.filter((node) => node.title === "默认").length, 1);
  assert.equal(find("1").children.filter((node) => node.title.startsWith("【首页移动:")).length, 0);
  assert.equal(homepage().nodes.home, undefined);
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
  assert.equal(state.listenerRemoves, 1);
  state.failRemove = false;
  await controller.recover();
  assert.equal(state.listenerAdds, 2);
  assert.equal(state.listenerRemoves, 2);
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

test("目录创建后移动记录写入失败时来源与标记目录保留，重试检测并发内容", async () => {
  const context = fixture();
  const originalSet = context.api.storage.local.set;
  let journalWrites = 0;
  context.api.storage.local.set = (values, callback) => {
    if (values.homepage_bookmark_transfer) journalWrites++;
    if (journalWrites === 3) {
      const created = context.find("1").children.find((node) => node.title.startsWith("【首页移动:"));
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
  assert.ok(context.storage.homepage_bookmark_transfer);
  await assert.rejects(createBookmarkTransfer(context.options).recover(), /target_changed/);
  assert.ok(context.homepage().nodes.home, "发现目标被并发修改后保留原始主页来源");
});

test("首页来源移除后浏览器目标被删时不报告成功，关闭普通备份仍有恢复文件", async () => {
  const { controller, state, find, homepage, storage } = fixture();
  homepage().settings.maxBackups = 0;
  state.afterSave = async () => {
    find("1").children = find("1").children.filter((node) => node.title !== "默认");
  };
  await assert.rejects(controller.move({ direction: "to_browser", id: "home", targetId: "1" }));
  assert.ok(storage.homepage_bookmark_transfer, "最终核验失败保留恢复记录");
  assert.equal(state.changes, 0, "未通过最终核验不能报告完成");
  assert.equal(homepage().backups.length, 0);
  const html = await controller.exportRecovery();
  assert.ok(html.includes("https://example.invalid/home"));
  const restored = parseNetscapeBookmarksHtml(html);
  assert.ok(JSON.stringify(restored).includes("https://example.invalid/home"));
  await controller.cancel();
  assert.equal(storage.homepage_bookmark_transfer, undefined);
  assert.ok(Object.keys(storage).some((key) => key.startsWith("homepage_bookmark_transfer_recovery_")));
  assert.ok((await controller.exportRecovery()).includes("https://example.invalid/home"));
});

test("浏览器来源最终移除期间首页目标被删时保留恢复材料并拒绝成功", async () => {
  const { controller, state, homepage, storage, find } = fixture();
  homepage().settings.maxBackups = 0;
  state.beforeRemove = (id) => {
    if (id !== "native_folder") return;
    const target = Object.values(homepage().nodes).find((node) => node.title === "大模型");
    delete homepage().nodes[target.id];
    homepage().nodes.home.children = [];
  };
  await assert.rejects(controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }));
  assert.equal(find("native_folder"), undefined);
  assert.ok(storage.homepage_bookmark_transfer);
  assert.equal(state.changes, 0);
  assert.ok((await controller.exportRecovery()).includes("https://example.invalid/native"));
});

test("浏览器来源移除前发生内容变更时保留新内容和原始目标", async () => {
  const { controller, state, find, homepage, storage } = fixture();
  state.afterSave = async () => {
    find("native_link").url = "https://example.invalid/edited";
  };
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /source_changed/,
  );
  assert.equal(find("native_link").url, "https://example.invalid/edited");
  assert.ok(Object.values(homepage().nodes).some((node) => node.url === "https://example.invalid/native"));
  assert.ok(storage.homepage_bookmark_transfer);
});

test("浏览器最终删除与编辑交错时记录删除事件里的新内容，重启后仍能导出", async () => {
  const context = fixture();
  const { controller, state, find, storage } = context;
  state.beforeRemove = (id) => {
    if (id === "native_link") find(id).url = "https://example.invalid/edited-at-remove";
  };
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /source_changed/,
  );
  assert.equal(storage.homepage_bookmark_transfer.changedSources[0].url, "https://example.invalid/edited-at-remove");
  const rebuilt = createBookmarkTransfer(context.options);
  await assert.rejects(rebuilt.recover(), /source_changed/);
  const html = await rebuilt.exportRecovery();
  assert.ok(html.includes("https://example.invalid/edited-at-remove"));
  assert.ok(html.includes("https://example.invalid/native"));
  assert.equal(state.changes, 0);
});

test("移除子节点期间来源父目录被改名时保留父目录并提示核对", async () => {
  const { controller, state, find, storage } = fixture();
  state.beforeRemove = (id) => {
    if (id !== "native_nested") return;
    const node = find("native_folder");
    node.title = "用户改名的来源";
  };
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /source_changed/,
  );
  assert.equal(find("native_folder").title, "用户改名的来源");
  assert.ok(storage.homepage_bookmark_transfer);
});

test("已删除却收到接口错误时仍核对迟到回执，归档最后一次编辑并停止重试", async () => {
  const { controller, state, api, find, storage, options } = fixture();
  const remove = api.bookmarks.remove;
  state.beforeRemove = (id) => {
    find(id).url = "https://example.invalid/last-edit";
  };
  state.sendReceipt = (emit) => setImmediate(emit);
  api.bookmarks.remove = (id) => {
    remove(id, () => {});
    return Promise.reject(new Error("remove response lost"));
  };
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_link", targetId: "home" }),
    /source_changed/,
  );
  assert.equal(find("native_link"), undefined);
  assert.equal(state.listenerRemoves, 1);
  assert.equal(storage.homepage_bookmark_transfer.changedSources[0].url, "https://example.invalid/last-edit");
  const rebuilt = createBookmarkTransfer(options);
  await assert.rejects(rebuilt.recover(), /source_changed/);
  const html = await rebuilt.exportRecovery();
  assert.ok(html.includes("https://example.invalid/last-edit"));
  assert.ok(html.includes("https://example.invalid/native"));
});

test("最近一次成功移动的独立恢复文件在普通备份关闭时仍可导出", async () => {
  const { controller, homepage, storage } = fixture();
  homepage().settings.maxBackups = 0;
  await controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" });
  assert.equal(homepage().backups.length, 0);
  assert.ok(storage.homepage_bookmark_transfer_last_completed);
  assert.ok((await controller.exportRecovery()).includes("https://example.invalid/native"));
});

test("首页目标被移出指定目录时不能删除浏览器来源", async () => {
  const { controller, state, find, homepage } = fixture();
  state.afterSave = async (data) => {
    data.groups[0].nodes.push(...data.nodes.home.children);
    data.nodes.home.children = [];
  };
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /target_changed/,
  );
  assert.ok(find("native_folder"));
  assert.ok(Object.values(homepage().nodes).some((node) => node.title === "大模型"));
});

test("两个控制器同时恢复仅完成一次，第二次明确跳过且不重复建目标", async () => {
  const context = fixture();
  context.state.failHomeSave = true;
  await assert.rejects(context.controller.move({ direction: "to_browser", id: "home", targetId: "1" }));
  context.state.failHomeSave = false;
  const results = await Promise.all([
    createBookmarkTransfer(context.options).recover(),
    createBookmarkTransfer(context.options).recover(),
  ]);
  assert.equal(results.filter((result) => result.skipped).length, 1);
  assert.equal(context.state.changes, 1);
  assert.equal(context.find("1").children.filter((node) => node.title === "默认").length, 1);
});

test("没有待办时恢复明确返回跳过", async () => {
  const { controller, state } = fixture();
  assert.deepEqual(await controller.recover(), { ok: true, skipped: true });
  assert.equal(state.changes, 0);
});

test("用户有意保存的相同网址按各自编号保留，创建恢复不按网址合并", async () => {
  const { controller, homepage, find } = fixture();
  homepage().nodes.same = { ...homepage().nodes.home_link, id: "same" };
  homepage().nodes.home.children.push("same");
  await controller.move({ direction: "to_browser", id: "home", targetId: "1" });
  const target = find("1").children.find((node) => node.title === "默认");
  assert.equal(target.children.length, 2);
  assert.equal(target.children[0].url, target.children[1].url);
  assert.notEqual(target.children[0].id, target.children[1].id);
});

test("权限中途撤销时保留未完成记录，恢复权限后可继续", async () => {
  const { controller, state, homepage, storage, find } = fixture();
  state.afterSave = async () => {
    state.failRead = true;
  };
  await assert.rejects(controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }));
  assert.ok(storage.homepage_bookmark_transfer);
  assert.ok(find("native_folder"));
  assert.ok(Object.values(homepage().nodes).some((node) => node.title === "大模型"));
  state.failRead = false;
  state.afterSave = null;
  await controller.recover();
  assert.equal(find("native_folder"), undefined);
});

test("移回千条只绑定和解绑一次监听，从末尾逐项核对，首页保留原序", async () => {
  const { controller, state, find, homepage, api } = fixture();
  const children = Array.from({ length: 1000 }, (_, index) => ({
    id: `large_${index}`,
    parentId: "native_folder",
    title: `网址${index}`,
    url: `https://example.invalid/${index}`,
  }));
  find("native_folder").children = children;
  // 通过观察剩余库的编号读取次数，区分一次读取整树和一次遍历整树。
  let visits = 0;
  const readTree = api.bookmarks.getTree;
  api.bookmarks.getTree = (callback) =>
    readTree((tree) => {
      tree[0].children.push({
        get id() {
          visits++;
          return "other";
        },
      });
      callback(tree);
    });
  await controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" });
  assert.equal(state.treeReads, 1);
  assert.equal(visits, 1);
  assert.equal(state.itemReads, 1002);
  assert.equal(state.listenerAdds, 1);
  assert.equal(state.listenerRemoves, 1);
  assert.deepEqual(state.removals, [...children.map((node) => node.id).reverse(), "native_folder"]);
  const data = homepage();
  const folder = Object.values(data.nodes).find((node) => node.title === "大模型");
  assert.deepEqual(
    folder.children.map((id) => data.nodes[id].url),
    children.map((node) => node.url),
  );
});

test("删除响应之后才收到回执时等待当前编号，忽略无关和重复事件", async () => {
  const { controller, state } = fixture();
  const confirmed = [];
  state.beforeRemove = () => assert.equal(confirmed.length, state.removals.length);
  state.sendReceipt = (emit, id) => {
    emit("unrelated", null);
    setImmediate(() => {
      confirmed.push(id);
      emit();
      emit(id, null);
    });
  };
  await controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" });
  assert.deepEqual(confirmed, state.removals);
  assert.equal(state.listenerRemoves, 1);
});

test("删除回执超时后释放监听并保留待办，重建控制器只移除剩余节点", async () => {
  const { controller, state, storage, options, homepage } = fixture();
  state.sendReceipt = (emit) => emit("unrelated");
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /removal_verification_unavailable/,
  );
  assert.equal(state.listenerRemoves, 1);
  assert.equal(state.removals.length, 1);
  assert.equal(state.changes, 0);
  assert.ok(storage.homepage_bookmark_transfer.sourceRemovalStarted);
  state.sendReceipt = null;
  await createBookmarkTransfer(options).recover();
  assert.equal(state.listenerRemoves, 2);
  assert.equal(new Set(state.removals).size, 3);
  assert.equal(state.removals.length, 3);
  assert.equal(storage.homepage_bookmark_transfer, undefined);
  assert.equal(Object.values(homepage().nodes).filter((node) => node.title === "大模型").length, 1);
});

test("无法解绑删除回执时不发起删除", async () => {
  const { controller, api, state, find } = fixture();
  delete api.bookmarks.onRemoved.removeListener;
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /removal_verification_unavailable/,
  );
  assert.equal(state.listenerAdds, 0);
  assert.ok(find("native_link"));
});

test("移除子项期间新增书签时保留非空目录和待办", async () => {
  const { controller, state, storage, find } = fixture();
  state.beforeRemove = (id) => {
    if (id === "native_link")
      find("native_folder").children.push({
        id: "added",
        parentId: "native_folder",
        title: "临时添加",
        url: "https://example.invalid/new",
      });
  };
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /source_changed/,
  );
  assert.ok(find("added"));
  assert.ok(storage.homepage_bookmark_transfer);
  assert.equal(state.listenerRemoves, 1);
});

test("中断时移到其他目录的来源仍能在最后一次整树核验中发现", async () => {
  const { controller, state, options, storage, find } = fixture();
  state.failRemove = true;
  await assert.rejects(
    controller.move({ direction: "to_homepage", id: "native_folder", targetId: "home" }),
    /remove failed/,
  );
  state.failRemove = false;
  const [moved] = find("native_folder").children.splice(0, 1);
  moved.parentId = "1";
  find("1").children.push(moved);
  await assert.rejects(createBookmarkTransfer(options).recover(), /source_changed/);
  assert.equal(find(moved.id).parentId, "1");
  assert.equal(state.treeReads, 1);
  assert.equal(state.changes, 0);
  assert.ok(storage.homepage_bookmark_transfer);
});

test("两种跨区移动通过实际存储合并入口保存位置和墓碑", async () => {
  const previousApi = globalThis.chrome;
  try {
    for (const direction of ["to_homepage", "to_browser"]) {
      const context = fixture();
      context.storage.homepage_data = structuredClone(context.homepage());
      globalThis.chrome = context.api;
      const controller = createBookmarkTransfer({
        ...context.options,
        loadHomepage: loadDataFromArea,
        saveHomepage: saveData,
      });
      const result = await controller.move({
        direction,
        id: direction === "to_homepage" ? "native_folder" : "home",
        targetId: direction === "to_homepage" ? "home" : "1",
      });
      assert.equal(result.ok, true);
      const data = await loadDataFromArea();
      if (direction === "to_browser") {
        assert.equal(data.nodes.home, undefined);
        assert.ok(data._syncMeta.nodeTombstones.home_link);
      } else {
        assert.equal(context.find("native_folder"), undefined);
        assert.ok(Object.values(data.nodes).some((node) => node.url === "https://example.invalid/native"));
      }
      assert.equal(context.storage.homepage_bookmark_transfer, undefined);
    }
  } finally {
    globalThis.chrome = previousApi;
  }
});

test("实际存储保存删除来源期间目标消失时保留原始恢复内容", async () => {
  const previousApi = globalThis.chrome;
  const context = fixture();
  context.homepage().settings.maxBackups = 0;
  context.storage.homepage_data = structuredClone(context.homepage());
  globalThis.chrome = context.api;
  const set = context.api.storage.local.set;
  context.api.storage.local.set = (values, callback) => {
    if (values.homepage_data && !values.homepage_data.nodes.home) {
      context.find("1").children = context.find("1").children.filter((node) => node.title !== "默认");
    }
    set(values, callback);
  };
  try {
    const controller = createBookmarkTransfer({
      ...context.options,
      loadHomepage: loadDataFromArea,
      saveHomepage: saveData,
    });
    await assert.rejects(controller.move({ direction: "to_browser", id: "home", targetId: "1" }));
    assert.ok(context.storage.homepage_bookmark_transfer);
    assert.ok((await controller.exportRecovery()).includes("https://example.invalid/home"));
    assert.equal(context.state.changes, 0);
  } finally {
    globalThis.chrome = previousApi;
  }
});
