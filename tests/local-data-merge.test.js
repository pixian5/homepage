import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { markNodeDeleted, moveNodeToFolder } from "../src/js/data-utils.js";
import { rebaseHomepageChanges } from "../src/js/local-data-merge.js";
import { defaultData, loadData, loadDataFromArea, saveData } from "../src/js/storage.js";
import { mergeHomepage } from "../src/js/sync_merge.js";
import { collectPlacementSnapshot, stampChangedPlacementClock, toSyncDocument } from "../src/js/sync_projection.js";

const originalChrome = globalThis.chrome;
afterEach(() => {
  globalThis.chrome = originalChrome;
});

function fixture() {
  const initial = defaultData();
  initial.nodes.a = {
    id: "a",
    type: "item",
    title: "A",
    url: "https://a.test",
    iconType: "upload",
    iconData: "data:image/png;base64,abc",
  };
  initial.groups[0].nodes = ["a"];
  return initial;
}

function mockStorage(initial = fixture()) {
  let disk = structuredClone(initial);
  let failWrite = false;
  let duringWrite = null;
  globalThis.chrome = {
    runtime: {},
    storage: {
      local: {
        get(_key, callback) {
          callback({ homepage_data: structuredClone(disk) });
        },
        async set(values, callback) {
          // 实际浏览器在调用时序列化，延迟完成模拟其它操作插入写入等待期。
          const saved = structuredClone(values.homepage_data);
          await duringWrite?.();
          if (failWrite) throw new Error("write_failed");
          disk = saved;
          callback();
        },
      },
    },
  };
  return {
    read: () => structuredClone(disk),
    setDisk: (value) => {
      disk = structuredClone(value);
    },
    fail: () => {
      failWrite = true;
    },
    duringWrite: (fn) => {
      duringWrite = fn;
    },
  };
}

function add(data, id) {
  data.nodes[id] = { id, type: "item", title: id, url: `https://${id}.test` };
  data.groups[0].nodes.push(id);
}

function moveFixture() {
  const data = fixture();
  // 所有夹具时钟早于测试移动，避免当前系统时间覆盖合成的位置时钟。
  data.lastUpdated = 1;
  data.groups[0].updatedAt = 1;
  data.nodes.a.updatedAt = 1;
  data.nodes.fa = { id: "fa", type: "folder", title: "A", children: [], updatedAt: 1 };
  data.nodes.fb = { id: "fb", type: "folder", title: "B", children: [], updatedAt: 1 };
  data.groups[0].nodes.push("fa", "fb");
  return data;
}

for (const order of [
  ["a", "b"],
  ["b", "a"],
]) {
  it(`两页移动同一书签时按位置时钟唯一归属，提交顺序 ${order.join("-")}`, async () => {
    const store = mockStorage(moveFixture());
    const pages = { a: await loadDataFromArea(), b: await loadDataFromArea() };
    for (const [name, target, now] of [
      ["a", "fa", 100],
      ["b", "fb", 200],
    ]) {
      const baseline = collectPlacementSnapshot(pages[name]);
      moveNodeToFolder(pages[name], "a", target);
      stampChangedPlacementClock(pages[name], baseline, { deviceId: "dev_" + name, now });
    }
    assert.deepEqual(await Promise.all(order.map((name) => saveData(pages[name]))), [null, null]);
    const saved = store.read();
    assert.deepEqual(saved.nodes.fa.children, []);
    assert.deepEqual(saved.nodes.fb.children, ["a"]);
    assert.equal(saved.nodes.a.iconData, "data:image/png;base64,abc");
    const doc = toSyncDocument(saved, { deviceId: "dev_test", docId: "doc_move", revision: 1, writtenAt: 300 });
    assert.equal(doc.placements.filter((entry) => entry.nodeId === "a").length, 1);
    const remote = mergeHomepage(moveFixture(), doc, { deviceId: "dev_peer", now: 400 });
    assert.equal(remote.ok, true);
    assert.deepEqual(remote.state.nodes.fb.children, ["a"]);
  });
}

it("同毫秒同设备移动同书签时按目标位置稳定裁决", () => {
  const base = moveFixture();
  const a = structuredClone(base);
  const b = structuredClone(base);
  for (const [data, folder] of [
    [a, "fa"],
    [b, "fb"],
  ]) {
    moveNodeToFolder(data, "a", folder);
    stampChangedPlacementClock(data, collectPlacementSnapshot(base), { deviceId: "dev_same", now: 100 });
  }
  const forward = rebaseHomepageChanges(base, a, b);
  const reverse = rebaseHomepageChanges(base, b, a);
  assert.deepEqual(forward.nodes.fa.children, []);
  assert.deepEqual(forward.nodes.fb.children, ["a"]);
  assert.deepEqual(reverse.nodes.fb.children, ["a"]);
});

