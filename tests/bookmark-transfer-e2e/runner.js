// 临时扩展使用真实书签接口测量双向移动，不读取用户资料。
(async () => {
  const config = globalThis.HOMEPAGE_SMOKE;
  const api = globalThis.browser || globalThis.chrome;
  const measurements = [];
  const checks = [];
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  try {
    let claim;
    for (let attempt = 0; attempt < 50 && !claim; attempt++) {
      try {
        claim = await api.runtime.sendMessage({ type: "homepage_test_claim" });
      } catch {}
      if (!claim) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!claim?.claimed) return;
    const { createBookmarkTransfer } = await import(api.runtime.getURL("js/bookmark-transfer.js"));
    const { loadData } = await import(api.runtime.getURL("js/storage.js"));
    let statistics = null;
    const bytes = (value) => new TextEncoder().encode(JSON.stringify(value) || "").byteLength;
    // 同时兼容回调与 Promise（异步结果），同一次调用只统计成功响应一次。
    function instrument(target, name, record) {
      const original = target[name];
      target[name] = function (...args) {
        const current = statistics;
        let recorded = false;
        const done = (result) => {
          if (current && !recorded) {
            recorded = true;
            record(current, args, result);
          }
          return result;
        };
        if (typeof args.at(-1) === "function") {
          const callback = args.at(-1);
          args[args.length - 1] = (result) => callback(done(result));
        }
        const result = original.apply(this, args);
        return result?.then ? result.then(done) : result;
      };
    }
    for (const name of ["getTree", "getSubTree", "getChildren", "get", "create", "update", "remove"]) {
      instrument(api.bookmarks, name, (state, _args, result) => {
        state.api[name] = (state.api[name] || 0) + 1;
        if (name.startsWith("get")) state.readBytes += bytes(result);
      });
    }
    instrument(api.storage.local, "set", (state, args) => {
      state.storageWrites++;
      for (const [key, value] of Object.entries(args[0])) {
        if (key === "homepage_bookmark_transfer") state.maxHeaderBytes = Math.max(state.maxHeaderBytes, bytes(value));
        if (key.startsWith("homepage_bookmark_transfer_payload_")) state.payloadWrites++;
        if (key === "homepage_bookmark_transfer" || /homepage_bookmark_transfer_(payload|progress)_/.test(key))
          state.journalBytes += bytes({ [key]: value });
      }
    });
    const roots = (await api.bookmarks.getTree())[0].children;
    const parent = roots.find((node) => !node.url && !node.unmodifiable);
    check(parent, "测试浏览器缺少可写书签目录");
    for (const count of [100, 400, 1000]) {
      await fetch(config.reportUrl + "/progress", {
        method: "POST",
        body: JSON.stringify({ label: `测量 ${count} 条书签往返移动` }),
      });
      const data = structuredClone(config.fixture);
      data.settings.maxBackups = 0;
      const folder = {
        id: "performance_folder",
        type: "folder",
        title: `性能目录 ${count}`,
        children: [],
        updatedAt: 1,
      };
      data.nodes = { [folder.id]: folder };
      data.groups[0].nodes = [folder.id];
      for (let index = 0; index < count; index++) {
        const id = "performance_" + index;
        folder.children.push(id);
        data.nodes[id] = {
          id,
          type: "item",
          title: `网址 ${index}`,
          url: `https://performance.invalid/${index}`,
          updatedAt: 1,
        };
      }
      await api.storage.local.set({ homepage_data: data });
      const transfer = createBookmarkTransfer({ api });
      for (const direction of ["to_browser", "to_homepage"]) {
        const native =
          direction === "to_homepage"
            ? (await api.bookmarks.getChildren(parent.id)).find((node) => node.title === folder.title)
            : null;
        statistics = {
          count,
          direction,
          api: {},
          readBytes: 0,
          journalBytes: 0,
          payloadWrites: 0,
          maxHeaderBytes: 0,
          storageWrites: 0,
        };
        const started = performance.now();
        await transfer.move({
          direction,
          id: native?.id || folder.id,
          targetId: direction === "to_browser" ? parent.id : data.groups[0].id,
        });
        statistics.elapsedMs = Math.round(performance.now() - started);
        const result = statistics;
        statistics = null;
        measurements.push(result);
        check(result.payloadWrites === 1, "不变的原始快照被重复写入");
        check(result.maxHeaderBytes < 2000, "待办头部随目录内容增长");
        check(result.journalBytes < count * 1800 + 30000, "移动待办累计写入量超出线性预算");
        const saved = await loadData();
        if (direction === "to_browser") {
          const target = (await api.bookmarks.getChildren(parent.id)).find((node) => node.title === folder.title);
          const children = await api.bookmarks.getChildren(target.id);
          check(
            children.length === count && children.every((child, index) => child.title === `网址 ${index}`),
            "移出后数量或顺序变化",
          );
          check(!saved.nodes[folder.id] && saved._syncMeta.nodeTombstones?.[folder.id], "移出后来源或墓碑异常");
        } else {
          const restored = Object.values(saved.nodes).find((node) => node.title === folder.title);
          check(
            restored?.children.length === count &&
              restored.children.every((id, index) => saved.nodes[id]?.url === `https://performance.invalid/${index}`),
            "往返后网址或顺序变化",
          );
          check(result.api.getTree === 1 && result.api.getChildren <= 2, "删除来源重复读取整个目录");
          check(
            !(await api.bookmarks.getChildren(parent.id)).some((node) => node.title === folder.title),
            "往返后原生来源残留",
          );
        }
        const remaining = await api.storage.local.get(null);
        check(
          !Object.keys(remaining).some(
            (key) => key === "homepage_bookmark_transfer" || /homepage_bookmark_transfer_(payload|progress)_/.test(key),
          ),
          "移动完成后待办内容残留",
        );
      }
    }
    checks.push(
      "100、400、1000 条真实接口双向移动数量与顺序",
      "快照只写一次和累计线性写入量",
      "逐编号读取及移动后待办清理",
    );
    // 真实创建成功但响应丢失，重建控制器后必须找回唯一标记并继续。
    const source = await loadData();
    const sourceFolder = Object.values(source.nodes).find(
      (node) => node.type === "folder" && node.title === "性能目录 1000",
    );
    const originalCreate = api.bookmarks.create;
    let created = 0;
    api.bookmarks.create = async (details) => {
      const node = await originalCreate.call(api.bookmarks, details);
      if (++created === 350) throw new Error("synthetic response lost");
      return node;
    };
    let interrupted = false;
    try {
      await createBookmarkTransfer({ api }).move({ direction: "to_browser", id: sourceFolder.id, targetId: parent.id });
    } catch {
      interrupted = true;
    } finally {
      api.bookmarks.create = originalCreate;
    }
    check(interrupted, "未触发大目录中断");
    await createBookmarkTransfer({ api }).recover();
    const copies = (await api.bookmarks.getChildren(parent.id)).filter((node) => node.title === sourceFolder.title);
    check(copies.length === 1, "大目录恢复重复创建");
    const links = await api.bookmarks.getChildren(copies[0].id);
    check(
      links.length === 1000 && links.every((node, index) => node.title === `网址 ${index}`),
      "大目录中断恢复数量或顺序错误",
    );
    checks.push("千条目录真实创建响应丢失后重建恢复");
    await fetch(config.reportUrl, {
      method: "POST",
      body: JSON.stringify({ browser: config.browser, checks, measurements, failure: null }),
    });
  } catch (error) {
    await fetch(config.reportUrl, {
      method: "POST",
      body: JSON.stringify({ browser: config.browser, checks, measurements, failure: error.stack || String(error) }),
    });
  }
})();
