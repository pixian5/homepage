// 仅注入临时扩展副本；使用全新浏览器配置与合成数据，不读取用户配置。
(async () => {
  const config = globalThis.HOMEPAGE_SMOKE;
  const dragFrame = new URL(location.href).searchParams.has("smoke-drag");
  const api = globalThis.browser || globalThis.chrome;
  const checks = [];
  const errors = [];
  const localSyncWarnings = [];
  let toastObserver;
  const originalConsoleError = console.error;
  console.error = (...args) => {
    errors.push(args.map((a) => a?.stack || a?.message || String(a)).join(" "));
    originalConsoleError?.apply(console, args);
  };
  window.addEventListener("error", (event) => errors.push(event.message));
  window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));
  const waitFor = async (predicate, label) => {
    // 保留最近等待步骤，浏览器整体超时时能区分具体阶段和启动故障。
    void fetch(config.reportUrl + "/progress", { method: "POST", body: JSON.stringify({ label }) }).catch(() => {});
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      let timeoutId;
      let result;
      try {
        result = await Promise.race([
          Promise.resolve()
            .then(predicate)
            .then((value) => ({ settled: true, value })),
          new Promise((resolve) => {
            timeoutId = setTimeout(() => resolve({ settled: false }), Math.max(1, deadline - Date.now()));
          }),
        ]);
      } finally {
        clearTimeout(timeoutId);
      }
      if (!result.settled) throw new Error(`等待判断超时：${label}；异步判断在阶段期限内未返回`);
      if (result.value) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error(`等待失败：${label}；脚本错误：${errors.join("；")}`);
  };
  // 诊断读取也必须有期限，避免它们再次被同一个未返回的浏览器接口卡住。
  const readForDiagnostics = async (operation) => {
    let timeoutId;
    try {
      return await Promise.race([
        Promise.resolve()
          .then(operation)
          .then(
            (value) => ({ status: "ok", value }),
            (error) => ({ status: "error", error: String(error) }),
          ),
        new Promise((resolve) => {
          timeoutId = setTimeout(() => resolve({ status: "timeout" }), 1000);
        }),
      ]);
    } finally {
      clearTimeout(timeoutId);
    }
  };
  const click = (selector) => {
    const element = document.querySelector(selector);
    if (!element || element.disabled) throw new Error(`不可点击：${selector}`);
    element.click();
  };
  const field = (id, value) => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`缺少字段：${id}`);
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const stored = async () => (await api.storage.local.get(config.storageKey))[config.storageKey];
  // 上一阶段的异步保存可能晚于页面更新。持续观察同一份快照，再据此构造下一阶段数据。
  const stableData = async (label) => {
    let snapshot;
    let stableSince;
    let data;
    await waitFor(async () => {
      data = await stored();
      const current = JSON.stringify(data);
      if (current !== snapshot) {
        snapshot = current;
        stableSince = Date.now();
      }
      return data && Date.now() - stableSince >= 400;
    }, label);
    return data;
  };
  const tile = () =>
    [...document.querySelectorAll("#grid .tile")].find((item) => item.textContent.includes("冒烟书签"));
  let failure = null;
  try {
    if (!dragFrame) {
      // 安装及启动事件可能各打开首页，整套修改数据的冒烟只由同一标签执行，重载后保留归属。
      const current = await api.tabs.getCurrent();
      let claim;
      for (let attempt = 0; attempt < 50; attempt++) {
        try {
          claim = await api.runtime.sendMessage({ type: "homepage_smoke_claim", tabId: current.id });
          if (claim) break;
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!claim) throw new Error("无法取得浏览器冒烟执行归属");
      if (!claim.claimed) return;
      await api.tabs.update(current.id, { active: true });
    }
    const reloaded = sessionStorage.getItem("smoke-reload") === "1";
    if (!reloaded && !dragFrame) await api.storage.local.set({ [config.storageKey]: config.fixture });
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = config.browser === "firefox" ? "js/app.ff.js" : "js/app.js";
      if (config.browser !== "firefox") script.type = "module";
      script.onload = resolve;
      script.onerror = () => reject(new Error("主应用脚本加载失败"));
      document.body.appendChild(script);
    });
    await waitFor(() => document.documentElement.dataset.homepageReady === "true", "首页初始化");
    // 子页面只运行产品入口，由父页面在两份相同读取基线上派发拖拽事件。
    if (dragFrame) return;
    checks.push("首页脚本执行");
    if (reloaded) {
      await waitFor(() => tile(), "刷新后书签恢复");
      if ((await stored()).settings.language !== "zh-CN") throw new Error("刷新后语言丢失");
      // 侧栏默认宽度可能随布局调整变化，刷新后按拖动时记录的实际宽度核对。
      const expectedSidebarWidth = sessionStorage.getItem("smoke-sidebar-width");
      if (!expectedSidebarWidth) throw new Error("缺少刷新前的侧栏宽度记录");
      await waitFor(
        () => document.getElementById("sidebarResizeHandle").getAttribute("aria-valuenow") === expectedSidebarWidth,
        "刷新后侧栏宽度恢复",
      );
      checks.push(...JSON.parse(sessionStorage.getItem("smoke-checks")), "刷新后数据与语言保留");
    } else {
      // 连续记录本机操作产生的远端合并警告，覆盖稍后才到达的存储监听回调。
      toastObserver = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.matches?.(".toast-warning") && /另一[设設]备|另一設備|another device/i.test(node.textContent))
              localSyncWarnings.push(node.textContent);
          }
        }
      });
      toastObserver.observe(document.getElementById("toastContainer"), { childList: true });
      if (config.browser === "chrome") {
        // 通过真实后台事件验收，页面只调用书签接口，不加载自动置顶模块。
        const root = (await api.bookmarks.getTree())[0].children.find((node) => !node.url && !node.unmodifiable);
        const folder = await api.bookmarks.create({ parentId: root.id, title: "新书签一次置顶验收" });
        const destination = await api.bookmarks.create({ parentId: root.id, title: "手动移动顺序验收" });
        const children = (id = folder.id) => api.bookmarks.getChildren(id);
        const assertOrder = async (expected, id = folder.id) => {
          const actual = (await children(id)).map((node) => node.id);
          if (JSON.stringify(actual) !== JSON.stringify(expected))
            throw new Error(`书签顺序异常：${JSON.stringify(actual)}`);
        };
        try {
          const first = await api.bookmarks.create({
            parentId: folder.id,
            title: "原有甲",
            url: config.pageUrl + "#a",
          });
          const second = await api.bookmarks.create({
            parentId: folder.id,
            title: "原有乙",
            url: config.pageUrl + "#b",
          });
          await waitFor(async () => (await children())[0]?.id === second.id, "第二条新收藏置顶");
          // 用户排好旧书签后再收藏，必须完整保留原相对顺序。
          await api.bookmarks.move(first.id, { parentId: folder.id, index: 0 });
          const newest = await api.bookmarks.create({
            parentId: folder.id,
            title: "新收藏",
            url: config.pageUrl + "#new",
          });
          await waitFor(async () => (await children())[0]?.id === newest.id, "新收藏后台置顶");
          await assertOrder([newest.id, first.id, second.id]);
          await api.bookmarks.move(newest.id, { parentId: folder.id, index: (await children()).length });
          await api.bookmarks.update(newest.id, { title: "用户调整后的新收藏" });
          await new Promise((resolve) => setTimeout(resolve, 200));
          await assertOrder([first.id, second.id, newest.id]);
          await api.bookmarks.move(newest.id, { parentId: destination.id, index: 0 });
          const later = await api.bookmarks.create({
            parentId: destination.id,
            title: "另一条新收藏",
            url: config.pageUrl + "#later",
          });
          await waitFor(async () => (await children(destination.id))[0]?.id === later.id, "另一文件夹新收藏置顶");
          await assertOrder([later.id, newest.id], destination.id);
          await assertOrder([first.id, second.id]);
          checks.push("浏览器新网址后台只置顶一次，手动调整和跨目录移动保留用户顺序");
        } finally {
          await api.bookmarks.removeTree(folder.id);
          await api.bookmarks.removeTree(destination.id);
        }
      }
      {
        const homeBefore = await stored();
        const nativeNode = (id) =>
          document.querySelector(
            `#browserBookmarksTree [data-bookmark-id="${id}"], #browserBookmarksGrid [data-id="${id}"]`,
          );
        await waitFor(() => !document.getElementById("browserBookmarks").classList.contains("hidden"), "原生书签入口");
        const nativeTree = await api.bookmarks.getTree();
        const parent =
          nativeTree[0].children.find(
            (node) => node.folderType === "bookmarks-bar" || node.id === "toolbar_____" || node.id === "1",
          ) || nativeTree[0].children.find((node) => !node.url && !node.unmodifiable);
        if (!parent) throw new Error("测试浏览器缺少可写书签根目录");
        const folder = await api.bookmarks.create({ parentId: parent.id, title: "原生书签实时验收" });
        const destination = await api.bookmarks.create({ parentId: parent.id, title: "实时移动目录" });
        const bookmark = await api.bookmarks.create({
          parentId: folder.id,
          title: "浏览器实时书签",
          url: config.pageUrl,
        });
        try {
          if (nativeNode(parent.id)) throw new Error("书签栏容器不应增加左侧层级");
          await waitFor(() => nativeNode(folder.id), "原生新增文件夹实时出现");
          nativeNode(folder.id).click();
          await waitFor(() => nativeNode(bookmark.id), "原生新增书签实时出现");
          await api.bookmarks.update(bookmark.id, { title: "已改名 <安全文本>" });
          await waitFor(
            () => nativeNode(bookmark.id)?.querySelector(".tile-title")?.textContent === "已改名 <安全文本>",
            "原生改名实时刷新",
          );
          if (nativeNode(bookmark.id).querySelector(".tile-title img")) throw new Error("原生书签标题未按文本渲染");
          const previousTheme = document.documentElement.dataset.theme;
          const contrastTile = nativeNode(bookmark.id);
          const previousTransition = contrastTile.style.getPropertyValue("transition");
          const previousTransitionPriority = contrastTile.style.getPropertyPriority("transition");
          // 对比度验收读取主题最终颜色，避免无头火狐节流绘制时停在旧主题的过渡起点。
          contrastTile.style.setProperty("transition", "none", "important");
          const luminance = (rgb) => {
            const linear = rgb.map((channel) => {
              const value = channel / 255;
              return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
            return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
          };
          try {
            for (const theme of ["light", "dark"]) {
              let themeMetrics = null;
              document.documentElement.dataset.theme = theme;
              // 等待主题变量应用后读取最终配色，并在失败时保留完整颜色诊断。
              try {
                await waitFor(() => {
                  const tileStyle = getComputedStyle(nativeNode(bookmark.id));
                  const titleStyle = getComputedStyle(nativeNode(bookmark.id).querySelector(".tile-title"));
                  const background = tileStyle.backgroundColor.match(/[\d.]+/g).map(Number);
                  const foreground = titleStyle.color.match(/[\d.]+/g).map(Number);
                  const alpha = background[3] ?? 1;
                  const contrasts = [0, 255].map((underlying) => {
                    const actualBackground = background
                      .slice(0, 3)
                      .map((channel) => channel * alpha + underlying * (1 - alpha));
                    const first = luminance(foreground.slice(0, 3));
                    const second = luminance(actualBackground);
                    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
                  });
                  themeMetrics = {
                    requestedTheme: theme,
                    appliedTheme: document.documentElement.dataset.theme || "",
                    tileBackground: tileStyle.backgroundColor,
                    titleColor: titleStyle.color,
                    alpha,
                    contrastOnBlack: contrasts[0],
                    contrastOnWhite: contrasts[1],
                    transitionProperty: tileStyle.transitionProperty,
                    transitionDuration: tileStyle.transitionDuration,
                  };
                  return contrasts.every((ratio) => ratio >= 4.5);
                }, `原生目录 ${theme} 主题文字对比度`);
              } catch (error) {
                throw new Error(String(error.message) + "；主题颜色诊断=" + JSON.stringify(themeMetrics));
              }
            }
          } finally {
            document.documentElement.dataset.theme = previousTheme;
            if (previousTransition)
              contrastTile.style.setProperty("transition", previousTransition, previousTransitionPriority);
            else contrastTile.style.removeProperty("transition");
          }
          const longTitle = "很长的浏览器书签标题".repeat(12);
          await api.bookmarks.update(bookmark.id, { title: longTitle });
          await waitFor(
            () => nativeNode(bookmark.id)?.querySelector(".tile-title")?.textContent === longTitle,
            "长书签标题刷新",
          );
          const nativePanel = document.getElementById("browserBookmarksPanel");
          if (nativePanel.scrollWidth > nativePanel.clientWidth + 1) throw new Error("浏览器书签目录出现横向溢出");
          checks.push("浏览器原生目录深浅主题对比度和长标题边界");
          const beforeIds = new Set((await api.tabs.query({})).map((tab) => tab.id));
          nativeNode(bookmark.id).dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }),
          );
          let openedTab;
          await waitFor(async () => {
            openedTab = (await api.tabs.query({})).find((tab) => !beforeIds.has(tab.id) && tab.url === config.pageUrl);
            return openedTab;
          }, "原生书签使用修饰键打开新标签");
          await api.tabs.remove(openedTab.id);
          await api.bookmarks.move(bookmark.id, { parentId: destination.id, index: 0 });
          await waitFor(() => !nativeNode(bookmark.id), "书签移动后旧目录即时移除");
          nativeNode(destination.id).click();
          await waitFor(() => nativeNode(bookmark.id), "移动后新目录显示书签");
          if (!document.getElementById("browserBookmarksGrid").contains(nativeNode(bookmark.id)))
            throw new Error("原生书签移动后归属异常");
          await api.bookmarks.remove(bookmark.id);
          await waitFor(() => !nativeNode(bookmark.id), "原生删除实时刷新");
          click("#btnToggleSidebar");
          const collapsedNode = nativeNode(destination.id);
          if (getComputedStyle(collapsedNode).display === "none") throw new Error("折叠侧栏丢失原生分组");
          collapsedNode.click();
          await waitFor(
            () =>
              !document.body.classList.contains("sidebar-collapsed") &&
              !document.getElementById("browserBookmarksPanel").classList.contains("hidden"),
            "折叠侧栏点击文件夹后展开",
          );
          const homeAfter = await stored();
          if (
            JSON.stringify(homeBefore.nodes) !== JSON.stringify(homeAfter.nodes) ||
            JSON.stringify(homeBefore.groups) !== JSON.stringify(homeAfter.groups)
          )
            throw new Error("实时浏览器书签意外写入主页书签库");
        } finally {
          await api.bookmarks.removeTree(folder.id);
          await api.bookmarks.removeTree(destination.id);
        }
        await waitFor(() => !nativeNode(folder.id) && !nativeNode(destination.id), "原生目录删除刷新");
        checks.push("浏览器原生书签实时增删改移、目录展开与点击打开");
        click("#groupTabs [data-group-id]");
        await waitFor(
          () => document.getElementById("browserBookmarksView").classList.contains("hidden"),
          "返回本程序书签",
        );
      }
      {
        const nativeTree = await api.bookmarks.getTree();
        const bar = nativeTree[0].children.find(
          (node) => node.folderType === "bookmarks-bar" || node.id === "toolbar_____" || node.id === "1",
        );
        if (!bar) throw new Error("缺少书签栏根目录");
        const transferFolder = await api.bookmarks.create({ parentId: bar.id, title: "跨区移动目录" });
        const nested = await api.bookmarks.create({ parentId: transferFolder.id, title: "嵌套跨区" });
        await api.bookmarks.create({ parentId: nested.id, title: "跨区网址", url: "https://example.invalid/transfer" });
        const sidebarNode = (id) => document.querySelector(`#browserBookmarksTree [data-bookmark-id="${id}"]`);
        const drag = (source, target) => {
          if (!source || !target) throw new Error("跨区拖拽缺少来源或目标");
          const transfer = new DataTransfer();
          source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
          target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
          target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
          source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
        };
        let imported;
        await waitFor(() => sidebarNode(transferFolder.id), "书签栏目录与默认同级出现");
        if (sidebarNode(bar.id)) throw new Error("书签栏不应作为额外层级");
        const programTab = document.querySelector("#groupTabs [data-group-id]");
        document.getElementById("toastContainer").replaceChildren();
        drag(sidebarNode(transferFolder.id), programTab);
        await waitFor(async () => {
          imported = Object.values((await stored()).nodes).find((node) => node.title === "跨区移动目录");
          return imported;
        }, "浏览器文件夹移入本程序");
        await waitFor(() => !sidebarNode(transferFolder.id), "浏览器来源目录已移除");
        await waitFor(
          () => document.querySelector("#toastContainer .toast-success")?.textContent === "书签已移动到目标分组",
          "浏览器移入本程序显示移动成功",
        );
        if (localSyncWarnings.length) throw new Error(`本机移动误报另一设备：${localSyncWarnings.join("；")}`);
        let data = await stored();
        if (data.nodes[imported.children[0]]?.title !== "嵌套跨区") throw new Error("导入丢失嵌套目录");
        await waitFor(
          () => document.querySelector(`#groupTabs [data-group-id="${imported.id}"]`),
          "程序侧栏出现移入目录",
        );
        const importedTab = document.querySelector(`#groupTabs [data-group-id="${imported.id}"]`);
        document.getElementById("toastContainer").replaceChildren();
        drag(importedTab, document.getElementById("browserBookmarksTree"));
        let exported;
        await waitFor(async () => {
          exported = (await api.bookmarks.getChildren(bar.id)).find((node) => node.title === "跨区移动目录");
          return exported;
        }, "本程序文件夹移回浏览器");
        await waitFor(async () => !(await stored()).nodes[imported.id], "程序来源写入删除墓碑");
        await waitFor(
          () => document.querySelector("#toastContainer .toast-success")?.textContent === "书签已移动到目标分组",
          "本程序移回浏览器显示移动成功",
        );
        if (localSyncWarnings.length) throw new Error(`本机移动误报另一设备：${localSyncWarnings.join("；")}`);
        const restored = (await api.bookmarks.getSubTree(exported.id))[0];
        if (restored.children[0]?.children[0]?.url !== "https://example.invalid/transfer")
          throw new Error("双向移动丢失嵌套网址");
        data = await stored();
        if (!data._syncMeta.nodeTombstones[imported.id]) throw new Error("程序来源缺少同步墓碑");
        await api.bookmarks.removeTree(exported.id);
        click("#groupTabs [data-group-id]");
        checks.push("书签栏同级分区及文件夹双向拖动保留层级与同步墓碑");
        checks.push("本机双向移动只提示移动成功，无另一设备合并误报");
        // 没有待办时重试应返回明确提示，不能把跳过当成完成移动。
        document.getElementById("toastContainer").replaceChildren();
        document.getElementById("bookmarkTransferStatus").classList.remove("hidden");
        click("#btnRetryBookmarkTransfer");
        await waitFor(
          () => document.querySelector("#toastContainer .toast-warning")?.textContent.includes("没有待重试的移动"),
          "无待办重试明确提示跳过",
        );
        if (
          [...document.querySelectorAll("#toastContainer .toast-success")].some((node) =>
            node.textContent.includes("已移动"),
          )
        )
          throw new Error("跳过重试仍错误显示移动完成");
        document.getElementById("bookmarkTransferStatus").classList.add("hidden");
        checks.push("无待办重试显示跳过提示，避免误报移动成功");
        // 注入未确认创建的持久记录，实际点击保留按钮，核对数量和用户标题。
        const transferId = crypto.randomUUID();
        const markerTitle = `【首页移动:${transferId}:one】保留测试`;
        const marked = await api.bookmarks.create({
          parentId: bar.id,
          title: markerTitle,
          url: "https://example.invalid/marker",
        });
        try {
          await api.storage.local.set({
            homepage_bookmark_transfer: {
              id: transferId,
              schemaVersion: 3,
              direction: "to_browser",
              targetId: bar.id,
              pendingCreate: { sourceId: "one", parentId: bar.id, marker: markerTitle },
            },
            ["homepage_bookmark_transfer_payload_" + transferId]: {
              source: { id: "one", type: "item", title: "保留测试", url: marked.url },
            },
          });
          document.getElementById("toastContainer").replaceChildren();
          document.getElementById("bookmarkTransferStatus").classList.remove("hidden");
          click("#btnCancelBookmarkTransfer");
          await waitFor(
            () => document.querySelector("#toastContainer .toast-warning")?.textContent.includes("1 项带临时标记"),
            "保留副本显示临时标记数量",
          );
          if ((await api.bookmarks.get(marked.id))[0].title !== markerTitle) throw new Error("保留副本时误改书签");
          if (config.captureMarker) {
            // 只在测试扩展页处于活动状态时捕获，等待提示入场动画完成。
            const tab = await api.tabs.getCurrent();
            await new Promise((resolve) => setTimeout(resolve, 400));
            if (!(await api.tabs.get(tab.id)).active) throw new Error("测试页未激活");
            const png = await api.tabs.captureVisibleTab(tab.windowId, { format: "png" });
            const response = await fetch(config.reportUrl + "/marker.png", {
              method: "POST",
              body: Uint8Array.from(atob(png.split(",")[1]), (char) => char.charCodeAt(0)),
            });
            if (!response.ok) throw new Error("保存截图失败");
          }
          checks.push("保留副本提示临时标记数量且不改写标题");
        } finally {
          await api.bookmarks.remove(marked.id);
        }
      }
      {
        const nativeTree = await api.bookmarks.getTree();
        const bar = nativeTree[0].children.find(
          (node) => node.folderType === "bookmarks-bar" || node.id === "toolbar_____" || node.id === "1",
        );
        const nativeFolder = await api.bookmarks.create({ parentId: bar.id, title: "右侧拖左侧目录" });
        const nativeLink = await api.bookmarks.create({
          parentId: nativeFolder.id,
          title: "浏览器右侧网址",
          url: "https://example.invalid/right-to-left-native",
        });
        const topLink = await api.bookmarks.create({
          parentId: bar.id,
          title: "胶囊网址验收",
          url: "https://example.invalid/capsule",
        });
        const sidebarNode = (id) => document.querySelector(`#browserBookmarksTree [data-bookmark-id="${id}"]`);
        const drag = (source, target, clientY) => {
          const transfer = new DataTransfer();
          source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
          target.dispatchEvent(
            new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer, clientY }),
          );
          target.dispatchEvent(
            new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer, clientY }),
          );
          source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
        };
        try {
          await waitFor(() => sidebarNode(topLink.id) && sidebarNode(nativeFolder.id), "左侧文件夹和网址形状准备");
          if (getComputedStyle(document.getElementById("btnBrowserBookmarks")).display !== "none")
            throw new Error("已授权侧栏仍显示浏览器书签标题入口");
          if (document.querySelector(".sidebar-navigation").innerText.includes("浏览器书签"))
            throw new Error("左侧仍显示浏览器书签文字");
          if (
            parseFloat(getComputedStyle(sidebarNode(nativeFolder.id)).borderRadius) >= 20 ||
            parseFloat(getComputedStyle(sidebarNode(topLink.id)).borderRadius) < 20
          )
            throw new Error("文件夹长方形和网址胶囊外观不符");
          sidebarNode(nativeFolder.id).click();
          await waitFor(
            () => document.querySelector(`#browserBookmarksGrid [data-id="${nativeLink.id}"] img`),
            "浏览器右侧卡片准备",
          );
          const nativeImage = document.querySelector(`#browserBookmarksGrid [data-id="${nativeLink.id}"] img`);
          if (nativeImage.draggable) throw new Error("右侧图片仍使用默认图片拖动");
          // 从图片派发拖动，验证事件最终由整张卡片处理。
          const destinationRect = sidebarNode(topLink.id).getBoundingClientRect();
          drag(nativeImage, sidebarNode(topLink.id), destinationRect.top + 2);
          await waitFor(
            async () => (await api.bookmarks.get(nativeLink.id))[0].parentId === bar.id,
            "浏览器右侧网址移到左侧同级",
          );
          const children = await api.bookmarks.getChildren(bar.id);
          if (
            children.findIndex((node) => node.id === nativeLink.id) >=
            children.findIndex((node) => node.id === topLink.id)
          )
            throw new Error("网址前方投放顺序不符");
          click("#groupTabs [data-group-id]");
          click("#btnAddGroup");
          let programFolder;
          await waitFor(async () => {
            programFolder = Object.values((await stored()).nodes).find(
              (node) => node.type === "folder" && !node.children.length && node.title === "新分组",
            );
            return programFolder;
          }, "本程序投放目录准备");
          click("#btnAdd");
          await waitFor(() => document.getElementById("fieldUrl"), "右侧网址新增窗口");
          field("fieldUrl", "https://example.invalid/right-to-left-program");
          field("fieldTitle", "程序右侧拖左侧");
          field("fieldIconType", "color");
          click("#btnSave");
          let programLink;
          await waitFor(async () => {
            programLink = Object.values((await stored()).nodes).find((node) => node.title === "程序右侧拖左侧");
            return programLink && document.querySelector(`#grid [data-id="${programLink.id}"] img`);
          }, "程序右侧卡片准备");
          drag(
            document.querySelector(`#grid [data-id="${programLink.id}"] img`),
            document.querySelector("#groupTabs [data-group-id]"),
            0,
          );
          await waitFor(async () => {
            const data = await stored();
            return (
              data.groups[0].nodes.includes(programLink.id) &&
              !data.nodes[programFolder.id].children.includes(programLink.id)
            );
          }, "程序右侧网址拖到左侧全部");
          click("#groupTabs [data-group-id]");
          await waitFor(() => document.querySelector(`#grid [data-id="${programLink.id}"] img`), "根目录卡片重绘");
          document.getElementById("toastContainer").replaceChildren();
          drag(
            document.querySelector(`#grid [data-id="${programLink.id}"] img`),
            sidebarNode(topLink.id),
            sidebarNode(topLink.id).getBoundingClientRect().bottom - 2,
          );
          let movedLink;
          await waitFor(async () => {
            movedLink = (await api.bookmarks.getChildren(bar.id)).find(
              (node) => node.url === "https://example.invalid/right-to-left-program",
            );
            return movedLink && !(await stored()).nodes[programLink.id];
          }, "程序右侧图片拖入左侧网址后方");
          await waitFor(
            () => document.querySelector("#toastContainer .toast-success")?.textContent === "书签已移动到目标分组",
            "右侧拖到左侧显示移动成功",
          );
          if (localSyncWarnings.length) throw new Error(`右侧拖左侧误报另一设备：${localSyncWarnings.join("；")}`);
          const inserted = await api.bookmarks.getChildren(bar.id);
          if (
            inserted.findIndex((node) => node.id === movedLink.id) !==
            inserted.findIndex((node) => node.id === topLink.id) + 1
          )
            throw new Error("程序右侧网址投放后位置不符");
          await api.bookmarks.remove(movedLink.id);
        } finally {
          await api.bookmarks.remove(nativeLink.id);
          await api.bookmarks.remove(topLink.id);
          await api.bookmarks.removeTree(nativeFolder.id);
          click("#groupTabs [data-group-id]");
        }
        checks.push("右侧图片拖入左侧文件夹根目录和网址前后，文件夹与网页形状区分");
      }
      {
        const handle = document.getElementById("sidebarResizeHandle");
        const sidebar = document.querySelector(".sidebar");
        const before = sidebar.getBoundingClientRect().width;
        const x = handle.getBoundingClientRect().left + 7;
        handle.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 41, button: 0, clientX: x }),
        );
        document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 41, clientX: x + 80 }));
        document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 41, clientX: x + 80 }));
        await waitFor(
          async () => (await api.storage.local.get("homepage_sidebar_width")).homepage_sidebar_width === before + 80,
          "拖动宽度落盘",
        );
        // 记录本次实际保存的宽度，供刷新后的恢复断言使用，避免把默认宽度写死。
        sessionStorage.setItem("smoke-sidebar-width", String(before + 80));
        if (Math.abs(sidebar.getBoundingClientRect().width - before - 80) > 1)
          throw new Error("侧栏拖动未改变实际宽度");
        await waitFor(
          () => document.getElementById("grid").scrollWidth <= document.getElementById("grid").clientWidth + 1,
          "调宽后右侧网格不溢出",
        );
        handle.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
        await waitFor(() => parseFloat(getComputedStyle(handle, "::after").opacity) > 0.9, "分界线鼠标进入后显示");
        handle.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
        await waitFor(() => parseFloat(getComputedStyle(handle, "::after").opacity) < 0.1, "分界线离开后隐藏");
        checks.push("侧栏分界线拖动调宽、保存及离开隐藏");
      }
      click("#btnSettings");
      await waitFor(() => document.getElementById("settingLanguage"), "设置面板打开");
      const previousLanguageField = document.getElementById("settingLanguage");
      field("settingLanguage", "en");
      await waitFor(() => document.querySelector("#btnAdd").textContent === "Add", "切换英文");
      await waitFor(async () => (await stored()).settings.language === "en", "英文设置落盘");
      await waitFor(() => document.getElementById("settingLanguage") !== previousLanguageField, "英文设置表单重建完成");
      field("settingLanguage", "zh-CN");
      await waitFor(async () => (await stored()).settings.language === "zh-CN", "中文设置落盘");
      checks.push("设置打开与中英文切换落盘");
      {
        await waitFor(
          () => document.getElementById("syncStatusLine")?.textContent.includes("待上传 0 项"),
          "同步队列数量显示",
        );
        const createUrl = URL.createObjectURL;
        const anchorClick = HTMLAnchorElement.prototype.click;
        let downloaded;
        let filename;
        URL.createObjectURL = (blob) => {
          downloaded = blob;
          return createUrl.call(URL, blob);
        };
        HTMLAnchorElement.prototype.click = function () {
          filename = this.download;
        };
        try {
          click("#btnSyncDiagnostics");
          await waitFor(() => filename?.startsWith("homepage-diagnostics-"), "诊断文件下载入口");
          const report = JSON.parse(await downloaded.text());
          if (
            report.schema !== "homepage.sync.diagnostics.v1" ||
            report.appVersion !== api.runtime.getManifest().version ||
            !Array.isArray(report.logs)
          )
            throw new Error("诊断文档结构或版本异常");
          filename = null;
          click("#btnExportMoveRecovery");
          await waitFor(
            () => filename?.startsWith("homepage-move-recovery-") && filename.endsWith(".html"),
            "导出移动恢复文件",
          );
          const recovery = await downloaded.text();
          if (
            !recovery.includes("NETSCAPE-Bookmark-file-1") ||
            !recovery.includes("https://example.invalid/right-to-left-program")
          )
            throw new Error("移动恢复文件缺少原始网址或标准书签结构");
          const input = document.getElementById("importBookmarksHtmlInput");
          const files = new DataTransfer();
          files.items.add(new File([recovery], "move-recovery.html", { type: "text/html" }));
          input.files = files.files;
          const confirmImport = window.confirm;
          try {
            window.confirm = () => false;
            input.dispatchEvent(new Event("change", { bubbles: true }));
            await waitFor(
              async () =>
                Object.values((await stored()).nodes).some(
                  (node) => node.url === "https://example.invalid/right-to-left-program",
                ),
              "通过设置导入恢复原始移动网址",
            );
          } finally {
            window.confirm = confirmImport;
          }
        } finally {
          URL.createObjectURL = createUrl;
          HTMLAnchorElement.prototype.click = anchorClick;
        }
        checks.push("同步队列显示与诊断导出完整入口");
        checks.push("设置导出最近移动恢复文件，可作为标准书签导入");
      }
      // 点击遮罩触发真实关闭处理，不直接调用内部控制器。
      click("#modalOverlay");
      await waitFor(() => document.querySelector("#modalOverlay").classList.contains("hidden"), "关闭设置");
      click("#btnAdd");
      await waitFor(() => document.getElementById("fieldUrl"), "新增面板");
      field("fieldUrl", "https://example.invalid/homepage-smoke");
      field("fieldTitle", "冒烟书签 <安全文本>");
      field("fieldIconType", "color");
      click("#btnSave");
      await waitFor(() => tile(), "新增书签显示");
      await waitFor(
        async () => Object.values((await stored()).nodes).some((node) => node.title === "冒烟书签 <安全文本>"),
        "新增落盘",
      );
      checks.push("新增书签与安全文本渲染");
      {
        const search = document.getElementById("topSearch");
        search.value = "mysq";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        await waitFor(() => document.querySelectorAll("#grid > .tile").length === 1, "拼音过滤");
        window.dispatchEvent(new Event("resize"));
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (search.value !== "mysq" || document.querySelectorAll("#grid > .tile").length !== 1)
          throw new Error("重绘后搜索条件丢失");
        search.value = "synthetic-no-results-271";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        await waitFor(
          () =>
            document.querySelectorAll("#grid > .tile").length === 0 &&
            !document.getElementById("emptyState").classList.contains("hidden"),
          "搜索无结果提示",
        );
        search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await waitFor(() => tile(), "清空搜索恢复卡片");
        checks.push("搜索重绘保持及无结果与清空恢复");
      }
      {
        const badHoverRules = [];
        for (const sheet of document.styleSheets) {
          let rules = [];
          try {
            rules = [...(sheet.cssRules || [])];
          } catch {
            continue;
          }
          for (const rule of rules) {
            const sel = rule.selectorText || "";
            if (!sel.includes(":hover")) continue;
            if (
              (sel.includes(".tile") || sel.includes(".icon-btn")) &&
              (rule.style?.transform || rule.style?.translate)
            ) {
              badHoverRules.push(`${sel} -> ${rule.style.transform || rule.style.translate}`);
            }
          }
        }
        if (badHoverRules.length) {
          throw new Error(`检测到可能引起悬停跳动的位移样式：${badHoverRules.join("；")}`);
        }
        checks.push("卡片与按钮 :hover 零位移校验");
      }
      {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
        );
        await waitFor(() => {
          const ov = document.getElementById("commandPaletteOverlay");
          return ov && !ov.classList.contains("hidden");
        }, "Cmd/Ctrl+K 命令面板打开");
        const cmdInput = document.getElementById("commandPaletteInput");
        if (!cmdInput) throw new Error("缺少命令面板输入框 #commandPaletteInput");
        cmdInput.value = "mysq";
        cmdInput.dispatchEvent(new Event("input", { bubbles: true }));
        await waitFor(
          () => (document.getElementById("commandPaletteList")?.textContent || "").includes("冒烟书签 <安全文本>"),
          "命令面板拼音检索命中新增书签",
        );
        cmdInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await waitFor(
          () => document.getElementById("commandPaletteOverlay")?.classList.contains("hidden"),
          "Escape 关闭命令面板",
        );
        checks.push("Cmd/Ctrl+K 命令面板检索与关闭");
      }
      tile().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 100, clientY: 100 }));
      await waitFor(() => !document.querySelector("#contextMenu").classList.contains("hidden"), "右键菜单");
      const remove = [...document.querySelectorAll("#contextMenu button")].find(
        (button) => button.textContent === "删除",
      );
      if (!remove) throw new Error("删除菜单缺失");
      remove.click();
      await waitFor(() => !tile(), "删除书签");
      const undo = [...document.querySelectorAll("#toastContainer button")].find(
        (button) => button.textContent === "撤销",
      );
      if (!undo) throw new Error("撤销按钮缺失");
      undo.click();
      await waitFor(() => tile(), "撤销恢复");
      await waitFor(
        async () => Object.values((await stored()).nodes).some((node) => node.title === "冒烟书签 <安全文本>"),
        "撤销落盘",
      );
      checks.push("右键删除与撤销落盘");
      if (localSyncWarnings.length) throw new Error(`本机操作误报另一设备：${localSyncWarnings.join("；")}`);
      {
        const data = await stableData("嵌套目录测试夹具写入前等待保存队列稳定");
        Object.assign(data.nodes, {
          smoke_navigation_parent: {
            id: "smoke_navigation_parent",
            type: "folder",
            title: "展开父目录",
            children: ["smoke_navigation_child"],
          },
          smoke_navigation_child: {
            id: "smoke_navigation_child",
            type: "folder",
            title: "双区查找目录",
            children: ["smoke_navigation_match", "smoke_navigation_other"],
          },
          smoke_navigation_match: {
            id: "smoke_navigation_match",
            type: "item",
            title: "双区查找网页",
            url: "https://navigation.invalid/match",
            iconType: "color",
          },
          smoke_navigation_other: {
            id: "smoke_navigation_other",
            type: "item",
            title: "目录完整内容",
            url: "https://navigation.invalid/other",
            iconType: "color",
          },
        });
        const rootGroup = data.groups.find((group) => group.id === "grp_all");
        if (!rootGroup) throw new Error("嵌套目录测试缺少全部书签根分组");
        rootGroup.nodes.push("smoke_navigation_parent");
        Object.assign(data.settings, { lastActiveGroupId: rootGroup.id, defaultGroupMode: "last" });
        data.lastUpdated = Math.max(Date.now(), data.lastUpdated + 1);
        await api.storage.local.set({ [config.storageKey]: data });
        try {
          await waitFor(async () => {
            const saved = await stored();
            return (
              saved?.nodes?.smoke_navigation_parent?.children?.includes("smoke_navigation_child") &&
              saved?.nodes?.smoke_navigation_child?.children?.includes("smoke_navigation_match") &&
              saved?.groups?.some(
                (group) => group.id === rootGroup.id && group.nodes?.includes("smoke_navigation_parent"),
              )
            );
          }, "嵌套目录测试夹具写入扩展存储");
        } catch (error) {
          const savedRead = await readForDiagnostics(stored);
          const saved = savedRead.value || null;
          throw new Error(
            String(error.message) +
              "；夹具存储诊断=" +
              JSON.stringify({
                storageReadStatus: savedRead.status,
                storageReadError: savedRead.error || null,
                fixtureLastUpdated: data.lastUpdated,
                storedLastUpdated: saved?.lastUpdated || 0,
                expectedRootGroupId: rootGroup.id,
                storedRootGroups: (saved?.groups || []).map((group) => ({ id: group.id, nodes: group.nodes || [] })),
                parent: saved?.nodes?.smoke_navigation_parent || null,
                child: saved?.nodes?.smoke_navigation_child || null,
              }),
          );
        }
        // 等当前冒烟页也完成跨页面存储重载，避免两个应用实例同时读取旧夹具。
        await waitFor(
          () => document.querySelector('[data-group-id="smoke_navigation_parent"]'),
          "当前冒烟页收到嵌套目录夹具",
        );
        const nativeRoot = (await api.bookmarks.getTree())[0].children.find(
          (node) => node.folderType === "bookmarks-bar" || node.id === "toolbar_____" || node.id === "1",
        );
        const nativeParent = await api.bookmarks.create({ parentId: nativeRoot.id, title: "原生展开父目录" });
        const nativeChild = await api.bookmarks.create({ parentId: nativeParent.id, title: "原生双区查找目录" });
        const nativeMatch = await api.bookmarks.create({
          parentId: nativeChild.id,
          title: "原生双区查找网页",
          url: "https://navigation.invalid/native",
        });
        const frame = document.createElement("iframe");
        frame.style.cssText = "position:fixed;left:0;top:0;width:1000px;height:720px;z-index:100;";
        let sequence = 0;
        const load = async () => {
          await new Promise((resolve) => {
            frame.onload = resolve;
            frame.src = `newtab.html?smoke-drag=navigation-${++sequence}`;
            if (!frame.isConnected) document.body.appendChild(frame);
          });
          await waitFor(() => frame.contentDocument.documentElement.dataset.homepageReady === "true", "导航页面初始化");
        };
        const node = (selector) => frame.contentDocument.querySelector(selector);
        const native = (id) => node(`#browserBookmarksTree [data-bookmark-id="${id}"]`);
        const search = async (query, homepageCount = query === "双区查找" ? 2 : 0) => {
          const input = node("#topSearch");
          input.value = query;
          input.dispatchEvent(new frame.contentWindow.Event("input", { bubbles: true }));
          await waitFor(
            () => node("#homepageSearchTitle").textContent.endsWith(`· ${homepageCount}`),
            "两区搜索数量更新",
          );
        };
        const touch = async (source, target, cancel = false) => {
          source.scrollIntoView({ block: "center" });
          const point = (element) => {
            const rect = element.getBoundingClientRect();
            return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
          };
          // 通过普通 DOM 事件携带浏览器触摸数据，兼容最低版本火狐缺少 Touch 构造器。
          const dispatch = (element, type, coordinates) => {
            const event = new frame.contentWindow.Event(type, { bubbles: true, cancelable: true });
            Object.defineProperties(event, {
              touches: { value: type === "touchend" || type === "touchcancel" ? [] : [coordinates] },
              changedTouches: { value: [coordinates] },
            });
            element.dispatchEvent(event);
          };
          dispatch(source, "touchstart", point(source));
          await waitFor(() => source.classList.contains("touch-dragging"), "真实长按激活触摸移动");
          target.scrollIntoView({ block: "center" });
          dispatch(frame.contentDocument, "touchmove", point(target));
          await waitFor(() => target.classList.contains("touch-drop-target"), "触摸跨区目标高亮");
          dispatch(frame.contentDocument, cancel ? "touchcancel" : "touchend", point(target));
        };
        try {
          localStorage.setItem("homepage_open_folder", "");
          localStorage.setItem("homepage_browser_view", "{}");
          await load();
          const parentSelector = '[data-group-id="smoke_navigation_parent"]';
          try {
            await waitFor(() => node(parentSelector), "嵌套父目录显示");
          } catch (error) {
            const savedRead = await readForDiagnostics(stored);
            const saved = savedRead.value || null;
            throw new Error(
              String(error.message) +
                "；父目录显示诊断=" +
                JSON.stringify({
                  pageReady: frame.contentDocument?.documentElement.dataset.homepageReady || "",
                  sidebarClasses: frame.contentDocument?.body?.className || "",
                  groupTabs: [...(frame.contentDocument?.querySelectorAll("#groupTabs [data-group-id]") || [])].map(
                    (tab) => ({ id: tab.dataset.groupId, label: tab.textContent }),
                  ),
                  storageReadStatus: savedRead.status,
                  storageReadError: savedRead.error || null,
                  parent: saved?.nodes?.smoke_navigation_parent || null,
                  rootGroups: (saved?.groups || []).map((group) => ({ id: group.id, nodes: group.nodes || [] })),
                }),
            );
          }
          const parentTab = node(parentSelector);
          const parentExpand = parentTab?.parentElement?.querySelector(".bookmark-expand");
          if (!parentExpand) throw new Error("嵌套父目录展开按钮未渲染");
          parentExpand.click();
          await waitFor(() => node('[data-group-id="smoke_navigation_child"]'), "本程序展开嵌套目录");
          node('[data-group-id="smoke_navigation_child"]').click();
          await waitFor(() => node('#grid [data-id="smoke_navigation_match"]'), "嵌套目录显示自身内容");
          await waitFor(
            async () => (await stored()).settings.lastActiveGroupId === "smoke_navigation_child",
            "选中嵌套目录状态落盘",
          );
          await load();
          try {
            await waitFor(
              () =>
                node('[data-group-id="smoke_navigation_child"]') && node('#grid [data-id="smoke_navigation_match"]'),
              "本程序展开状态和所选嵌套目录重开恢复",
            );
          } catch (error) {
            const savedRead = await readForDiagnostics(stored);
            const saved = savedRead.value || null;
            throw new Error(
              String(error.message) +
                "；嵌套目录恢复诊断=" +
                JSON.stringify({
                  pageReady: frame.contentDocument?.documentElement.dataset.homepageReady || "",
                  rememberedFolder: frame.contentWindow?.localStorage.getItem("homepage_open_folder") || "",
                  expandedFolders: frame.contentWindow?.localStorage.getItem("homepage_expanded_folders") || "",
                  activeGroupId: frame.contentDocument?.querySelector("#groupTabs .active")?.dataset.groupId || null,
                  parentVisible: Boolean(node(parentSelector)),
                  childVisible: Boolean(node('[data-group-id="smoke_navigation_child"]')),
                  nestedItemVisible: Boolean(node('#grid [data-id="smoke_navigation_match"]')),
                  storageReadStatus: savedRead.status,
                  storageReadError: savedRead.error || null,
                  rootGroupNodes: saved?.groups?.[0]?.nodes || null,
                  lastActiveGroupId: saved?.settings?.lastActiveGroupId || null,
                }),
            );
          }
          checks.push("本程序嵌套目录展开、正确导航及重开位置恢复");
          await waitFor(() => native(nativeParent.id), "原生目录加载");
          native(nativeParent.id).parentElement.querySelector(".bookmark-expand").click();
          await waitFor(() => native(nativeChild.id), "原生嵌套展开");
          native(nativeChild.id).click();
          await load();
          await waitFor(
            () => native(nativeChild.id) && node(`#browserBookmarksGrid [data-id="${nativeMatch.id}"]`),
            "浏览器展开状态和选中目录重开恢复",
          );
          checks.push("浏览器展开状态及所选目录重开恢复");
          await search("双区查找");
          await waitFor(
            () => node("#grid").children.length === 2 && node("#browserBookmarksGrid").children.length === 2,
            "全局搜索同时命中两区嵌套内容",
          );
          if (frame.contentWindow.getComputedStyle(node("#btnBatchDelete")).display === "none")
            throw new Error("浏览器目录开始搜索后本程序批量操作仍被隐藏");
          node('#grid [data-id="smoke_navigation_child"]').click();
          await waitFor(
            () => !node("#topSearch").value && node("#folderGrid").children.length === 2,
            "搜索结果打开目录显示完整内容",
          );
          await load();
          await waitFor(
            () => !node("#folderOverlay").classList.contains("hidden") && node("#folderGrid").children.length === 2,
            "程序覆盖层目录重开恢复",
          );
          // 搜索位于全屏文件夹覆盖层之后，先通过正常返回入口离开覆盖层。
          node("#btnCloseFolder").click();
          node("#btnCloseFolder").click();
          await search("双区查找");
          // 重开时两区分开刷新，首页数量已更新时，原生书签可能仍在加载。
          const nativeResult = `#browserBookmarksGrid [data-id="${nativeChild.id}"]`;
          await waitFor(() => node(nativeResult), "重开后原生目录搜索卡片渲染");
          node(nativeResult).click();
          await waitFor(
            () => !node("#topSearch").value && node(`#browserBookmarksGrid [data-id="${nativeMatch.id}"]`),
            "原生搜索结果打开目录结束搜索",
          );
          await search("navigation.invalid/match", 1);
          await waitFor(
            () =>
              node("#grid").children.length === 1 &&
              node("#browserBookmarksGrid").children.length === 0 &&
              node("#emptyState").classList.contains("hidden"),
            "仅本程序有搜索结果时隐藏共用空状态",
          );
          await search("navigation.invalid/native");
          await waitFor(
            () =>
              node("#grid").children.length === 0 &&
              node("#browserBookmarksGrid").children.length === 1 &&
              node("#emptyState").classList.contains("hidden"),
            "仅浏览器书签有搜索结果时隐藏共用空状态",
          );
          await search("没有任何匹配的测试查询");
          await waitFor(
            () =>
              node("#browserBookmarksTitle").textContent.endsWith("· 0") &&
              !node("#browserBookmarksGrid").children.length &&
              !node("#grid").children.length &&
              !node("#emptyState").classList.contains("hidden"),
            "两区搜索均无结果时显示共用空状态",
          );
          node("#topSearch").dispatchEvent(
            new frame.contentWindow.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          );
          checks.push("两区全局搜索分别命中、共用无结果提示、目录导航及清空恢复");
          node('#groupTabs [data-group-id="smoke_navigation_child"]').click();
          await waitFor(() => node('#grid [data-id="smoke_navigation_match"]'), "触摸来源准备");
          await touch(node('#grid [data-id="smoke_navigation_match"]'), native(nativeChild.id), true);
          if (!(await stored()).nodes.smoke_navigation_match) throw new Error("取消触摸仍移动了来源");
          checks.push("跨区触摸取消保留来源并清除高亮");
          await touch(node('#grid [data-id="smoke_navigation_match"]'), native(nativeChild.id));
          await waitFor(async () => !(await stored()).nodes.smoke_navigation_match, "程序触摸移入浏览器");
          const moved = (await api.bookmarks.getChildren(nativeChild.id)).find(
            (entry) => entry.url === "https://navigation.invalid/match",
          );
          if (!moved) throw new Error("触摸跨区移动缺少浏览器目标");
          // 等待拖拽后的点击抑制窗口结束，再打开浏览器目录。
          await new Promise((resolve) => setTimeout(resolve, 450));
          native(nativeChild.id).click();
          await waitFor(() => node(`#browserBookmarksGrid [data-id="${moved.id}"]`), "浏览器触摸来源准备");
          await touch(
            node(`#browserBookmarksGrid [data-id="${moved.id}"]`),
            node('[data-group-id="smoke_navigation_child"]'),
          );
          await waitFor(async () => {
            const saved = await stored();
            return saved.nodes.smoke_navigation_child.children.some(
              (id) => saved.nodes[id]?.url === "https://navigation.invalid/match",
            );
          }, "浏览器触摸移回程序嵌套目录");
          checks.push("两区真实长按事件双向移动与目标高亮");
          const navigation = node(".sidebar-navigation");
          if (navigation.scrollWidth > navigation.clientWidth + 1) throw new Error("展开后侧栏出现横向裁切");
          checks.push("两区展开后侧栏右侧边界完整");
        } finally {
          frame.remove();
          await api.bookmarks.removeTree(nativeParent.id);
          localStorage.setItem("homepage_open_folder", "");
          localStorage.setItem("homepage_browser_view", "{}");
        }
      }
      if (errors.length) throw new Error(errors.join("；"));
      if (config.pageUrl && api?.tabs?.create && api?.scripting?.executeScript) {
        const popupMod = await import(api.runtime.getURL("popup.js"));
        const webTab = await api.tabs.create({ url: config.pageUrl, active: false });
        let loadedTab = null;
        await waitFor(async () => {
          const cur = await api.tabs.get(webTab.id);
          if (cur?.status === "complete" && cur?.url === config.pageUrl) {
            loadedTab = cur;
            return true;
          }
          return false;
        }, "打开测试网页标签");

        // 1) 验证移除静态 content_scripts 后按需注入 content-toast.js（含二次注入 IIFE 幂等）
        const t1 = await popupMod.showToastInTab(loadedTab, "按需注入提示一", 14);
        const t2 = await popupMod.showToastInTab(loadedTab, "按需注入提示二", 15);
        if (!t1 || !t2) throw new Error(`按需注入 Toast 失败：t1=${t1}, t2=${t2}`);
        const [{ result: toastText }] = await api.scripting.executeScript({
          target: { tabId: loadedTab.id },
          func: () => document.getElementById("homepage-save-toast")?.textContent || "",
        });
        if (toastText !== "按需注入提示二") throw new Error(`Toast 文本异常：${toastText}`);

        // 2) 验证按需注入 bookmark-sidebar.js、侧栏添加书签落盘与 Escape 关闭
        const currentData = await stored();
        const opened = await popupMod.openBookmarkSidebar(loadedTab, currentData, "left");
        if (!opened) throw new Error("按需注入打开书签侧栏失败");
        const [{ result: sidebarMeta }] = await api.scripting.executeScript({
          target: { tabId: loadedTab.id },
          func: () => {
            const root = document.getElementById("homepage-bookmark-sidebar-root");
            const panels = root ? root.querySelectorAll(".hp-side").length : 0;
            const targetBtn = root?.querySelector(".hp-menu-parent .hp-submenu .hp-folder");
            targetBtn?.click();
            return { panels, clicked: !!targetBtn };
          },
        });
        if (sidebarMeta?.panels !== 1 || !sidebarMeta?.clicked) {
          throw new Error(`侧栏渲染或点击异常：${JSON.stringify(sidebarMeta)}`);
        }
        await waitFor(async () => {
          const [{ result: status }] = await api.scripting.executeScript({
            target: { tabId: loadedTab.id },
            func: () => {
              const root = document.getElementById("homepage-bookmark-sidebar-root");
              const okEl = root?.querySelector(".hp-status-ok");
              const titles = [...(root?.querySelectorAll(".hp-item .hp-title") || [])].map((el) => el.textContent);
              return { okText: okEl?.textContent || "", titles };
            },
          });
          return Boolean(status?.okText) && status.titles.includes("Smoke Target Page");
        }, "侧栏保存提示与列表即时刷新");
        await waitFor(
          async () => Object.values((await stored()).nodes).some((node) => node.url === config.pageUrl),
          "后台写入网页书签落盘",
        );
        await api.scripting.executeScript({
          target: { tabId: loadedTab.id },
          func: () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
        });
        await waitFor(async () => {
          const [{ result: exists }] = await api.scripting.executeScript({
            target: { tabId: loadedTab.id },
            func: () => Boolean(document.getElementById("homepage-bookmark-sidebar-root")),
          });
          return exists === false;
        }, "Escape 关闭书签侧栏");
        await api.tabs.remove(loadedTab.id).catch(() => {});
        checks.push("按需注入 Toast 与网页书签侧栏闭环");
      }
      // 通过同源 iframe 加载 popup.html，避免对扩展页调用 scripting.executeScript（MV3 禁止）。
      {
        const iframe = document.createElement("iframe");
        iframe.src = "popup.html";
        iframe.style.cssText = "position:fixed;left:-9999px;width:360px;height:520px;";
        await new Promise((resolve, reject) => {
          iframe.onload = resolve;
          iframe.onerror = () => reject(new Error("Popup 页面加载失败"));
          document.body.appendChild(iframe);
        });
        const pWin = iframe.contentWindow;
        const pDoc = iframe.contentDocument;
        if (!pWin || !pDoc) throw new Error("无法访问 Popup 同源文档");
        pWin.addEventListener("error", (event) => errors.push(`popup: ${event.message}`));
        pWin.addEventListener("unhandledrejection", (event) => errors.push(`popup: ${String(event.reason)}`));
        await waitFor(() => !pDoc.body.classList.contains("hidden"), "Popup body 显示");
        await waitFor(() => pDoc.getElementById("popupBookmarksTitle")?.textContent === "所有书签", "Popup 标题渲染");
        await waitFor(
          () =>
            pDoc.querySelectorAll("#bookmarkFolderMenu button").length >= 1 &&
            pDoc.querySelectorAll("#saveAllTabsFolderMenu button").length >= 1,
          "Popup 菜单分组渲染",
        );
        await waitFor(() => {
          const text = pDoc.getElementById("popupBookmarkList")?.textContent || "";
          return text.includes("冒烟书签 <安全文本>") && (!config.pageUrl || text.includes("Smoke Target Page"));
        }, "Popup 书签列表渲染");
        const emptyEl = pDoc.getElementById("empty");
        if (!emptyEl?.classList.contains("hidden")) {
          throw new Error(`Popup 意外显示空态提示：${emptyEl?.textContent || ""}`);
        }
        iframe.remove();
        checks.push("Popup 页面渲染与书签列表加载");
      }
      {
        const rootGroupId = (await stored()).groups[0].id;
        localStorage.setItem("homepage_open_folder", "");
        localStorage.setItem("homepage_browser_view", "{}");
        const smokeTab = await api.tabs.getCurrent();
        if (smokeTab?.id == null) throw new Error("无法取得并发拖拽冒烟标签页");
        const activationResult = await api.tabs.update(smokeTab.id, { active: true });
        await new Promise((resolve) => setTimeout(resolve, 250));
        const frames = [];
        const loadFrame = async (frame, role) => {
          await new Promise((resolve, reject) => {
            frame.onload = resolve;
            frame.onerror = () => reject(new Error("拖拽子页面加载失败"));
            frame.src = `newtab.html?smoke-drag=${role}`;
            if (!frame.isConnected) document.body.appendChild(frame);
          });
          try {
            await waitFor(
              () => frame.contentDocument?.documentElement.dataset.homepageReady === "true",
              "拖拽子页面初始化",
            );
          } catch (error) {
            const childDocument = frame.contentDocument;
            const smokeTabState = await api.tabs.get(smokeTab.id).catch(() => null);
            throw new Error(
              String(error.message) +
                "；子页诊断=" +
                JSON.stringify({
                  ready: childDocument?.documentElement.dataset.homepageReady || "",
                  title: childDocument?.title || "",
                  pageVisibility: document.visibilityState,
                  pageHasFocus: document.hasFocus(),
                  tabActive: smokeTabState?.active ?? null,
                  activationResultActive: activationResult?.active ?? null,
                  childVisibility: childDocument?.visibilityState || "",
                  bodyText: childDocument?.body.innerText?.slice(0, 500) || "",
                  scripts: [...(childDocument?.scripts || [])].map((script) => script.src.split("/").pop()),
                  loadedScripts: (frame.contentWindow.performance?.getEntriesByType("resource") || [])
                    .map((entry) => entry.name.split("/").pop())
                    .filter((name) => /app|storage|bookmark/.test(name))
                    .slice(-12),
                }),
            );
          }
          const rootTab = [...frame.contentDocument.querySelectorAll("#groupTabs [data-group-id]")].find(
            (tab) => tab.dataset.groupId === rootGroupId,
          );
          if (!rootTab) throw new Error("拖拽子页面缺少本程序根分组");
          rootTab.click();
        };
        try {
          for (const role of ["a", "b"]) {
            const frame = document.createElement("iframe");
            // 测试浏览器以无头方式运行，让两个子页并排绘制，避免完全重叠时相互遮挡。
            const left = role === "a" ? 0 : 400;
            frame.style.cssText = `position:fixed;left:${left}px;top:0;width:400px;height:720px;pointer-events:none;`;
            frames.push(frame);
            await loadFrame(frame, role);
          }
          const data = await stableData("并发拖动页面启动写入完成");
          const root = data.groups.find((group) => group.id === rootGroupId);
          if (!root) throw new Error("并发拖动测试缺少本程序根分组");
          const dragIds = ["smoke_drag_item", "smoke_drag_a", "smoke_drag_b"];
          for (const group of data.groups) group.nodes = group.nodes.filter((id) => !dragIds.includes(id));
          for (const node of Object.values(data.nodes)) {
            if (node.type === "folder") node.children = (node.children || []).filter((id) => !dragIds.includes(id));
          }
          Object.assign(data.nodes, {
            smoke_drag_item: {
              id: "smoke_drag_item",
              type: "item",
              title: "并发拖拽书签",
              url: "https://example.invalid/concurrent-drag",
              iconType: "color",
            },
            smoke_drag_a: { id: "smoke_drag_a", type: "folder", title: "拖拽 A", children: [], updatedAt: 1 },
            smoke_drag_b: { id: "smoke_drag_b", type: "folder", title: "拖拽 B", children: [], updatedAt: 1 },
          });
          root.nodes.push(...dragIds);
          data.lastUpdated = Math.max(Date.now(), data.lastUpdated + 1);
          await api.storage.local.set({ [config.storageKey]: data });
          try {
            await waitFor(async () => {
              const saved = await stored();
              return dragIds.every(
                (id) => saved.nodes[id] && saved.groups.find((group) => group.id === rootGroupId)?.nodes.includes(id),
              );
            }, "并发拖动测试数据落盘到根目录");
          } catch (error) {
            const saved = await stored();
            const placements = [
              ...saved.groups.map((group) => ({ id: group.id, nodes: group.nodes || [] })),
              ...Object.values(saved.nodes)
                .filter((node) => node.type === "folder")
                .map((node) => ({ id: node.id, nodes: node.children || [] })),
            ].map(({ id, nodes }) => ({ id, dragIds: nodes.filter((nodeId) => dragIds.includes(nodeId)) }));
            throw new Error(
              String(error.message) +
                "；归属诊断=" +
                JSON.stringify({
                  rootGroupId,
                  groupNodes: saved.groups.find((group) => group.id === rootGroupId)?.nodes || [],
                  nodes: dragIds.map((id) => ({ id, ...saved.nodes[id] })),
                  placements: placements.filter((placement) => placement.dragIds.length),
                  placementClocks: Object.fromEntries(
                    dragIds.map((id) => [id, saved._syncMeta?.placementClock?.[id] || null]),
                  ),
                }),
            );
          }
          for (const frame of frames) {
            const currentTab = await api.tabs.get(smokeTab.id).catch(() => null);
            // 超时前记录外层页面、两个子页和目标卡片状态，便于定位 Firefox 无头环境的等待阻塞。
            const baselineDiagnostics = {
              pageVisibility: document.visibilityState,
              pageHasFocus: document.hasFocus(),
              tabActive: currentTab?.active ?? null,
              activationResultActive: activationResult?.active ?? null,
              viewport: { width: window.innerWidth, height: window.innerHeight },
              frames: frames.map((candidate, index) => {
                const frameRect = candidate.getBoundingClientRect();
                const childDocument = candidate.contentDocument;
                const grid = childDocument?.getElementById("grid");
                return {
                  role: index === 0 ? "a" : "b",
                  rect: {
                    left: frameRect.left,
                    right: frameRect.right,
                    top: frameRect.top,
                    bottom: frameRect.bottom,
                  },
                  width: candidate.contentWindow?.innerWidth ?? null,
                  visibility: childDocument?.visibilityState || "",
                  ready: childDocument?.documentElement.dataset.homepageReady || "",
                  renderedCount: grid?.dataset.renderedCount || "",
                  dragNodes: dragIds.map((id) => ({
                    id,
                    rendered: Boolean(grid?.querySelector('.tile[data-id="' + id + '"]')),
                  })),
                };
              }),
            };
            const baselineWaitLabel = "两页加载相同并发拖动基线 " + JSON.stringify(baselineDiagnostics);
            await waitFor(
              () => dragIds.every((id) => frame.contentDocument.querySelector('#grid .tile[data-id="' + id + '"]')),
              baselineWaitLabel,
            );
          }
          // 两次事件在同一任务内派发，保存链在两页都已编辑后才进入异步写盘。
          for (const [index, frame] of frames.entries()) {
            const win = frame.contentWindow;
            const source = frame.contentDocument.querySelector('#grid .tile[data-id="smoke_drag_item"]');
            const targetId = index === 0 ? "smoke_drag_a" : "smoke_drag_b";
            const target = frame.contentDocument.querySelector(`#grid .tile[data-id="${targetId}"]`);
            if (!source || !target) throw new Error("拖拽卡片未渲染");
            const rect = target.querySelector(".tile-icon").getBoundingClientRect();
            const transfer = new win.DataTransfer();
            source.dispatchEvent(new win.DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
            target.dispatchEvent(
              new win.DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }),
            );
            target.dispatchEvent(
              new win.DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                dataTransfer: transfer,
                clientX: rect.left + rect.width / 2,
                clientY: rect.top + rect.height / 2,
              }),
            );
            source.dispatchEvent(new win.DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
          }
          try {
            await waitFor(async () => {
              const saved = await stored();
              return saved.nodes.smoke_drag_a.updatedAt > 1 && saved.nodes.smoke_drag_b.updatedAt > 1;
            }, "两页拖拽均已保存");
          } catch (error) {
            const [savedRead, tabRead] = await Promise.all([
              readForDiagnostics(stored),
              readForDiagnostics(() => api.tabs.get(smokeTab.id)),
            ]);
            const saved = savedRead.value || null;
            const activeTab = tabRead.value || null;
            throw new Error(
              String(error.message) +
                "；并发拖拽诊断=" +
                JSON.stringify({
                  pageVisibility: document.visibilityState,
                  pageHasFocus: document.hasFocus(),
                  tabActive: activeTab?.active ?? null,
                  activationResultActive: activationResult?.active ?? null,
                  storageReadStatus: savedRead.status,
                  storageReadError: savedRead.error || null,
                  tabReadStatus: tabRead.status,
                  folderUpdates: {
                    smoke_drag_a: saved?.nodes?.smoke_drag_a?.updatedAt ?? null,
                    smoke_drag_b: saved?.nodes?.smoke_drag_b?.updatedAt ?? null,
                  },
                  placement: saved?._syncMeta?.placementClock?.smoke_drag_item || null,
                  frames: frames.map((frame, index) => ({
                    role: index === 0 ? "a" : "b",
                    ready: frame.contentDocument?.documentElement.dataset.homepageReady || "",
                    visibility: frame.contentDocument?.visibilityState || "",
                    width: frame.contentWindow?.innerWidth ?? null,
                    renderedCount: frame.contentDocument?.getElementById("grid")?.dataset.renderedCount || "",
                    source: Boolean(frame.contentDocument?.querySelector('#grid .tile[data-id="smoke_drag_item"]')),
                    targetA: Boolean(frame.contentDocument?.querySelector('#grid .tile[data-id="smoke_drag_a"]')),
                    targetB: Boolean(frame.contentDocument?.querySelector('#grid .tile[data-id="smoke_drag_b"]')),
                  })),
                  recentErrors: errors.slice(-8),
                }),
            );
          }
          const saved = await stored();
          const locations = [
            ...saved.groups.map((group) => ({ id: group.id, list: group.nodes })),
            ...Object.values(saved.nodes)
              .filter((node) => node.type === "folder")
              .map((node) => ({ id: node.id, list: node.children })),
          ].flatMap(({ id, list }) => list.filter((nodeId) => nodeId === "smoke_drag_item").map(() => id));
          if (locations.length !== 1 || !["smoke_drag_a", "smoke_drag_b"].includes(locations[0])) {
            throw new Error(`并发拖拽归属异常：${JSON.stringify(locations)}`);
          }
          if (saved._syncMeta.placementClock.smoke_drag_item.parentId !== locations[0]) {
            throw new Error("并发拖拽位置时钟与实际归属不一致");
          }
          for (const [index, frame] of frames.entries()) {
            await loadFrame(frame, `reload-${index}`);
            frame.contentDocument.querySelector(`#grid .tile[data-id="${locations[0]}"]`).click();
            await waitFor(
              () => frame.contentDocument.querySelector('#folderGrid .tile[data-id="smoke_drag_item"]'),
              "重载后书签仍在获胜文件夹",
            );
          }
          checks.push("扩展双页拖拽事件并发保存与重载唯一归属");
          // 两个重载页刚打开了获胜目录。结束它们的生命周期，避免继续写入旧导航和布局。
          for (const child of frames) child.remove();
          const layoutData = await stableData("布局测试写入前等待拖动页面保存稳定");
          localStorage.setItem("homepage_open_folder", "");
          const layoutRoot = layoutData.groups.find((group) => group.id === rootGroupId);
          if (!layoutRoot) throw new Error("布局测试缺少本程序根分组");
          Object.assign(layoutData.settings, {
            gridDensity: "spacious",
            fontSize: 24,
            lastTileSize: 160,
            fixedLayout: true,
            fixedCols: 8,
          });
          for (let index = 0; index < 30; index++) {
            const id = "smoke_layout_" + index;
            layoutData.nodes[id] = {
              id,
              type: "item",
              title: "布局验收长标题 " + index,
              url: "https://layout.invalid/" + index,
              iconType: "color",
            };
            layoutRoot.nodes.push(id);
          }
          layoutData.lastUpdated = Math.max(Date.now(), layoutData.lastUpdated + 1);
          await api.storage.local.set({ [config.storageKey]: layoutData });
          const layoutCount = (data) =>
            data?.groups
              .find((group) => group.id === rootGroupId)
              ?.nodes.filter((id) => id.startsWith("smoke_layout_") && data.nodes[id]).length ?? 0;
          await waitFor(async () => layoutCount(await stored()) === 30, "布局测试的 30 张卡片写入根分组");
          const frame = frames[0];
          // 火狐会节流视口外 iframe 的动画帧；无界面测试将布局探针放入可绘制区域。
          frame.style.left = "0px";
          frame.style.top = "0px";
          frame.style.width = "1000px";
          await loadFrame(frame, "layout");
          for (const width of [1680, 1280, 900, 772, 720, 375]) {
            frame.style.width = width + "px";
            const grid = frame.contentDocument.getElementById("grid");
            try {
              await waitFor(() => grid.querySelectorAll('[data-id^="smoke_layout_"]').length === 30, "缩放后卡片渲染");
            } catch (error) {
              const read = await readForDiagnostics(stored);
              throw new Error(
                error.message +
                  "；布局诊断=" +
                  JSON.stringify({
                    width,
                    storageStatus: read.status,
                    savedCards: layoutCount(read.value),
                    savedAt: read.value?.lastUpdated,
                    fixtureAt: layoutData.lastUpdated,
                    folder: localStorage.getItem("homepage_open_folder"),
                    rendered: grid.dataset.renderedCount,
                    visibleCards: grid.querySelectorAll('[data-id^="smoke_layout_"]').length,
                  }),
              );
            }
            await waitFor(
              () => !frame.contentDocument.getElementById("browserBookmarks").classList.contains("hidden"),
              "浏览器书签区域可见",
            );
            const homepageBookmarks = frame.contentDocument.querySelector(".homepage-bookmarks");
            // 搜索和工具栏共用顶部按钮样式，保留边界及内容尺寸以区分换行、裁切和越界。
            for (const button of frame.contentDocument.querySelectorAll(".top-actions .icon-btn")) {
              if (!button.clientWidth) continue;
              const rect = button.getBoundingClientRect();
              if (
                button.scrollHeight > button.clientHeight + 1 ||
                button.scrollWidth > button.clientWidth + 1 ||
                rect.left < -1 ||
                rect.right > width + 1
              ) {
                const style = frame.contentWindow.getComputedStyle(button);
                const details = {
                  width,
                  id: button.id,
                  client: [button.clientWidth, button.clientHeight],
                  scroll: [button.scrollWidth, button.scrollHeight],
                  edges: [rect.left, rect.right],
                  fontSize: style.fontSize,
                  lineHeight: style.lineHeight,
                  padding: style.padding,
                };
                throw new Error("顶部按钮文字溢出 " + JSON.stringify(details));
              }
            }
            const browserBookmarks = frame.contentDocument.getElementById("browserBookmarks");
            const addGroup = frame.contentDocument.getElementById("btnAddGroup");
            if (
              homepageBookmarks.nextElementSibling !== browserBookmarks ||
              !homepageBookmarks.contains(addGroup) ||
              !homepageBookmarks.querySelector('[data-group-id="smoke_drag_a"]') ||
              !homepageBookmarks.querySelector('[data-group-id="smoke_drag_b"]')
            )
              throw new Error("浏览器书签未放在全部本程序分组及新增入口之后");
            const programRect = homepageBookmarks.getBoundingClientRect();
            const browserRect = browserBookmarks.getBoundingClientRect();
            if (width > 720 ? programRect.bottom > browserRect.top + 1 : programRect.right > browserRect.left + 1)
              throw new Error(`宽度 ${width} 下浏览器书签显示顺序异常`);
            if (width <= 720) {
              const toggleRect = frame.contentDocument.getElementById("browserBookmarksPanel").getBoundingClientRect();
              const sidebarRect = frame.contentDocument.querySelector(".sidebar").getBoundingClientRect();
              if (toggleRect.top < sidebarRect.top - 1) throw new Error(`宽度 ${width} 下浏览器书签入口被裁切`);
            }
            let metrics;
            try {
              await waitFor(() => {
                const style = frame.contentWindow.getComputedStyle(grid);
                const right = grid.getBoundingClientRect().left + grid.clientWidth - parseFloat(style.paddingRight);
                metrics = {
                  width,
                  clientWidth: grid.clientWidth,
                  scrollWidth: grid.scrollWidth,
                  right,
                  maxTileRight: Math.max(...[...grid.children].map((tile) => tile.getBoundingClientRect().right)),
                  columns: style.gridTemplateColumns,
                  inlineColumns: grid.style.gridTemplateColumns,
                  gap: style.columnGap,
                  padding: style.padding,
                  innerWidth: frame.contentWindow.innerWidth,
                  bodyWidth: frame.contentDocument.body.clientWidth,
                };
                return grid.scrollWidth <= grid.clientWidth + 1 && metrics.maxTileRight <= right + 1;
              }, `宽度 ${width} 下重绘完成且右侧卡片完整`);
            } catch (error) {
              throw new Error(error.message + " " + JSON.stringify(metrics));
            }
          }
          checks.push("六种窗口宽度下工具栏文字与大字号固定八列右侧完整显示");
          checks.push("浏览器书签在全部本程序分组和新增入口之后");
          if (api.tabs?.setZoom) {
            const currentTab = await api.tabs.getCurrent();
            for (const factor of [1.25, 1.5, 2, 1]) {
              await api.tabs.setZoom(currentTab.id, factor);
              await waitFor(() => {
                const grid = document.getElementById("grid");
                return grid.scrollWidth <= grid.clientWidth + 1;
              }, "浏览器显示缩放 " + factor);
            }
            checks.push("浏览器125至200百分比显示缩放");
          }
        } finally {
          for (const frame of frames) frame.remove();
        }
      }
      if (errors.length) throw new Error(errors.join("；"));
      sessionStorage.setItem("smoke-checks", JSON.stringify(checks));
      sessionStorage.setItem("smoke-reload", "1");
      location.reload();
      return;
    }
    if (errors.length) throw new Error(errors.join("；"));
  } catch (error) {
    failure = `${error?.message || error}\n${error?.stack || ""}`;
  } finally {
    toastObserver?.disconnect();
  }
  await fetch(config.reportUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ browser: config.browser, checks: [...new Set(checks)], failure }),
  });
})();