it("并发互移文件夹形成环时稳定恢复根归属", () => {
  const base = moveFixture();
  const a = structuredClone(base);
  const b = structuredClone(base);
  moveNodeToFolder(a, "fa", "fb");
  moveNodeToFolder(b, "fb", "fa");
  stampChangedPlacementClock(a, collectPlacementSnapshot(base), { deviceId: "dev_a", now: 100 });
  stampChangedPlacementClock(b, collectPlacementSnapshot(base), { deviceId: "dev_b", now: 200 });
  const merged = rebaseHomepageChanges(base, a, b);
  assert.ok(merged.groups[0].nodes.includes("fa"));
  assert.deepEqual(merged.nodes.fa.children, ["fb"]);
  assert.deepEqual(merged.nodes.fb.children, []);
});

it("目标文件夹已由另一页面删除时将存活书签保留在根目录", () => {
  const base = moveFixture();
  const a = structuredClone(base);
  const b = structuredClone(base);
  moveNodeToFolder(a, "a", "fa");
  stampChangedPlacementClock(a, collectPlacementSnapshot(base), { deviceId: "dev_a", now: 100 });
  markNodeDeleted(b, "fa", 200);
  b.groups[0].nodes = b.groups[0].nodes.filter((id) => id !== "fa");
  const merged = rebaseHomepageChanges(base, a, b);
  assert.ok(merged.groups[0].nodes.includes("a"));
  assert.ok(merged.nodes.a);
});

it("系统时间回拨与接收未来位置后再次移动仍保存最新归属", async () => {
  const initial = moveFixture();
  const store = mockStorage(initial);
  const data = await loadDataFromArea();
  const baseline = collectPlacementSnapshot(data);
  moveNodeToFolder(data, "a", "fa");
  stampChangedPlacementClock(data, baseline, { deviceId: "dev_a", now: 9000 });
  const remote = toSyncDocument(data, { deviceId: "dev_a", docId: "doc_clock", writtenAt: 9000 });
  await saveData(data);
  let previousAt = data._syncMeta.placementClock.a.updatedAt;
  for (const target of ["fb", "fa", "fb"]) {
    const before = collectPlacementSnapshot(data);
    moveNodeToFolder(data, "a", target);
    stampChangedPlacementClock(data, before, { deviceId: "dev_a", now: 1000 });
    assert.ok(data._syncMeta.placementClock.a.updatedAt > previousAt);
    previousAt = data._syncMeta.placementClock.a.updatedAt;
    assert.equal(await saveData(data), null);
    assert.deepEqual(store.read().nodes[target].children, ["a"]);
  }
  const merged = mergeHomepage(data, remote, { deviceId: "dev_a", now: 1000 });
  assert.equal(merged.state._syncMeta.placementClock.a.parentId, "fb");
});

it("纯字段编辑快速路径保留位置时钟且结果与输入相互独立", () => {
  const base = moveFixture();
  stampChangedPlacementClock(base, {}, { deviceId: "dev_a", now: 50 });
  const local = structuredClone(base);
  const disk = structuredClone(base);
  local.nodes.a.title = "本页标题";
  disk.settings.language = "fr";
  const merged = rebaseHomepageChanges(base, local, disk);
  assert.equal(merged.nodes.a.title, "本页标题");
  assert.equal(merged.settings.language, "fr");
  assert.deepEqual(merged._syncMeta.placementClock, base._syncMeta.placementClock);
  merged.groups[0].nodes.push("synthetic");
  assert.equal(base.groups[0].nodes.includes("synthetic"), false);
});

it("旧数据含重复归属时字段编辑仍执行结构修复", () => {
  const base = moveFixture();
  base.nodes.fa.children = ["a"];
  const local = structuredClone(base);
  local.nodes.a.title = "修改标题";
  const merged = rebaseHomepageChanges(base, local, structuredClone(base));
  assert.deepEqual(merged.groups[0].nodes, ["a", "fa", "fb"]);
  assert.deepEqual(merged.nodes.fa.children, []);
});

