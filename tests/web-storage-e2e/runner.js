import { createItemNode, markNodeDeleted } from "/src/js/data-utils.js";
import { defaultData, isStorageReadFailure, loadData, saveData } from "/src/js/storage.js";
import { initSyncEngine, pullNow } from "/src/js/sync_engine.js";
import { toSyncDocument } from "/src/js/sync_projection.js";

const role = new URL(location.href).searchParams.get("role");
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};
const add = (data, title) => {
  const node = createItemNode({ url: `https://example.invalid/${title}`, title, iconType: "color" });
  data.nodes[node.id] = node;
  data.groups[0].nodes.push(node.id);
};

if (role) {
  let data;
  let resumeCloud;
  window.addEventListener("message", async (event) => {
    if (event.origin !== location.origin || event.source !== parent || event.data?.kind !== "command") return;
    const { id, operation, title, now } = event.data;
    try {
      if (operation === "load") data = await loadData();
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
  const cloudRead = new Promise((resolve) => {
    cloudReadResolve = resolve;
  });
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    if (event.data?.kind === "ready") ready.get(event.data.role)?.();
    if (event.data?.kind === "cloud-read") cloudReadResolve();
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
    await loaded;
    return element;
  };
  const command = async (element, operation, title, now) => {
    const id = ++next;
    const finished = new Promise((resolve) => pending.set(id, resolve));
    element.contentWindow.postMessage({ kind: "command", id, operation, title, now }, location.origin);
    const error = await finished;
    check(!error, `${operation}: ${error}`);
  };
  const read = () => JSON.parse(localStorage.getItem("homepage_data"));
  const titles = () => Object.values(read().nodes).map((node) => node.title);
  try {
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
    await cloudRead;
    await command(b, "add", "B-during-sync");
    await command(b, "save");
    await command(a, "sync-resume");
    await syncing;
    check(
      titles().includes("B-during-sync") && titles().includes("Cloud-during-sync"),
      "云端合并覆盖另一页面已保存书签",
    );
    const data = await loadData();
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
        checks: [
          "真实跨页面写锁",
          "交替及同时保存保全书签",
          "删除不复活",
          "云端合并保全并发保存",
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
