// 临时扩展使用真实书签接口测量双向移动，不读取用户资料。
(async () => {
  const config = globalThis.HOMEPAGE_SMOKE;
  const api = globalThis.browser || globalThis.chrome;
  const measurements = [];
  const { counts, rounds, retainedCount, timings } = config;
  const retainedChecks = [];
  const isJournal = (key) => /^homepage_bookmark_transfer(?:$|_(?:payload|progress)_)/.test(key);
  const checks = [];
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const progress = (label) =>
    fetch(config.reportUrl + "/progress", { method: "POST", body: JSON.stringify({ label }) });
  const report = (details) =>
    fetch(config.reportUrl, {
      method: "POST",
      body: JSON.stringify({
        browser: config.browser,
        checks,
        measurements,
        retainedChecks,
        failure: null,
        ...details,
      }),
    });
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
    const { loadData, loadDataFromArea, saveData } = await import(api.runtime.getURL("js/storage.js"));
    // 删除事件可能早于接口返回。只累计接口返回后额外等待的时间，避免重复计时。
    const removals = new Map();
    function recordRemoval(id, field) {
      if (!statistics) return;
      const timing = removals.get(id) || {};
      timing[field] = performance.now();
      if (timing.response !== undefined && timing.receipt !== undefined) {
        statistics.receiptWaitMs += Math.max(0, timing.receipt - timing.response);
        statistics.receipts++;
        removals.delete(id);
      } else removals.set(id, timing);
    }
    api.bookmarks.onRemoved.addListener((id) => recordRemoval(id, "receipt"));
    let statistics = null;
    let removalStarted;
    let verificationStarted;
    let treeReceived;
    let remainingTree;
    // 仅统计移动模块的监听器，排除上方负责计时的常驻监听器。
    const transferApi = {
      runtime: api.runtime,
      storage: api.storage,
      bookmarks: {
        onRemoved: {
          addListener(listener) {
            api.bookmarks.onRemoved.addListener(listener);
            if (statistics) statistics.listenerAdds++;
          },
          removeListener(listener) {
            api.bookmarks.onRemoved.removeListener(listener);
            if (statistics) statistics.listenerRemoves++;
          },
        },
      },
    };
    const bytes = (value) => new TextEncoder().encode(JSON.stringify(value) || "").byteLength;
    // 同时兼容回调与 Promise（异步结果），同一次调用只统计成功响应一次。
    function instrument(target, name, record) {
      const original = target[name];
      target[name] = function (...args) {
        const current = statistics;
        const started = performance.now();
        let recorded = false;
        const done = (result) => {
          if (current && !recorded) {
            recorded = true;
            record(current, args, result, performance.now() - started);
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
      transferApi.bookmarks[name] = (...args) => {
        if (statistics && name === "getTree" && removalStarted !== undefined) {
          // 删除标记落盘至读取剩余整树前，含逐项读取、删除和回执，不能与各子项相加。
          verificationStarted = performance.now();
          statistics.removalPhaseMs = verificationStarted - removalStarted;
          removalStarted = undefined;
        }
        return api.bookmarks[name](...args);
      };
      instrument(api.bookmarks, name, (state, args, result, elapsed) => {
        state.api[name] = (state.api[name] || 0) + 1;
        if (name === "create") state.createMs += elapsed;
        if (name === "update") state.restoreTitleMs += elapsed;
        if (name === "remove") {
          state.removeMs += elapsed;
          recordRemoval(args[0], "response");
        }
        if (name.startsWith("get")) {
          state.readMs += elapsed;
          if (removalStarted !== undefined) state.removalReadMs += elapsed;
          if (name === "getTree" && verificationStarted !== undefined) {
            // 整树的字节统计延后至移动计时结束，避免把序列化万条书签的耗时记为核验。
            treeReceived = performance.now();
            state.remainingReadMs = treeReceived - verificationStarted;
            remainingTree = result;
          } else state.readBytes += bytes(result);
        }
      });
    }
    instrument(api.storage.local, "set", (state, args, _result, elapsed) => {
      state.storageWrites++;
      // 一次写入可能同时包含待办头、快照和编号。排除首页保存与完成归档。
      if (!Object.keys(args[0]).some(isJournal)) return;
      state.journalWrites++;
      state.journalMs += elapsed;
      for (const [key, value] of Object.entries(args[0])) {
        if (key === "homepage_bookmark_transfer") state.maxHeaderBytes = Math.max(state.maxHeaderBytes, bytes(value));
        if (key.startsWith("homepage_bookmark_transfer_payload_")) state.payloadWrites++;
        if (isJournal(key)) state.journalBytes += bytes({ [key]: value });
      }
      if (state.direction === "to_homepage" && args[0].homepage_bookmark_transfer?.sourceRemovalStarted)
        removalStarted = performance.now();
    });
    const roots = (await api.bookmarks.getTree())[0].children;
    const parent = roots.find((node) => !node.url && !node.unmodifiable);
    check(parent, "测试浏览器缺少可写书签目录");
    // 每个目录放 100 项，避免预置开销随同级数量急剧增长。首页自动置顶会跳过已在首位的新网址。
    // 浏览器首次启动后书签库仍在异步初始化，过早创建的目录可能被回收，后续写入就会报
    // “parentGuid must be valid”。先等整树连续三次读取一致，再开始预置夹具。
    async function waitForStableTree() {
      let previous = "";
      let stable = 0;
      for (let attempt = 0; attempt < 40 && stable < 3; attempt++) {
        const signature = JSON.stringify(await api.bookmarks.getTree());
        stable = signature === previous ? stable + 1 : 0;
        previous = signature;
        if (stable < 3) await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (stable < 3) throw new Error("浏览器书签树未在预期时间内稳定");
    }

    async function prepareRetained() {
      await waitForStableTree();
      // 根目录创建后回读确认；读取不到说明仍受初始化影响，等待后重建。
      async function createStableFolder(details, label) {
        for (let attempt = 1; ; attempt++) {
          const node = await api.bookmarks.create(details);
          for (let probe = 0; probe < 20; probe++) {
            const [current] = await api.bookmarks.getSubTree(node.id).catch(() => []);
            if (current) return node;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          if (attempt >= 5) throw new Error(label + " 创建后持续不可读");
        }
      }
      const root = await createStableFolder({ parentId: parent.id, title: "保留目录" }, "保留目录");
      // 保留 index: 0 让首页一次置顶跳过这些夹具；单条失败按瞬时错误重试。
      async function createWithRetry(details, label) {
        for (let attempt = 1; ; attempt++) {
          try {
            return await api.bookmarks.create(details);
          } catch (error) {
            if (attempt >= 4) {
              const [parentNow] = await api.bookmarks.getSubTree(details.parentId).catch(() => []);
              throw new Error(
                label +
                  " 创建失败：" +
                  String(error) +
                  "；父目录 " +
                  details.parentId +
                  "（" +
                  (parentNow ? "存在，含 " + (parentNow.children?.length || 0) + " 项" : "无法读取") +
                  "）",
              );
            }
            await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
          }
        }
      }
      for (let start = 0; start < retainedCount; start += 100) {
        if (start % 1000 === 0) await progress("预置无关书签 " + start + "/" + retainedCount);
        const folder = await createWithRetry({ parentId: root.id, title: "保留分组 " + start }, "保留分组 " + start);
        for (let batch = start; batch < start + 100; batch += 20) {
          // 每批 20 条并发。Firefox（火狐浏览器）逐条写入都要提交事务，万条会超过场景时限。
          await Promise.all(
            Array.from({ length: 20 }, (_, i) =>
              createWithRetry(
                {
                  parentId: folder.id,
                  index: 0,
                  title: "保留网址 " + (batch + i),
                  url: "https://kept.invalid/" + (batch + i),
                },
                "保留网址 " + (batch + i),
              ),
            ),
          );
        }
      }
      // 按浏览器返回的真实顺序留存原件。并行创建时不假定同一批内各请求的完成顺序。
      const snapshot = async () => {
        const [tree] = await api.bookmarks.getSubTree(root.id);
        return [tree, ...tree.children.flatMap((folder) => [folder, ...folder.children])];
      };
      const original = await snapshot();
      const links = original.filter((node) => node.url);
      check(
        original.length === 1 + retainedCount / 100 + retainedCount &&
          links.length === retainedCount &&
          new Set(original.map((node) => node.id)).size === original.length &&
          new Set(links.map((node) => node.url)).size === retainedCount,
        "保留目录预置不完整",
      );
      return async (phase) => {
        const current = await snapshot();
        check(current.length === original.length, phase + " 保留目录数量变化 " + current.length);
        for (let i = 0; i < original.length; i++) {
          for (const key of ["id", "parentId", "title", "url", "index"]) {
            check(current[i][key] === original[i][key], phase + " 保留目录第 " + i + " 项变化 " + key);
          }
        }
        retainedChecks.push(phase);
      };
    }
    const verifyRetained = retainedCount ? await prepareRetained() : null;
    for (const count of counts) {
      for (let round = 1; round <= rounds; round++) {
        await progress(`测量 ${count} 条书签往返移动，第 ${round} 轮，保留 ${retainedCount} 条`);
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
        const transfer = createBookmarkTransfer({
          api: transferApi,
          loadHomepage(...args) {
            if (verificationStarted !== undefined) {
              const completed = performance.now();
              statistics.remainingCheckMs = completed - verificationStarted;
              statistics.remainingScanMs = completed - treeReceived;
              verificationStarted = undefined;
              treeReceived = undefined;
            }
            return loadDataFromArea(...args);
          },
          async saveHomepage(...args) {
            const started = performance.now();
            const result = await saveData(...args);
            statistics.saveHomeMs += performance.now() - started;
            return result;
          },
        });
        for (const direction of ["to_browser", "to_homepage"]) {
          const native =
            direction === "to_homepage"
              ? (await api.bookmarks.getChildren(parent.id)).find((node) => node.title === folder.title)
              : null;
          statistics = {
            round,
            count,
            direction,
            ...Object.fromEntries(timings.map((key) => [key, 0])),
            receipts: 0,
            listenerAdds: 0,
            listenerRemoves: 0,
            journalWrites: 0,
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
          if (remainingTree) {
            result.readBytes += bytes(remainingTree);
            remainingTree = undefined;
          }
          for (const field of timings) result[field] = Math.round(result[field]);
          measurements.push(result);
          check(result.payloadWrites === 1, "不变的原始快照被重复写入");
          check(result.maxHeaderBytes < 2000, "待办头部随目录内容增长");
          check(result.journalBytes < count * 1800 + 30000, "移动待办累计写入量超出线性预算");
          const saved = await loadData();
          if (direction === "to_browser") {
            check(result.api.create === count + 1 && result.api.update === count + 1, "创建或标题恢复次数异常");
            check(result.journalWrites <= count + Math.ceil(count / 32) + 4, "移出进度写入次数超出预算");
            if (count === 1000) check(result.storageWrites <= 1040, "千条移出存储写入次数超出预算");
            const target = (await api.bookmarks.getChildren(parent.id)).find((node) => node.title === folder.title);
            const children = await api.bookmarks.getChildren(target.id);
            check(
              children.length === count &&
                children.every(
                  (child, index) =>
                    child.title === `网址 ${index}` &&
                    child.url === `https://performance.invalid/${index}` &&
                    child.parentId === target.id,
                ),
              "移出后数量或顺序变化",
            );
            check(!saved.nodes[folder.id] && saved._syncMeta.nodeTombstones?.[folder.id], "移出后来源或墓碑异常");
          } else {
            check(result.journalWrites === 2, "移回进度写入次数异常");
            check(result.receipts === count + 1 && !removals.size, "删除回执统计不完整");
            check(result.api.get === count + 2 && result.api.remove === count + 1, "移回逐项读取或删除次数异常");
            const expectedListeners = config.baseline ? count + 1 : 1;
            check(
              result.listenerAdds === expectedListeners && result.listenerRemoves === expectedListeners,
              "移回删除监听器注册或释放次数异常",
            );
            check(
              result.removalPhaseMs > 0 && removalStarted === undefined && verificationStarted === undefined,
              "移回阶段计时未完成",
            );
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
          check(!Object.keys(remaining).some(isJournal), "移动完成后待办内容残留");
          await verifyRetained?.(direction + "-" + round);
        }
      }
    }
    checks.push(
      counts.join("、") + " 条真实接口双向移动数量与顺序",
      rounds + " 轮往返分阶段耗时与写入次数预算",
      "快照只写一次和累计线性写入量",
      "逐编号读取及移动后待办清理",
      "删除监听注册和释放次数、逐项回执及剩余书签核验计时",
    );
    // 400 条两次互换顺序，仅比较往返。常规和万条书签库分别演练中断与恢复。
    if (!counts.includes(1000)) {
      await report();
      return;
    }
    await progress("千条目录创建中断恢复");
    // 真实创建成功但响应丢失，重建控制器后必须找回唯一标记并继续。
    const source = await loadData();
    const sourceFolder = Object.values(source.nodes).find(
      (node) => node.type === "folder" && node.title === "性能目录 1000",
    );
    const originalCreate = api.bookmarks.create;
    let created = 0;
    let createdRootId;
    api.bookmarks.create = async (details) => {
      const node = await originalCreate.call(api.bookmarks, details);
      if (!node.url && node.title?.includes(sourceFolder.title)) createdRootId = node.id;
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
    check(interrupted && created === 350, "未在指定创建次数触发大目录中断");
    check((await loadData()).nodes[sourceFolder.id]?.children.length === 1000, "中断后来源缺失");
    await verifyRetained?.("create-interrupted");
    const transfer = createBookmarkTransfer({ api });
    if (!config.baseline) {
      await progress("进度映射写入失败注入与恢复");
      // 模拟目标编号已创建，但进度映射写入失败；重试必须通过唯一临时标记找回编号。
      const originalSet = api.storage.local.set;
      let progressFaultInjected = false;
      api.storage.local.set = function (values, ...args) {
        const hasProgress = Object.keys(values || {}).some((key) =>
          key.startsWith("homepage_bookmark_transfer_progress_"),
        );
        if (!progressFaultInjected && hasProgress) {
          progressFaultInjected = true;
          return Promise.reject(new Error("synthetic progress write lost"));
        }
        return originalSet.call(this, values, ...args);
      };
      let progressFailure;
      try {
        await transfer.recover();
      } catch (error) {
        progressFailure = error;
      } finally {
        api.storage.local.set = originalSet;
      }
      check(
        progressFaultInjected && progressFailure?.message === "synthetic progress write lost",
        "进度写入故障注入未触发",
      );
      check((await loadData()).nodes[sourceFolder.id]?.children.length === 1000, "进度写入中断后首页来源缺失");
      await verifyRetained?.("progress-interrupted");

      await progress("目标逐项核验失败注入与恢复");
      // 只篡改一次目标目录的读取副本，验证逐项核验失败时不会进入来源删除阶段。
      const originalGetSubTree = api.bookmarks.getSubTree;
      let fullRootReads = 0;
      let validationFaultInjected = false;
      const injectValidationFault = (id, result) => {
        if (id !== createdRootId) return result;
        fullRootReads++;
        // 最终目标校验读取已创建的完整目录；保留 API 原有 children 形状并只改隔离副本。
        if (!validationFaultInjected && result?.[0]?.children?.length === 1000) {
          const changed = structuredClone(result);
          changed[0].children[0].url = "https://tampered.invalid/validation-fault";
          validationFaultInjected = true;
          return changed;
        }
        return result;
      };
      api.bookmarks.getSubTree = function (id, callback) {
        // 保持 callback 与 Promise 两种扩展 API 调用方式；异步包装若直接 await callback API 会丢失结果。
        if (typeof callback === "function") {
          const result = originalGetSubTree.call(this, id, (tree) => callback(injectValidationFault(id, tree)));
          return result?.then ? result.then((tree) => injectValidationFault(id, tree)) : result;
        }
        const result = originalGetSubTree.call(this, id);
        return result?.then
          ? result.then((tree) => injectValidationFault(id, tree))
          : injectValidationFault(id, result);
      };
      let validationFailure;
      try {
        await transfer.recover();
      } catch (error) {
        validationFailure = error;
      } finally {
        api.bookmarks.getSubTree = originalGetSubTree;
      }
      const validationJournal = await api.storage.local.get("homepage_bookmark_transfer");
      check(
        validationFaultInjected && validationFailure?.message === "target_changed",
        "目标逐项核验故障注入未触发 rootId=" + createdRootId + " fullRootReads=" + fullRootReads,
      );
      check(
        (await loadData()).nodes[sourceFolder.id]?.children.length === 1000 &&
          !validationJournal.homepage_bookmark_transfer?.sourceRemovalStarted,
        "目标核验失败后来源未完整保留",
      );
      await verifyRetained?.("validation-interrupted");
      await transfer.recover();
      await verifyRetained?.("progress-recovered");
      await verifyRetained?.("validation-recovered");
      checks.push("进度映射写入失败后唯一标记恢复", "目标逐项核验失败时保留来源并可重试");
    } else {
      await transfer.recover();
    }
    const copies = (await api.bookmarks.getChildren(parent.id)).filter((node) => node.title === sourceFolder.title);
    check(copies.length === 1, "大目录恢复重复创建");
    const links = await api.bookmarks.getChildren(copies[0].id);
    check(
      links.length === 1000 &&
        new Set(links.map((node) => node.id)).size === 1000 &&
        links.every(
          (node, index) =>
            node.title === `网址 ${index}` &&
            node.url === `https://performance.invalid/${index}` &&
            node.parentId === copies[0].id,
        ),
      "大目录中断恢复数量或顺序错误",
    );
    const recovered = await loadData();
    check(
      [sourceFolder.id, ...sourceFolder.children].every(
        (id) => !recovered.nodes[id] && recovered._syncMeta.nodeTombstones?.[id],
      ),
      "恢复后来源或删除记录异常",
    );
    check(!Object.keys(await api.storage.local.get(null)).some(isJournal), "恢复后待办残留");
    checks.push("千条目录真实创建响应丢失后重建恢复");
    await verifyRetained?.("create-recovered");
    await progress("千条目录删除中断恢复及侧栏刷新");
    // 在独立的中断演练挂载实际侧栏，避免将侧栏刷新混入移动模块的计时。
    const { createBrowserBookmarks } = await import(api.runtime.getURL("js/browser-bookmarks.js"));
    const sidebarReads = { beforeRecovery: 0, afterRecovery: 0 };
    let reads = 0;
    const sidebar = createBrowserBookmarks({
      api: {
        runtime: api.runtime,
        permissions: api.permissions,
        bookmarks: {
          onRemoved: api.bookmarks.onRemoved,
          getTree() {
            reads++;
            return api.bookmarks.getTree();
          },
        },
      },
      elements: {
        section: document.getElementById("browserBookmarks"),
        toggle: document.getElementById("btnBrowserBookmarks"),
        panel: document.getElementById("browserBookmarksPanel"),
        tree: document.getElementById("browserBookmarksTree"),
        status: document.getElementById("browserBookmarksStatus"),
        retry: document.getElementById("btnRetryBrowserBookmarks"),
      },
      t: (key) => key,
      getSearchQuery: () => "performance.invalid/",
    });
    await sidebar.start();
    check(sidebar.getSearchResultCount() === 1000, "演练前侧栏缺少测试书签");
    reads = 0;
    async function waitForSidebar(count) {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (sidebar.getSearchResultCount() === count) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("删除事件后侧栏未更新至预期数量 " + count);
    }
    // 复用刚恢复的真实目录。第 350 次删除已在浏览器生效，模拟调用方没有收到成功响应。
    const originalRemove = api.bookmarks.remove;
    let removed = 0;
    api.bookmarks.remove = async (id) => {
      await originalRemove.call(api.bookmarks, id);
      if (++removed === 350) throw new Error("synthetic removal response lost");
    };
    interrupted = false;
    try {
      await createBookmarkTransfer({ api }).move({
        direction: "to_homepage",
        id: copies[0].id,
        targetId: source.groups[0].id,
      });
    } catch (error) {
      if (error.message !== "synthetic removal response lost") throw error;
      interrupted = true;
    } finally {
      api.bookmarks.remove = originalRemove;
    }
    check(interrupted && removed === 350, "未在指定删除次数触发大目录中断");
    const pending = await api.storage.local.get("homepage_bookmark_transfer");
    check(pending.homepage_bookmark_transfer?.sourceRemovalStarted, "移回中断后缺少待办");
    const left = await api.bookmarks.getChildren(copies[0].id);
    const offset = config.baseline ? 350 : 0;
    check(
      left.length === 650 && left.every((link, index) => link.id === links[index + offset].id),
      "中断后原生剩余书签数量或顺序错误",
    );
    async function verifyRestoredCopy() {
      const data = await loadData();
      const folders = Object.values(data.nodes).filter((node) => node.title === sourceFolder.title);
      const folder = folders[0];
      check(
        folders.length === 1 &&
          data.groups[0].nodes.filter((id) => id === folder.id).length === 1 &&
          folder.children.length === links.length &&
          new Set(folder.children).size === links.length &&
          folder.children.every((id, index) => {
            const node = data.nodes[id];
            return node?.url === links[index].url && node.title === links[index].title;
          }),
        "移回中断或恢复后首页副本缺失、重复或顺序变化",
      );
      return folder.id;
    }
    const savedId = await verifyRestoredCopy();
    await waitForSidebar(650);
    await verifyRetained?.("remove-interrupted");
    sidebarReads.beforeRecovery = reads;
    reads = 0;
    await createBookmarkTransfer({ api }).recover();
    await waitForSidebar(0);
    sidebarReads.afterRecovery = reads;
    sidebar.stop();
    check(
      sidebarReads.beforeRecovery === 1 && sidebarReads.afterRecovery === 1,
      "侧栏在删除中断和恢复后未各只读取一次整树 " + JSON.stringify(sidebarReads),
    );
    checks.push("独立侧栏随删除事件从千条刷新至 650 条，恢复后归零");
    check((await verifyRestoredCopy()) === savedId, "移回恢复重复建立首页目录");
    check(!(await api.bookmarks.getChildren(parent.id)).some((node) => node.id === copies[0].id), "恢复后来源残留");
    check(!Object.keys(await api.storage.local.get(null)).some(isJournal), "移回恢复后待办残留");
    checks.push("千条目录真实删除响应丢失后，重建控制器继续移回并核验唯一完整副本");
    await verifyRetained?.("remove-recovered");
    if (retainedCount) checks.push("一万条无关书签及所在目录的编号、内容、归属与顺序保持");
    await report({ sidebarReads });
  } catch (error) {
    await report({
      scenario: config.scenario,
      baseline: config.baseline,
      failure: String(error) + "\n" + (error.stack || ""),
    });
  }
})();