it("抑制窗口内 A、B、A 连续写入保留两页新增，上传图标和长标题无损", async () => {
  const store = mockStorage();
  const a = await loadData();
  add(a, "a1");
  assert.equal(await saveData(a), null);
  const b = await loadData();
  add(b, "b1");
  assert.equal(await saveData(b), null);
  add(a, "a2");
  a.nodes.a.title = "长标题".repeat(120);
  assert.equal(await saveData(a), null);
  const saved = store.read();
  assert.deepEqual(new Set(saved.groups[0].nodes), new Set(["a", "a1", "b1", "a2"]));
  assert.equal(saved.nodes.a.iconData, "data:image/png;base64,abc");
  assert.equal(saved.nodes.a.title, "长标题".repeat(120));
  assert.equal(a.lastUpdated, saved.lastUpdated);
});

it("同一基线同时提交的两份副本串行合并，互不覆盖", async () => {
  const store = mockStorage();
  const a = await loadDataFromArea();
  const b = await loadDataFromArea();
  add(a, "a1");
  add(b, "b1");
  assert.deepEqual(await Promise.all([saveData(a), saveData(b)]), [null, null]);
  assert.deepEqual(new Set(store.read().groups[0].nodes), new Set(["a", "a1", "b1"]));
});

it("同一对象排队保存时使用最新完成的读取基线", async () => {
  const store = mockStorage();
  const data = await loadDataFromArea();
  let finishFirst;
  const firstWrite = new Promise((resolve) => {
    finishFirst = resolve;
  });
  let enteredFirst;
  const firstEntered = new Promise((resolve) => {
    enteredFirst = resolve;
  });
  let writes = 0;
  store.duringWrite(async () => {
    if (++writes === 1) {
      enteredFirst();
      await firstWrite;
    }
  });
  data.nodes.a.title = "第一次保存";
  const first = saveData(data);
  await firstEntered;
  data.nodes.a.title = "A";
  const second = saveData(data);
  finishFirst();
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
  assert.equal(store.read().nodes.a.title, "A");
});

it("删除节点不能被另一页的旧列表复活，且两页删除的墓碑都保留", async () => {
  const initial = fixture();
  add(initial, "b");
  add(initial, "c");
  const store = mockStorage(initial);
  const a = await loadData();
  const b = await loadData();
  markNodeDeleted(b, "a");
  b.groups[0].nodes = ["b", "c"];
  await saveData(b);
  markNodeDeleted(a, "b");
  a.groups[0].nodes = ["a", "c"];
  await saveData(a);
  assert.deepEqual(store.read().groups[0].nodes, ["c"]);
  assert.deepEqual(Object.keys(store.read().nodes), ["c"]);
  assert.deepEqual(new Set(Object.keys(store.read()._syncMeta.nodeTombstones)), new Set(["a", "b"]));
});

it("设置不同字段并发编辑、重排与插入并发时保留各自改动", () => {
  const base = fixture();
  add(base, "b");
  add(base, "c");
  const local = structuredClone(base);
  const disk = structuredClone(base);
  local.settings.language = "fr";
  local.groups[0].nodes = ["c", "a", "b"];
  disk.settings.backgroundCustom = "data:image/png;base64,custom";
  disk.settings.syncServerToken = "synthetic-test-token";
  add(disk, "d");
  const result = rebaseHomepageChanges(base, local, disk);
  assert.equal(result.settings.language, "fr");
  assert.equal(result.settings.backgroundCustom, disk.settings.backgroundCustom);
  assert.equal(result.settings.syncServerToken, disk.settings.syncServerToken);
  assert.deepEqual(result.groups[0].nodes, ["c", "d", "a", "b"], "磁盘新增项仍跟随其原来的前置锚点 c");
  assert.deepEqual(base.groups[0].nodes, ["a", "b", "c"], "输入基线不可修改");
});

it("写盘等待期间的新编辑仍留在内存，下次保存能提交", async () => {
  const store = mockStorage();
  const data = await loadData();
  data.nodes.a.title = "第一次";
  store.duringWrite(() => {
    data.nodes.a.title = "第二次";
  });
  await saveData(data);
  assert.equal(store.read().nodes.a.title, "第一次");
  assert.equal(data.nodes.a.title, "第二次");
  store.duringWrite(null);
  await saveData(data);
  assert.equal(store.read().nodes.a.title, "第二次");
});

it("保存失败不修改基线；整库被其它页面清除后禁止旧副本写回", async () => {
  const store = mockStorage();
  const data = await loadData();
  const before = data.lastUpdated;
  add(data, "a1");
  store.fail();
  assert.equal(await saveData(data), "write_failed");
  assert.equal(data.lastUpdated, before);
  assert.equal(store.read().nodes.a1, undefined);
  store.setDisk(null);
  assert.equal(await saveData(data), "storage_conflict");
});
