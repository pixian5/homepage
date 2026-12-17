import { createBackupSnapshot, defaultData, loadData } from "/src/js/storage.js";

const progress = (label) =>
  parent.postMessage({ kind: "web-storage-progress", label: `整页: ${label}` }, location.origin);
try {
  // 加载完整产品页面，记录首批可交互与全部卡片创建，并验证搜索在真实重绘后保持。
  const count = Number(new URL(location.href).searchParams.get("count")) || 1000;
  const phaseKey = `backup-probe-${count}`;
  const savedPhase = JSON.parse(sessionStorage.getItem(phaseKey) || "null");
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
  if (!savedPhase) localStorage.setItem("homepage_data", JSON.stringify(fixture));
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
  progress(`${count} 条，阶段 ${savedPhase?.phase || "首次启动"}`);
  if (savedPhase) {
    await import("/src/js/app.js");
    await waitFor(() => document.documentElement.dataset.homepageReady === "true", "重开完整程序");
    const restored = await loadData();
    if (savedPhase.phase === "saved") {
      progress(`${count} 条，重开核对与恢复历史备份`);
      check(Object.keys(restored.nodes).length === count, "重开主数据数量变化");
      check(
        restored.groups[0].nodes.every((id, index) => id === `app_probe_${index}`),
        "重开顺序变化",
      );
      check(restored.backups.length === 30, "独立存储未保留30份历史");
      const small = restored.backups.find((backup) => Object.keys(backup.data.nodes).length === 20);
      check(small, "原始小快照缺失");
      document.getElementById("btnSettings").click();
      await waitFor(() => document.getElementById("btnBackupManage"), "备份管理入口");
      document.getElementById("btnBackupManage").click();
      const row = [...document.querySelectorAll("[data-backup]")].find(
        (element) => element.dataset.backup === small.id,
      );
      check(row, "备份恢复行缺失");
      row.querySelector(".backup-restore").click();
      await waitFor(async () => Object.keys((await loadData()).nodes).length === 20, "实际恢复20条快照");
      sessionStorage.setItem(phaseKey, JSON.stringify({ ...savedPhase, phase: "restored" }));
      location.reload();
    } else {
      progress(`${count} 条，恢复后重开核对`);
      check(Object.keys(restored.nodes).length === 20, "恢复后重开数量不符");
      check(restored.groups[0].nodes.length === 20, "恢复后目录丢失");
      for (let index = 0; index < 20; index++) {
        const id = restored.groups[0].nodes[index];
        check(
          id === `app_probe_${index}` && restored.nodes[id].url === `https://test.invalid/${index}`,
          "恢复后网址或顺序不符",
        );
      }
      sessionStorage.removeItem(phaseKey);
      parent.postMessage(
        { kind: "app-probe", report: { ...savedPhase.report, reopenedAndRestored: true } },
        location.origin,
      );
    }
  } else {
    progress(`${count} 条，加载完整程序`);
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
    progress(`${count} 条，首屏与全部卡片完成，搜索验收`);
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
    progress(`${count} 条，全选、删除与撤销`);
    document.getElementById("btnBatchDelete").click();
    document.getElementById("btnSelectAll").click();
    check(grid.querySelectorAll(".selected").length === count, "批量全选未覆盖全部卡片");
    document.getElementById("btnBatchDelete").click();
    await waitFor(async () => Object.keys((await loadData()).nodes).length === 0, "批量删除保存");
    const undo = [...document.querySelectorAll("#toastContainer button")].find(
      (button) => button.textContent === "撤销",
    );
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
    check(report.backups === 30, "主库配额不足时独立备份应保留30份");
    check(JSON.parse(localStorage.getItem("homepage_data")).backups.length === 0, "主库仍携带完整历史");
    sessionStorage.setItem(phaseKey, JSON.stringify({ phase: "saved", report }));
    progress(`${count} 条，重新加载核对独立备份`);
    location.reload();
  }
} catch (error) {
  // 初始化阶段的状态解析和夹具写入失败也必须通知父页面。
  parent.postMessage({ kind: "app-probe", error: error.stack || String(error) }, location.origin);
}
