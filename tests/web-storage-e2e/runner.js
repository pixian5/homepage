import { createItemNode, markNodeDeleted } from "/src/js/data-utils.js";
import { defaultData, isStorageReadFailure, loadData, saveData } from "/src/js/storage.js";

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
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    if (event.data?.kind === "ready") ready.get(event.data.role)?.();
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
        checks: ["真实跨页面写锁", "交替及同时保存保全书签", "删除不复活", "配额失败回滚", "损坏数据不覆盖"],
      }),
    });
  } catch (error) {
    await fetch(location.pathname.replace(/test$/, "report"), {
      method: "POST",
      body: JSON.stringify({ ok: false, error: error.stack || error.message }),
    });
  }
}
