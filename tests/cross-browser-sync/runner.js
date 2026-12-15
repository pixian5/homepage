// 临时扩展资料连接同一隔离服务，使用真实同步引擎与后台入口。
(async () => {
  const config = globalThis.HOMEPAGE_SMOKE;
  const api = globalThis.browser || globalThis.chrome;
  const checks = [];
  try {
    let claim;
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        claim = await api.runtime.sendMessage({ type: "homepage_test_claim" });
        if (claim) break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!claim?.claimed) return;
    const storage = await import(api.runtime.getURL("js/storage.js"));
    const engine = await import(api.runtime.getURL("js/sync_engine.js"));
    const projection = await import(api.runtime.getURL("js/sync_projection.js"));
    const ids = await import(api.runtime.getURL("js/sync_ids.js"));
    const operations = await import(api.runtime.getURL("js/data-utils.js"));
    const { createBookmarkTransfer } = await import(api.runtime.getURL("js/bookmark-transfer.js"));
    const check = (value, message) => {
      if (!value) throw new Error(message);
    };
    const role = config.browser;
    // 合并状态可能将删除记录放在节点表中，落盘后也可能单独存放。两种形态都必须保留旧编号的删除证据。
    const assertTransfer = (folderId, removedIds) => {
      const active = (node) => node && !node.deletedAt && !node.purgedAt;
      const links = Object.values(data.nodes).filter(
        (node) => active(node) && node.url === "https://example.invalid/new_chrome",
      );
      const parents = [...data.groups, ...Object.values(data.nodes).filter((node) => node.type === "folder")]
        .filter(active)
        .flatMap((parent) => (parent.children || parent.nodes || []).map((id) => ({ id, parentId: parent.id })));
      const placements = parents.filter(({ id }) => id === links[0]?.id || removedIds.includes(id));
      const missingDeletes = removedIds.filter((id) => {
        const old = data.nodes[id] || data._syncMeta?.nodeTombstones?.[id];
        return !old || active(old);
      });
      check(
        links.length === 1 &&
          placements.length === 1 &&
          placements[0].parentId === folderId &&
          placements[0].id === links[0].id &&
          !missingDeletes.length,
        "跨区移动归属或删除记录异常 " +
          JSON.stringify({ role, folderId, links: links.map((node) => node.id), placements, missingDeletes }),
      );
      return links[0].id;
    };
    await api.storage.local.set({
      homepage_data: config.fixture,
      homepage_sync_state: { docId: "doc_cross_isolated", status: "idle" },
      homepage_device_id: { deviceId: "dev_cross_" + config.browser },
    });
    let data = await storage.loadData();
    ids._setDeviceIdForTests("dev_cross_" + role);
    engine.initSyncEngine({
      getData: () => data,
      setData: (next) => {
        data = next;
      },
      saveLocal: (next, options) => storage.saveData(next, false, options),
    });
    const signal = (name) => fetch(config.coordinatorUrl + "/" + name, { method: "POST" });
    const wait = async (name) => {
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        if ((await (await fetch(config.coordinatorUrl + "/" + name)).json()).ready) return;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error("跨浏览器等待超时 " + name);
    };
    const barrier = async (phase) => {
      await signal(phase + "_" + role);
      await Promise.all([wait(phase + "_chrome"), wait(phase + "_firefox")]);
    };
    const save = async () => {
      data._syncMeta.lastWriteSource = "sync_meta";
      check(!(await storage.saveData(data)), "本地保存失败");
    };
    const add = (id) => {
      data.nodes[id] = {
        id,
        type: "item",
        title: id,
        url: "https://example.invalid/" + id,
        iconType: "letter",
        updatedAt: Date.now(),
      };
      data.groups[0].nodes.push(id);
    };
    check((await engine.pullNow("cross_seed")).ok, "初次拉取失败");
    add("new_" + role);
    await save();
    await barrier("edited");
    check((await engine.pushNow("cross_concurrent")).ok, "并发上传失败");
    await barrier("pushed");
    check((await engine.pullNow("cross_union")).ok, "合并并集失败");
    check(data.nodes.new_chrome && data.nodes.new_firefox, "跨浏览器丢失新增");
    checks.push("真实服务器并发新增收敛");
    const baseline = projection.collectPlacementSnapshot(data);
    operations.moveNodeToFolder(data, "move_item", role === "chrome" ? "folder_a" : "folder_b");
    projection.stampChangedPlacementClock(data, baseline, { deviceId: "dev_cross_" + role });
    if (role === "chrome") {
      operations.markNodeDeleted(data, "delete_item");
      data.groups[0].nodes = data.groups[0].nodes.filter((id) => id !== "delete_item");
    } else {
      const beforeDeleteMove = projection.collectPlacementSnapshot(data);
      operations.moveNodeToFolder(data, "delete_item", "folder_b");
      projection.stampChangedPlacementClock(data, beforeDeleteMove, { deviceId: "dev_cross_" + role });
    }
    await save();
    await barrier("moved");
    check((await engine.pushNow("cross_moves")).ok, "移动上传失败");
    await barrier("moves_pushed");
    await engine.pullNow("cross_moves_final");
    check(
      !data.nodes.delete_item || data.nodes.delete_item.deletedAt,
      "已删除书签复活 " + JSON.stringify(data.nodes.delete_item),
    );
    check(
      !data._syncMeta.nodeTombstones?.delete_item || data._syncMeta.nodeTombstones.delete_item.deletedAt > 0,
      "删除记录异常",
    );
    check(
      [...data.nodes.folder_a.children, ...data.nodes.folder_b.children].filter((id) => id === "move_item").length ===
        1,
      "移动归属重复",
    );
    checks.push("删除与移动并发唯一归属");
    if (role === "chrome") {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url, options) => {
        if (String(url).startsWith(config.syncUrl)) throw new TypeError("synthetic offline");
        return originalFetch(url, options);
      };
      add("offline_chrome");
      await save();
      check(!(await engine.pushNow("cross_offline")).ok, "离线推送意外成功");
      engine.cancelOutboxRetry();
      globalThis.fetch = originalFetch;
      const record = await api.storage.local.get("homepage_sync_outbox");
      record.homepage_sync_outbox[0].nextRetryAtMs = 0;
      await api.storage.local.set(record);
      check((await engine.flushOutbox()).ok, "离线补发失败");
      await signal("offline_recovered");
    } else await wait("offline_recovered");
    await engine.pullNow("cross_offline_union");
    check(data.nodes.offline_chrome, "离线编辑未合并");
    checks.push("离线恢复保全编辑");
    if (role === "chrome") {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url, options) => {
        if (String(url).startsWith(config.syncUrl)) throw new TypeError("跨区移动离线");
        return originalFetch(url, options);
      };
      const nativeRoot = (await api.bookmarks.getTree())[0].children.find((node) => !node.url && !node.unmodifiable);
      const transfer = createBookmarkTransfer({ api });
      await transfer.move({ direction: "to_browser", id: "new_chrome", targetId: nativeRoot.id });
      data = await storage.loadData();
      check(!(await engine.pushNow("cross_transfer_offline")).ok, "离线移动意外上传");
      engine.cancelOutboxRetry();
      const saved = (await api.bookmarks.getChildren(nativeRoot.id)).find(
        (node) => node.url === "https://example.invalid/new_chrome",
      );
      check(saved, "离线跨区移动丢失浏览器目标");
      const originalSet = api.storage.local.set.bind(api.storage.local);
      // 在目标已建立之后模拟首页来源写入失败，恢复必须复用已创建编号。
      const failing = createBookmarkTransfer({ api, saveHomepage: async () => "synthetic_interruption" });
      let interrupted = false;
      try {
        await failing.move({ direction: "to_homepage", id: saved.id, targetId: "folder_a" });
      } catch {
        interrupted = true;
      }
      check(interrupted, "未模拟到跨区移动中断");
      await createBookmarkTransfer({ api }).recover();
      data = await storage.loadData();
      const recovered = Object.values(data.nodes).filter((node) => node.url === "https://example.invalid/new_chrome");
      check(recovered.length === 1 && data.nodes.folder_a.children.includes(recovered[0].id), "移动恢复归属或数量异常");
      check(!(await engine.pushNow("cross_transfer_offline_again")).ok, "恢复后仍离线却上传成功");
      engine.cancelOutboxRetry();
      globalThis.fetch = originalFetch;
      const pending = await api.storage.local.get("homepage_sync_outbox");
      for (const job of pending.homepage_sync_outbox || []) job.nextRetryAtMs = 0;
      await originalSet(pending);
      check((await engine.flushOutbox()).ok, "跨区移动离线补发失败");
      await signal("transfer_recovered");
    } else await wait("transfer_recovered");
    check((await engine.pullNow("cross_transfer_final")).ok, "跨区移动恢复后拉取失败");
    const firstTransferId = assertTransfer("folder_a", ["new_chrome"]);
    checks.push("跨区离线移动中断重建后同步，唯一归属与墓碑保留");
    if (role === "firefox") {
      delete data.settings.syncDeviceSecret;
      delete data.settings.syncDeviceSecretUrl;
      await save();
      check((await engine.pushNow("cross_repair")).ok, "重新配对失败");
      check(data.settings.syncDeviceSecret, "未生成新设备凭据");
    }
    await barrier("repaired");
    checks.push("设备重新配对");
    if (role === "chrome") {
      check(
        (
          await engine.rotateE2eePassphrase({
            oldPassphrase: "synthetic-old-passphrase",
            newPassphrase: "synthetic-new-passphrase",
          })
        ).ok,
        "口令轮换失败",
      );
      await signal("rotated");
    } else {
      await wait("rotated");
      check(!(await engine.pullNow("cross_old_phrase")).ok, "旧口令仍能解密");
      data.settings.syncE2eePassphrase = "synthetic-new-passphrase";
      await save();
      check((await engine.pullNow("cross_new_phrase")).ok, "新口令未恢复");
    }
    checks.push("端到端加密口令轮换恢复");
    await barrier("all_done");
    let backgroundNodeId;
    if (role === "chrome") {
      await fetch(config.coordinatorUrl + "/offline/chrome", { method: "POST" });
      data = await storage.loadData();
      const current = data.nodes[firstTransferId];
      const root = (await api.bookmarks.getTree())[0].children.find((node) => !node.url && !node.unmodifiable);
      const transfer = createBookmarkTransfer({ api });
      await transfer.move({ direction: "to_browser", id: current.id, targetId: root.id });
      const exported = (await api.bookmarks.getChildren(root.id)).find((node) => node.url === current.url);
      await transfer.move({ direction: "to_homepage", id: exported.id, targetId: "folder_b" });
      data = await storage.loadData();
      backgroundNodeId = assertTransfer("folder_b", ["new_chrome", firstTransferId]);
      check(!(await engine.pushNow("cross_background_offline")).ok, "关闭首页前离线推送应失败");
      checks.push("离线跨区往返保存待办，全部首页关闭后交给后台恢复");
    } else {
      await wait("background_verified");
      check((await engine.pullNow("cross_background_final")).ok, "后台恢复后同伴拉取失败");
      assertTransfer("folder_b", ["new_chrome", firstTransferId]);
      checks.push("全部首页关闭后后台离线补发，同伴拉取保持唯一归属与墓碑");
    }
    engine.cancelOutboxRetry();
    engine.cancelScheduledPush();
    const popup = await import(api.runtime.getURL("popup.js"));
    const webTab = await api.tabs.create({ url: config.pageUrl, active: true });
    const deadline = Date.now() + 10000;
    let loadedTab;
    while (Date.now() < deadline) {
      loadedTab = await api.tabs.get(webTab.id);
      // 新标签初始空白页也可能报告 complete，必须等到目标网址的导航完成。
      if (loadedTab.status === "complete" && loadedTab.url === config.pageUrl) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    check(loadedTab?.status === "complete" && loadedTab.url === config.pageUrl, "目标网页加载超时");
    check(await popup.openBookmarkSidebar(loadedTab, data, "left"), "网页侧栏打开失败");
    await api.scripting.executeScript({
      target: { tabId: webTab.id },
      func: () => {
        setTimeout(
          () =>
            document
              .getElementById("homepage-bookmark-sidebar-root")
              ?.querySelector(".hp-menu-parent .hp-submenu .hp-folder")
              ?.click(),
          1000,
        );
      },
    });
    await fetch(config.reportUrl, {
      method: "POST",
      body: JSON.stringify({ browser: role, checks, backgroundNodeId, failure: null }),
    });
    const pages = await api.tabs.query({});
    await api.tabs.remove(
      pages.filter((tab) => tab.url?.startsWith(api.runtime.getURL("newtab.html"))).map((tab) => tab.id),
    );
  } catch (error) {
    await fetch(config.reportUrl, {
      method: "POST",
      body: JSON.stringify({ browser: config.browser, checks, failure: String(error) + "\n" + (error.stack || "") }),
    });
  }
})();
