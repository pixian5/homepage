import assert from "node:assert/strict";
import { it } from "node:test";
import { markNodeDeleted, moveNodeToFolder } from "../src/js/data-utils.js";
import { rebaseHomepageChanges } from "../src/js/local-data-merge.js";
import { defaultData } from "../src/js/storage.js";
import { collectPlacementSnapshot, stampChangedPlacementClock } from "../src/js/sync_projection.js";

// 固定种子与操作序列随断言输出，随机并发失败可直接重放。
for (const seed of [17, 83, 271, 977]) {
  it(`三页随机编辑移动与删除在所有提交顺序保持结构完整，种子 ${seed}`, () => {
    let state = seed;
    const random = (max) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };
    const base = defaultData();
    base.lastUpdated = 1;
    base.groups[0].updatedAt = 1;
    for (const id of ["fa", "fb", "fc"]) {
      base.nodes[id] = { id, type: "folder", title: id, children: [], updatedAt: 1 };
      base.groups[0].nodes.push(id);
    }
    for (let i = 0; i < 12; i++) {
      const id = "item_" + i;
      base.nodes[id] = { id, type: "item", title: id, url: "https://test.invalid/" + id, updatedAt: 1 };
      base.groups[0].nodes.push(id);
    }
    const operations = [];
    const pages = [0, 1, 2].map((page) => {
      const data = structuredClone(base);
      for (let round = 0; round < 12; round++) {
        const id = "item_" + random(12);
        const folder = ["fa", "fb", "fc"][random(3)];
        const before = collectPlacementSnapshot(data);
        moveNodeToFolder(data, id, folder);
        stampChangedPlacementClock(data, before, { deviceId: "dev_" + page, now: 100 + page * 20 + round });
        operations.push({ page, id, folder });
      }
      if (page === 1) {
        markNodeDeleted(data, "item_0", 500);
        for (const group of data.groups) group.nodes = group.nodes.filter((id) => id !== "item_0");
        for (const node of Object.values(data.nodes))
          if (node.type === "folder") node.children = node.children.filter((id) => id !== "item_0");
      }
      data.nodes["item_" + (page + 1)].title = "page title " + page;
      return data;
    });
    for (const order of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      let disk = structuredClone(base);
      for (const index of order) disk = rebaseHomepageChanges(base, pages[index], disk);
      const context = JSON.stringify({ seed, order, operations });
      assert.equal(disk.nodes.item_0, undefined, context);
      const counts = new Map();
      const visit = (id, ancestors = new Set()) => {
        assert.ok(!ancestors.has(id), "文件夹环 " + context);
        assert.ok(disk.nodes[id], "引用缺失 " + context);
        counts.set(id, (counts.get(id) || 0) + 1);
        if (disk.nodes[id].type === "folder")
          for (const child of disk.nodes[id].children) visit(child, new Set([...ancestors, id]));
      };
      for (const group of disk.groups) for (const id of group.nodes) visit(id);
      for (const id of Object.keys(disk.nodes)) assert.equal(counts.get(id), 1, "唯一归属 " + id + " " + context);
      assert.deepEqual(rebaseHomepageChanges(disk, disk, disk), disk, "重复合并稳定 " + context);
    }
  });
}
