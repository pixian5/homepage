import { webBackupStore } from "/src/js/backup-store.js";
import { canMoveNodeToFolder, createItemNode, markNodeDeleted, moveNodeToFolder } from "/src/js/data-utils.js";
import { createDragManager } from "/src/js/drag-manager.js";
import { createGridRenderer } from "/src/js/grid-renderer.js";
import { createBackupSnapshot, defaultData, isStorageReadFailure, loadData, saveData } from "/src/js/storage.js";
import { cancelOutboxRetry, initSyncEngine, pullNow, pushNow } from "/src/js/sync_engine.js";
import { collectPlacementSnapshot, stampChangedPlacementClock, toSyncDocument } from "/src/js/sync_projection.js";

const role = new URL(location.href).searchParams.get("role");
const progress = (label) => {
  if (role) parent.postMessage({ kind: "web-storage-progress", label: `${role}: ${label}` }, location.origin);
  else window.homepageE2EProgress?.(label);
};
// 子页面未回复时明确失败，避免只能等待整轮测试超时。
const bounded = async (promise, label, milliseconds = 30000) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("等待超时 " + label)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};
const add = (data, title) => {
  const node = createItemNode({ url: `https://example.invalid/${title}`, title, iconType: "color" });
  data.nodes[node.id] = node;
  data.groups[0].nodes.push(node.id);
};
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("等待失败 " + label);
};

