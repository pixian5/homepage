import { createBackupSnapshot, defaultData, loadData } from "/src/js/storage.js";

// 加载完整产品页面，记录首批可交互与全部卡片创建，并验证搜索在真实重绘后保持。
const count = Number(new URL(location.href).searchParams.get("count")) || 1000;
const fixture = defaultData();
Object.assign(fixture.settings, {
  syncEnabled: false,
  iconFetch: false,
  iconThirdPartyFallback: false,
  iconRetryHour: -1,
  language: "zh-CN",
  backgroundType: "color",
  maxBackups: 30,
});
for (let index = 0; index < count; index++) {
  const id = "app_probe_" + index;
  fixture.nodes[id] = {
    id,
    type: "item",
    title: index === 0 ? "独有关键字Needle" : "书签 " + index,
    url: "https://test.invalid/" + index,
    iconType: "color",
    updatedAt: 1,
  };
  fixture.groups[0].nodes.push(id);
}
const smallBackup = structuredClone(fixture);
smallBackup.groups[0].nodes = smallBackup.groups[0].nodes.slice(0, 20);
smallBackup.nodes = Object.fromEntries(smallBackup.groups[0].nodes.map((id) => [id, smallBackup.nodes[id]]));
fixture.backups = Array.from({ length: 30 }, () => createBackupSnapshot(smallBackup));
localStorage.setItem("homepage_data", JSON.stringify(fixture));
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("整页验收等待超时 " + label);
};
const check = (value, message) => {
  if (!value) throw new Error(message);
};
try {
  const startedAt = performance.now();
  await import("/src/js/app.js");
  const grid = document.getElementById("grid");
  await waitFor(
    () => document.documentElement.dataset.homepageReady === "true" && grid.children.length >= Math.min(192, count),
    "首批可操作",
  );
  const firstInteractiveMs = Math.round(performance.now() - startedAt);
  await waitFor(() => grid.dataset.renderedCount === String(count), "完整卡片创建");
  const fullRenderMs = Math.round(performance.now() - startedAt);
  grid.scrollTop = grid.scrollHeight;
  await new Promise((resolve) => setTimeout(resolve, 80));
  grid.scrollTop = 0;
  const input = document.getElementById("topSearch");
  input.value = "Needle";
  const searchStarted = performance.now();
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(() => grid.dataset.renderedCount === "1", "搜索过滤");
  const searchMs = Math.round(performance.now() - searchStarted);
  window.dispatchEvent(new Event("resize"));
  await new Promise((resolve) => setTimeout(resolve, 120));
  check(input.value === "Needle" && grid.children.length === 1, "重绘搜索状态丢失");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => grid.dataset.renderedCount === String(count), "恢复全部");
  document.getElementById("btnBatchDelete").click();
  document.getElementById("btnSelectAll").click();
  check(grid.querySelectorAll(".selected").length === count, "批量全选未覆盖全部卡片");
  document.getElementById("btnBatchDelete").click();
  await waitFor(async () => Object.keys((await loadData()).nodes).length === 0, "批量删除保存");
  const undo = [...document.querySelectorAll("#toastContainer button")].find((button) => button.textContent === "撤销");
  check(undo, "撤销入口缺失");
  undo.click();
  await waitFor(async () => Object.keys((await loadData()).nodes).length === count, "撤销与自动备份保存");
  const report = {
    count,
    firstInteractiveMs,
    fullRenderMs,
    searchMs,
    backups: (await loadData()).backups.length,
    heapBytes: performance.memory?.usedJSHeapSize ?? null,
  };
  parent.postMessage({ kind: "app-probe", report }, location.origin);
} catch (error) {
  parent.postMessage({ kind: "app-probe", error: error.stack || String(error) }, location.origin);
}