if (role) {
  let data;
  let resumeCloud;
  let draggedSave = null;
  const setupEngine = () =>
    initSyncEngine({
      getData: () => data,
      setData: (next) => {
        data = next;
      },
      saveLocal: (next, options) => saveData(next, false, options),
    });
  window.addEventListener("message", async (event) => {
    if (event.origin !== location.origin || event.source !== parent || event.data?.kind !== "command") return;
    const { id, operation, title, now, delay = 0 } = event.data;
    try {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (operation === "load") data = await loadData();
      if (operation === "drag") {
        // 真实 DOM 元素通过产品拖拽事件处理器移动，保存单独提交以构造两页并发。
        const baseline = collectPlacementSnapshot(data);
        document.body.innerHTML = '<div id="grid"></div>';
        const grid = document.getElementById("grid");
        for (const node of Object.values(data.nodes)) {
          const tile = document.createElement("div");
          tile.className = "tile";
          tile.dataset.id = node.id;
          const icon = document.createElement("div");
          icon.className = "tile-icon";
          icon.style.cssText = "width:48px;height:48px;";
          tile.append(icon);
          grid.append(tile);
        }
        const manager = createDragManager({
          getData: () => data,
          getState: () => ({ activeGroupId: "grp_all", openFolderId: null }),
          getActiveGroup: () => data.groups[0],
          getPlacementList: (container) => container.nodes,
          moveNodeToFolder,
          canMoveNodeToFolder,
          pushBackup() {},
          touchPlacementContainer() {},
          queuePersist() {
            draggedSave = true;
          },
          render() {},
          toast() {},
          t: (key) => key,
          isRecentGroup: () => false,
        });
        for (const tile of grid.children) manager.bindTileDragEvents(tile, data.nodes[tile.dataset.id]);
        const source = grid.querySelector('[data-id="drag_item"]');
        const target = grid.querySelector('[data-id="' + title + '"]');
        const rect = target.querySelector(".tile-icon").getBoundingClientRect();
        const transfer = new DataTransfer();
        source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
        target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        target.dispatchEvent(
          new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
          }),
        );
        check(draggedSave, "拖拽未触发产品保存入口");
        stampChangedPlacementClock(data, baseline, { deviceId: "dev_" + role, now });
      }
      if (operation === "add") {
        const originalNow = Date.now;
        try {
          if (now !== undefined) Date.now = () => now;
          add(data, title);
        } finally {
          Date.now = originalNow;
        }
      }
      if (operation === "delete") {
        const node = Object.values(data.nodes).find((entry) => entry.title === title);
        markNodeDeleted(data, node.id);
        data.groups[0].nodes = data.groups[0].nodes.filter((entry) => entry !== node.id);
        for (const folder of Object.values(data.nodes))
          if (folder.type === "folder") folder.children = folder.children.filter((entry) => entry !== node.id);
      }
      if (operation === "move") {
        const baseline = collectPlacementSnapshot(data);
        check(
          moveNodeToFolder(data, title.id, title.folder) || data.nodes[title.folder]?.children.includes(title.id),
          "随机移动失败",
        );
        stampChangedPlacementClock(data, baseline, { deviceId: "dev_" + role, now });
      }
      if (operation === "save-close") {
        parent.postMessage({ kind: "closing-save", role }, location.origin);
        await saveData(data);
      }
      if (operation === "offline-push") {
        Object.assign(data.settings, {
          syncEnabled: true,
          syncServerUrl: "https://sync-regression.invalid",
          syncInterval: "off",
        });
        globalThis.fetch = async () => {
          throw new TypeError("模拟离线");
        };
        setupEngine();
        check(!(await pushNow("offline_three_pages")).ok, "离线推送意外成功");
        cancelOutboxRetry();
      }
      if (operation === "recover") {
        Object.assign(data.settings, {
          syncEnabled: true,
          syncServerUrl: "https://sync-regression.invalid",
          syncInterval: "off",
        });
        globalThis.fetch = async (_url, options) =>
          options?.method === "PUT"
            ? new Response('{"revision":1,"epoch":0}', { status: 200, headers: { ETag: '"recovered-1"' } })
            : new Response('{"error":"no_remote"}', { status: 404 });
        setupEngine();
        check((await pushNow("recovered_three_pages")).ok, "恢复后推送失败");
        cancelOutboxRetry();
      }
      if (operation === "sync-resume") resumeCloud?.();
      if (operation === "sync-pause") {
        // 在真实页面写锁环境中暂停云端响应，让另一页面先完成保存。
        Object.assign(data.settings, { syncEnabled: true, syncServerUrl: "https://sync-regression.invalid" });
        const remoteData = structuredClone(data);
        add(remoteData, "Cloud-during-sync");
        const remoteDoc = toSyncDocument(remoteData, {
          deviceId: "dev_web_peer",
          docId: "doc_web_regression",
          revision: 2,
          writtenAt: Date.now(),
        });
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (url) => {
          if (String(url).endsWith("/v1/sync/state")) {
            await new Promise((resolve) => {
              resumeCloud = resolve;
              parent.postMessage({ kind: "cloud-read", role }, location.origin);
            });
            return new Response(JSON.stringify({ doc: remoteDoc, revision: 2 }), {
              status: 200,
              headers: { "Content-Type": "application/json", ETag: '"web-r2"' },
            });
          }
          return new Response('{"ok":true}', { status: 200 });
        };
        try {
          initSyncEngine({
            getData: () => data,
            setData: (next) => {
              data = next;
            },
            saveLocal: (next, options) => saveData(next, false, options),
          });
          const result = await pullNow("web_cross_page_regression");
          check(result.ok, "跨页面同步合并失败");
          check(
            Object.values(data.nodes).some((node) => node.title === "B-during-sync"),
            "同步页内存丢失并发新增",
          );
        } finally {
          globalThis.fetch = originalFetch;
        }
      }
      const error = operation === "save" ? await saveData(data) : null;
      parent.postMessage({ kind: "reply", id, error }, location.origin);
    } catch (error) {
      parent.postMessage({ kind: "reply", id, error: error.message }, location.origin);
    }
  });
  parent.postMessage({ kind: "ready", role }, location.origin);
} else {
  const pending = new Map();
  let next = 0;
  const ready = new Map();
  let cloudReadResolve;
  let closingResolve;
  const cloudRead = new Promise((resolve) => {
    cloudReadResolve = resolve;
  });
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    if (event.data?.kind === "ready") ready.get(event.data.role)?.();
    if (event.data?.kind === "cloud-read") cloudReadResolve();
    if (event.data?.kind === "closing-save") closingResolve?.();
    if (event.data?.kind === "reply") {
      const resolve = pending.get(event.data.id);
      pending.delete(event.data.id);
      resolve?.(event.data.error);
    }
  });
  const frame = async (name) => {
    const element = document.createElement("iframe");
    const loaded = new Promise((resolve) => ready.set(name, resolve));
    element.src = `${location.pathname}?role=${name}`;
    document.body.append(element);
    await bounded(loaded, "子页面就绪 " + name);
    return element;
  };
  const command = async (element, operation, title, now, delay = 0) => {
    const id = ++next;
    const finished = new Promise((resolve) => pending.set(id, resolve));
    element.contentWindow.postMessage({ kind: "command", id, operation, title, now, delay }, location.origin);
    try {
      const error = await bounded(finished, "子页面命令 " + operation);
      check(!error, `${operation}: ${error}`);
    } finally {
      pending.delete(id);
    }
  };
  const read = () => JSON.parse(localStorage.getItem("homepage_data"));
  const titles = () => Object.values(read().nodes).map((node) => node.title);
  try {
    progress("独立备份清理保留引用与移除过期记录");
    const backupFixture = defaultData();
    const retainedBackup = createBackupSnapshot(backupFixture);
    const expiredBackup = { ...retainedBackup, id: retainedBackup.id + "-expired" };
    const stagedBackups = await webBackupStore.stage({ ...backupFixture, backups: [retainedBackup, expiredBackup] });
    await webBackupStore.prune(stagedBackups.backupRefs.slice(0, 1));
    const hydratedBackup = await webBackupStore.hydrate({
      ...stagedBackups,
      backupRefs: stagedBackups.backupRefs.slice(0, 1),
    });
    check(hydratedBackup.backups[0].id === retainedBackup.id, "清理误删保留快照");
    let expiredMissing = false;
    try {
      await webBackupStore.hydrate({ ...stagedBackups, backupRefs: stagedBackups.backupRefs.slice(1) });
    } catch (error) {
      expiredMissing = error.message === "backup_snapshot_missing";
    }
    check(expiredMissing, "过期快照未删除");
    progress("跨页面保存与删除");
    const measurements = [];
    check(typeof navigator.locks?.request === "function", "浏览器必须提供真实跨页面写锁");
    localStorage.setItem("homepage_data", JSON.stringify(defaultData()));
    const a = await frame("a");
    const b = await frame("b");
    await command(a, "load");
    await command(b, "load");
    await command(a, "add", "A1");
    await command(a, "save");
    await command(b, "add", "B1");
    await command(b, "save");
    const sameMillisecond = Date.now();
    await command(a, "add", "A2", sameMillisecond);
    await command(b, "add", "B2", sameMillisecond);
    await Promise.all([command(a, "save"), command(b, "save")]);
    check(titles().sort().join() === "A1,A2,B1,B2", `跨页面保存丢失书签: ${titles().join(", ")}`);
    await command(a, "load");
    await command(b, "load");
    await command(a, "delete", "A1");
    await command(a, "save");
    await command(b, "add", "B3");
    await command(b, "save");
    check(titles().length === 4 && !titles().includes("A1"), "旧页面复活已删除书签");
    localStorage.setItem("homepage_sync_state", JSON.stringify({ docId: "doc_web_regression", status: "idle" }));
    await command(a, "load");
    await command(b, "load");
    const syncing = command(a, "sync-pause");
    progress("同步合并保全并发保存");
    await bounded(cloudRead, "模拟云端读取");
    await command(b, "add", "B-during-sync");
    await command(b, "save");
    await command(a, "sync-resume");
    await syncing;
    check(
      titles().includes("B-during-sync") && titles().includes("Cloud-during-sync"),
      "云端合并覆盖另一页面已保存书签",
    );
    progress("两页拖拽与三页并发");
    const moveFixture = defaultData();
    moveFixture.nodes = {
      drag_item: {
        id: "drag_item",
        type: "item",
        title: "并发移动书签",
        url: "https://move.invalid",
        iconType: "letter",
      },
      drag_a: { id: "drag_a", type: "folder", title: "文件夹 A", children: [] },
      drag_b: { id: "drag_b", type: "folder", title: "文件夹 B", children: [] },
      drag_c: { id: "drag_c", type: "folder", title: "文件夹 C", children: [] },
    };
    moveFixture.groups[0].nodes = ["drag_item", "drag_a", "drag_b", "drag_c"];
    localStorage.setItem("homepage_data", JSON.stringify(moveFixture));
    await command(a, "load");
    await command(b, "load");
    await command(a, "drag", "drag_a", 100);
    await command(b, "drag", "drag_b", 200);
    await Promise.all([command(a, "save"), command(b, "save")]);
    check(
      read().nodes.drag_a.children.length === 0 && read().nodes.drag_b.children.join() === "drag_item",
      "并发拖拽后书签归属不唯一",
    );
    const projection = toSyncDocument(read(), { deviceId: "dev_check", docId: "doc_drag", writtenAt: 300 });
    check(projection.placements.filter((entry) => entry.nodeId === "drag_item").length === 1, "云端投影存在重复位置");
    await command(a, "load");
    await command(b, "load");
    // 固定种子控制真实三个页面的提交延迟，失败报告带操作序列以便重放。
    const c = await frame("c");
    let seed = 271;
    const trace = [];
    const randomDelay = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % 12;
    };
    for (let round = 0; round < 4; round++) {
      await Promise.all([command(a, "load"), command(b, "load"), command(c, "load")]);
      const targets = ["drag_a", "drag_b", "drag_c"].filter((id) => !read().nodes[id].children.includes("drag_item"));
      await Promise.all([
        command(a, "move", { id: "drag_item", folder: targets[0] }, Date.now()),
        command(b, "move", { id: "drag_item", folder: targets[1] }, Date.now() + 1),
        command(c, "add", "C-round-" + round),
      ]);
      const delays = [randomDelay(), randomDelay(), randomDelay()];
      trace.push({ round, delays });
      await Promise.all([a, b, c].map((element, index) => command(element, "save", null, null, delays[index])));
      const saved = read();
      check(
        saved.nodes.drag_a.children.length + saved.nodes.drag_b.children.length + saved.nodes.drag_c.children.length ===
          1,
        "三页移动重复归属 " + JSON.stringify(trace),
      );
      check(
        Object.values(saved.nodes).some((node) => node.title === "C-round-" + round),
        "三页新增丢失 " + JSON.stringify(trace),
      );
    }
    await Promise.all([command(a, "load"), command(b, "load"), command(c, "load")]);
    await command(a, "delete", "并发移动书签");
    await command(b, "move", { id: "drag_item", folder: "drag_a" }, Date.now());
    await Promise.all([command(a, "save"), command(b, "save")]);
    check(!read().nodes.drag_item, "三页删除被旧移动复活");
    progress("离线队列恢复与关闭等待写锁页面");
    await command(c, "offline-push");
    check(JSON.parse(localStorage.getItem("homepage_sync_outbox")).length === 1, "离线队列未保留");
    await command(c, "recover");
    check(JSON.parse(localStorage.getItem("homepage_sync_outbox")).length === 0, "恢复后队列未清空");
    const closing = await frame("closing");
    await command(closing, "load");
    await command(closing, "add", "closing-unsaved");
    await navigator.locks.request("homepage_data_write", async () => {
      const started = new Promise((resolve) => {
        closingResolve = resolve;
      });
      const id = ++next;
      closing.contentWindow.postMessage({ kind: "command", id, operation: "save-close" }, location.origin);
      await bounded(started, "关闭页面开始保存");
      closing.remove();
    });
    await command(a, "load");
    await command(a, "add", "after-close");
    await command(a, "save");
    check(titles().includes("after-close") && !titles().includes("closing-unsaved"), "关闭等待写锁的页面影响后续保存");
    for (const count of [1000, 10000]) {
      progress(`${count} 条书签直接保存`);
      const fixture = defaultData();
      for (let index = 0; index < count; index++) add(fixture, "perf-" + index);
      localStorage.setItem("homepage_data", JSON.stringify(fixture));
      const current = await loadData();
      const id = current.groups[0].nodes[0];
      current.nodes[id].title = "性能保存";
      const heapBefore = performance.memory?.usedJSHeapSize ?? null;
      const start = performance.now();
      check(!(await saveData(current)), "大量书签保存失败");
      measurements.push({
        nodes: count,
        saveMs: Math.round(performance.now() - start),
        heapBefore,
        heapAfter: performance.memory?.usedJSHeapSize ?? null,
      });
      check(read().nodes[id].title === "性能保存", "大量书签修改未落盘");
    }
    progress("布局宽度、密度与列数");
    await bounded(
      new Promise((resolve, reject) => {
        const stylesheet = document.createElement("link");
        stylesheet.rel = "stylesheet";
        stylesheet.href = "/src/styles.css";
        stylesheet.onload = resolve;
        stylesheet.onerror = reject;
        document.head.append(stylesheet);
      }),
      "布局样式加载",
    );
    const layoutProbe = document.createElement("div");
    layoutProbe.innerHTML =
      '<div class="app"><div class="topbar"></div><div class="layout"><aside class="sidebar"></aside><main class="main"><div id="layoutProbeGrid" class="grid"></div></main></div></div>';
    document.body.append(layoutProbe);
    const probeGrid = document.getElementById("layoutProbeGrid");
    const probeData = defaultData();
    const fakeEmpty = document.createElement("div");
    const probeRenderer = createGridRenderer({
      getElements: () => ({ grid: probeGrid, emptyState: fakeEmpty }),
      getState: () => ({ openFolderId: null, activeGroupId: "grp_all" }),
      getCurrentNodes: () => [],
      getData: () => probeData,
      loadIconCache: async () => ({}),
      qs: () => null,
      isRecentGroup: () => false,
    });
    for (const width of [1680, 1280, 900, 720, 375]) {
      for (const density of ["compact", "standard", "spacious"]) {
        for (const fixed of [0, 8, 24]) {
          layoutProbe.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:957px;`;
          probeData.settings.gridDensity = density;
          probeData.settings.lastTileSize = 160;
          probeData.settings.fixedLayout = fixed > 0;
          probeData.settings.fixedCols = fixed || 8;
          document.documentElement.style.setProperty(
            "--grid-gap",
            { compact: "10px", standard: "16px", spacious: "22px" }[density],
          );
          // 使用产品布局计算与真实卡片盒模型，逐列验证右侧可见边界。
          await probeRenderer.renderGrid();
          for (let index = 0; index < 30; index++) {
            const tile = document.createElement("div");
            tile.className = "tile";
            tile.textContent = "layout " + index;
            probeGrid.append(tile);
          }
          const right =
            probeGrid.getBoundingClientRect().left +
            probeGrid.clientWidth -
            parseFloat(getComputedStyle(probeGrid).paddingRight);
          check(
            [...probeGrid.children].every((tile) => tile.getBoundingClientRect().right <= right + 1),
            "右侧卡片越界 " + JSON.stringify({ width, density, fixed }),
          );
          check(
            probeGrid.scrollWidth <= probeGrid.clientWidth + 1,
            "网格横向溢出 " + JSON.stringify({ width, density, fixed }),
          );
        }
      }
    }
    layoutProbe.remove();
    const appMeasurements = [];
    const appCounts = (new URL(location.href).searchParams.get("appCounts") || "1000,10000").split(",").map(Number);
    check(
      appCounts.every((count) => [1000, 10000].includes(count)),
      "整页验收规模无效",
    );
    for (const count of appCounts) {
      progress(`${count} 条书签整页验收`);
      const probe = document.createElement("iframe");
      probe.style.cssText = "position:fixed;left:0;top:0;width:1280px;height:800px;z-index:9999";
      let received;
      try {
        await bounded(
          new Promise((resolve, reject) => {
            received = (event) => {
              if (
                event.source !== probe.contentWindow ||
                event.origin !== location.origin ||
                event.data?.kind !== "app-probe"
              )
                return;
              try {
                if (event.data.error) throw new Error(event.data.error);
                check(event.data.report?.reopenedAndRestored, "未通过重开和实际恢复验收");
                appMeasurements.push(event.data.report);
                resolve();
              } catch (error) {
                // 事件回调抛错必须拒绝外层等待，否则只会出现无诊断的总超时。
                reject(error);
              }
            };
            window.addEventListener("message", received);
            probe.src = location.pathname.replace(/test$/, "app") + "?count=" + count;
            document.body.append(probe);
          }),
          `${count} 条整页重开与恢复`,
          90000,
        );
      } finally {
        if (received) window.removeEventListener("message", received);
        probe.remove();
      }
    }
    // 实际浏览器执行产品服务工作线程，检查资源缺失、升级等待和离线重开。
    progress("离线缓存升级中断与安全切换");
    const pwaRoot = location.pathname.replace(/test$/, "pwa/");
    const pwaFixture = defaultData();
    Object.assign(pwaFixture.settings, { syncEnabled: false, iconFetch: false, backgroundType: "color" });
    localStorage.setItem("homepage_data", JSON.stringify(pwaFixture));
    const configurePwa = (options) =>
      fetch(location.pathname.replace(/test$/, "pwa-config"), { method: "POST", body: JSON.stringify(options) });
    const registration = await navigator.serviceWorker.register(pwaRoot + "sw.js", {
      scope: pwaRoot,
      updateViaCache: "none",
    });
    const pwaFrame = document.createElement("iframe");
    const openPwa = async (expected) => {
      pwaFrame.src = pwaRoot + "newtab.html?attempt=" + Date.now();
      if (!pwaFrame.isConnected) document.body.append(pwaFrame);
      await waitFor(
        () => pwaFrame.contentDocument?.documentElement.dataset.release === String(expected),
        "网页模块版本 " + expected,
      );
    };
    try {
      await waitFor(() => registration.active?.state === "activated", "初版离线缓存");
      await openPwa(1);
      await configurePwa({ version: 2, missing: true });
      let failedWorker;
      registration.addEventListener(
        "updatefound",
        () => {
          failedWorker = registration.installing;
        },
        { once: true },
      );
      await registration.update();
      await waitFor(() => failedWorker?.state === "redundant", "资源缺失时安装中止");
      await openPwa(1);
      check((await caches.keys()).includes("homepage-pwa-27.6.6"), "失败升级删除了旧缓存");
      await configurePwa({ missing: false });
      await registration.update();
      await waitFor(() => registration.waiting?.state === "installed", "完整新版等待旧页面退出");
      await openPwa(1);
      pwaFrame.src = "about:blank";
      await waitFor(
        () =>
          registration.active?.scriptURL.endsWith("sw.js") &&
          !registration.waiting &&
          registration.active.state === "activated",
        "新版安全激活",
      );
      await openPwa(2);
      await configurePwa({ offline: true });
      await openPwa(2);
      check((await caches.keys()).includes("homepage-pwa-27.6.6"), "新版本未保留前版缓存");
    } finally {
      pwaFrame.remove();
      await registration.unregister();
      await configurePwa({ offline: false });
    }
    progress("独立备份配额与损坏存储保护");
    const data = await loadData();
    const beforeBackupFailure = localStorage.getItem("homepage_data");
    const beforeBackupTimestamp = data.lastUpdated;
    const originalTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (names, mode, ...args) {
      if (mode === "readwrite") throw new DOMException("模拟独立备份配额耗尽", "QuotaExceededError");
      return originalTransaction.call(this, names, mode, ...args);
    };
    let backupFailure;
    try {
      data.backups.unshift(createBackupSnapshot(data));
      backupFailure = await saveData(data);
    } finally {
      IDBDatabase.prototype.transaction = originalTransaction;
    }
    check(
      backupFailure?.startsWith("backup_write_failed") &&
        data.lastUpdated === beforeBackupTimestamp &&
        localStorage.getItem("homepage_data") === beforeBackupFailure,
      "独立备份配额失败未回滚主库",
    );
    const before = localStorage.getItem("homepage_data");
    const beforeTs = data.lastUpdated;
    const setter = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new DOMException("模拟配额耗尽", "QuotaExceededError");
    };
    let quota;
    try {
      data.settings.language = "fr";
      quota = await saveData(data);
    } finally {
      Storage.prototype.setItem = setter;
    }
    check(
      /quota/i.test(quota) && data.lastUpdated === beforeTs && before === localStorage.getItem("homepage_data"),
      "配额失败没有安全回滚",
    );
    localStorage.setItem("homepage_data", "{broken");
    check(
      isStorageReadFailure(await loadData()) && localStorage.getItem("homepage_data") === "{broken",
      "损坏存储被覆写",
    );
    await fetch(location.pathname.replace(/test$/, "report"), {
      method: "POST",
      body: JSON.stringify({
        ok: true,
        measurements,
        appMeasurements,
        appCounts,
        checks: [
          "独立备份仅键游标清理过期记录并保留引用",
          "真实跨页面写锁",
          "交替及同时保存保全书签",
          "删除不复活",
          "云端合并保全并发保存",
          "真实拖拽事件并发移动保持唯一归属",
          "固定种子三页随机延迟与删除移动",
          "离线队列恢复上传",
          "关闭等待保存页面释放写锁",
          "一千及一万书签实际保存耗时与内存测量",
          "真实离线缓存升级中断与安全切换及离线重开",
          "五种容器宽度三种密度三种列数右侧边界验收",
          `${appCounts.join("/")} 条整页首屏搜索滚动批量删除撤销与三十份备份`,
          `${appCounts.join("/")} 条独立备份重开和实际恢复目录顺序`,
          "独立备份容量不足时主库回滚",
          "配额失败回滚",
          "损坏数据不覆盖",
        ],
      }),
    });
  } catch (error) {
    await fetch(location.pathname.replace(/test$/, "report"), {
      method: "POST",
      body: JSON.stringify({ ok: false, error: error.stack || error.message }),
    });
  }
}
