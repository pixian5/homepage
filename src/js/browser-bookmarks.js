/** 浏览器原生书签的实时侧栏，只在页面内保存读取快照。 */

import { createGridRenderer } from "./grid-renderer.js";
import { matchesSearchQuery } from "./pinyin-match.js";
import { callExtensionApi, normalizeUrl } from "./shared-utils.js";

var HomepageBrowserBookmarks = (() => {
  function createBrowserBookmarks({
    api,
    elements,
    t,
    openBookmark,
    expandSidebar,
    getSettings = () => ({}),
    iconManager,
    getHomepageDrag,
    getSearchQuery = () => "",
    onEmptyStateChanged = () => {},
    moveAcross,
    onMoveError = () => {},
    selectNative = () => {},
    touchDrag,
    onNavigate = () => {},
    doc = document,
    logger = console,
  }) {
    const { section, toggle, panel, tree, status, retry, view, grid, back, title, homepageGrid } = elements;
    let nativeTree = [];
    let toolbarId = null;
    let selectedId = null;
    let active = false;
    const bookmarkListeners = [];
    const permissionListeners = [];
    let roots = [];
    let granted = false;
    let expanded = false;
    let started = false;
    let busy = false;
    let dirty = false;
    let generation = 0;
    let readPromise = null;
    let timer = null;
    let importing = false;
    let statusKey = "browserBookmarks.permission";
    const expandedIds = new Set();
    let rememberedId = null;
    try {
      const preference = JSON.parse(globalThis.localStorage?.getItem("homepage_browser_view") || "{}");
      for (const id of preference.expandedIds || []) expandedIds.add(id);
      rememberedId = preference.active ? preference.selectedId : null;
    } catch {}

    function saveView() {
      try {
        globalThis.localStorage?.setItem(
          "homepage_browser_view",
          JSON.stringify({ expandedIds: [...expandedIds], active, selectedId }),
        );
      } catch (error) {
        logger.warn("[bookmarks] 目录偏好保存失败", error?.message);
      }
    }

    function searchNodes() {
      const query = getSearchQuery().trim();
      const result = [];
      function visit(nodes) {
        for (const node of nodes) {
          if (node.type === "separator") continue;
          if ((!node.url || normalizeUrl(node.url)) && matchesSearchQuery(node.title, node.url, query))
            result.push(node);
          visit(node.children || []);
        }
      }
      visit(roots);
      return result;
    }

    function listen(event, handler, cleanups) {
      if (!event?.addListener) return;
      event.addListener(handler);
      cleanups.push(() => event.removeListener(handler));
    }

    function clearListeners(cleanups) {
      for (const cleanup of cleanups.splice(0)) cleanup();
    }

    function updateLabels() {
      toggle.textContent = "☆";
      toggle.classList.toggle("hidden", granted);
      toggle.dataset.short = t("browserBookmarks.short");
      toggle.setAttribute("aria-label", t(granted ? "browserBookmarks.title" : "browserBookmarks.permission"));
      toggle.title = t("browserBookmarks.permission");
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.disabled = busy;
      panel.classList.toggle("hidden", !expanded);
      status.textContent = statusKey ? t(statusKey) : "";
      status.classList.toggle("hidden", !statusKey);
      retry.textContent = t("browserBookmarks.retry");
      retry.classList.toggle("hidden", statusKey !== "browserBookmarks.failed");
      tree.setAttribute("aria-label", t("browserBookmarks.title"));
      for (const control of tree.querySelectorAll("[data-bookmark-i18n]")) {
        control.textContent = t(control.dataset.bookmarkI18n);
      }
      section.setAttribute("aria-busy", String(busy || !!readPromise));
      if (back) back.textContent = t("folder.back");
      const moveMessage = doc.getElementById?.("bookmarkTransferMessage");
      if (moveMessage) moveMessage.textContent = t("browserBookmarks.moveFailed");
      const retryMove = doc.getElementById?.("btnRetryBookmarkTransfer");
      if (retryMove) retryMove.textContent = t("browserBookmarks.retryMove");
      const cancelMove = doc.getElementById?.("btnCancelBookmarkTransfer");
      if (cancelMove) cancelMove.textContent = t("browserBookmarks.keepCopies");
      const exportMove = doc.getElementById?.("btnExportBookmarkTransfer");
      if (exportMove) exportMove.textContent = t("browserBookmarks.exportRecovery");
    }

    function renderNodes(nodes, parent) {
      for (const node of nodes) {
        if (node.type === "separator") continue;
        const url = node.url ? normalizeUrl(node.url) : "";
        if (node.url && !url) continue;
        const item = doc.createElement("li");
        const control = doc.createElement(url ? "a" : "button");
        control.className = "group-tab browser-bookmark-entry";
        if (!url) control.classList.add("sidebar-folder");
        control.dataset.nodeKind = url ? "item" : "folder";
        control.dataset.bookmarkId = node.id;
        control.dataset.short = (node.title || "?").slice(0, 1);
        control.textContent = node.title || (url ? url : t("browserBookmarks.untitledFolder"));
        if (!node.title && !url) control.dataset.bookmarkI18n = "browserBookmarks.untitledFolder";
        control.title = url ? `${node.title || url}\n${url}` : control.textContent;
        if (url) {
          control.href = url;
          const open = (event) => {
            if (touchDrag?.isClickSuppressed()) {
              event.preventDefault();
              return;
            }
            if (event.type === "auxclick" && event.button !== 1) return;
            event.preventDefault();
            openBookmark(url, event);
          };
          control.addEventListener("click", open);
          control.addEventListener("auxclick", open);
        } else {
          control.type = "button";
          control.classList.toggle("active", active && selectedId === node.id);
          control.addEventListener("click", (event) => {
            if (touchDrag?.isClickSuppressed()) {
              event.preventDefault();
              return;
            }
            openFolder(node.id);
          });
        }
        bindNativeDrag(control, node, true);
        touchDrag?.bindNativeTouchEvents(control, node);
        if (!url && node.children?.length) {
          const expand = doc.createElement("button");
          expand.type = "button";
          expand.className = "bookmark-expand";
          expand.textContent = expandedIds.has(node.id) ? "▾" : "▸";
          expand.setAttribute("aria-label", `${t("browserBookmarks.expandFolder")} ${control.textContent}`);
          expand.setAttribute("aria-expanded", String(expandedIds.has(node.id)));
          expand.addEventListener("click", () => {
            if (expandedIds.has(node.id)) expandedIds.delete(node.id);
            else expandedIds.add(node.id);
            saveView();
            renderTree();
          });
          item.appendChild(expand);
          item.classList.add("has-expand");
        }
        item.appendChild(control);
        if (!url && expandedIds.has(node.id)) {
          const children = doc.createElement("ul");
          children.className = "browser-bookmark-list nested";
          renderNodes(node.children || [], children);
          item.appendChild(children);
        }
        parent.appendChild(item);
      }
    }

    function renderTree() {
      const focusId = doc.activeElement?.dataset?.bookmarkId;
      const list = doc.createElement("ul");
      list.className = "browser-bookmark-list";
      renderNodes(roots, list);
      tree.replaceChildren(list);
      if (!list.children.length && granted && !statusKey) statusKey = "browserBookmarks.empty";
      if (focusId) {
        const target = Array.from(tree.querySelectorAll("[data-bookmark-id]")).find(
          (control) => control.dataset.bookmarkId === focusId,
        );
        (target || toggle).focus({ preventScroll: true });
      }
      updateLabels();
      renderActive();
    }

    function findNode(id, nodes = nativeTree) {
      for (const node of nodes) {
        if (node.id === id) return node;
        const child = findNode(id, node.children || []);
        if (child) return child;
      }
      return null;
    }

    const nativeDragType = "application/x-homepage-browser-bookmark";
    let draggedNativeId = null;
    function bindNativeDrag(control, node, sidebar = false) {
      const isSystem =
        !node.parentId ||
        node.folderType ||
        ["0", "1", "2", "3", "root________", "toolbar_____", "menu________", "unfiled_____", "mobile______"].includes(
          node.id,
        );
      control.draggable = !isSystem && !node.unmodifiable;
      control.addEventListener("dragstart", (event) => {
        if (!control.draggable) {
          event.preventDefault();
          return;
        }
        draggedNativeId = node.id;
        event.dataTransfer?.setData(nativeDragType, node.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      });
      control.addEventListener("dragend", () => {
        draggedNativeId = null;
      });
      bindNativeDrop(control, (event) => {
        if (!sidebar) return { parentId: node.url ? node.parentId : node.id };
        const rect = control.getBoundingClientRect();
        const offset = (event.clientY - rect.top) / Math.max(1, rect.height);
        const siblings = findNode(node.parentId)?.children || [];
        const nodeIndex = siblings.findIndex((child) => child.id === node.id);
        if (!node.url && offset >= 0.25 && offset <= 0.75) return { parentId: node.id };
        return { parentId: node.parentId, index: Math.max(0, nodeIndex) + (offset >= 0.5 ? 1 : 0) };
      });
    }

    function bindNativeDrop(control, parent) {
      control.addEventListener("dragover", (event) => {
        if (
          !getHomepageDrag?.() &&
          !draggedNativeId &&
          !Array.from(event.dataTransfer?.types || []).some((type) =>
            [nativeDragType, "application/x-homepage-node"].includes(type),
          )
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        const destination = parent(event);
        control.classList.toggle("drop-target", !Number.isInteger(destination?.index));
        control.classList.toggle(
          "drop-before",
          Number.isInteger(destination?.index) &&
            event.clientY < control.getBoundingClientRect().top + control.getBoundingClientRect().height / 2,
        );
        control.classList.toggle(
          "drop-after",
          Number.isInteger(destination?.index) && !control.classList.contains("drop-before"),
        );
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      });
      const clear = () => control.classList.remove("drop-target", "drop-before", "drop-after");
      control.addEventListener("dragleave", clear);
      control.addEventListener("drop", (event) => {
        const homeId = getHomepageDrag?.() || event.dataTransfer?.getData("application/x-homepage-node");
        const nativeId = draggedNativeId || event.dataTransfer?.getData(nativeDragType);
        if (!homeId && !nativeId) return;
        event.preventDefault();
        event.stopPropagation();
        clear();
        const destination = parent(event);
        if (!destination?.parentId) return;
        const action = homeId
          ? moveAcross?.({
              direction: "to_browser",
              id: homeId,
              targetId: destination.parentId,
              index: destination.index,
            })
          : callExtensionApi(api, api.bookmarks, "move", [nativeId, destination]).then(refresh);
        void Promise.resolve(action).catch((error) => {
          logger.warn("[bookmarks] 移动失败", error?.message);
          onMoveError(error);
        });
        draggedNativeId = null;
      });
    }

    function renderActive() {
      if (!view) return;
      const searching = granted && !!getSearchQuery().trim();
      doc.body.classList.toggle("browser-bookmarks-active", active && !searching);
      view.classList.toggle("hidden", !active && !searching);
      homepageGrid?.classList.toggle("hidden", active && !searching);
      // 共用空状态由主页根据两区结果统一更新，避免异步渲染互相覆盖。
      onEmptyStateChanged();
      if (!active && !searching) return;
      const node = findNode(selectedId) || findNode(toolbarId);
      const previousId = selectedId;
      selectedId = node?.id || null;
      if (previousId !== selectedId) saveView();
      title.textContent = searching
        ? `${t("browserBookmarks.title")} · ${searchNodes().length}`
        : node?.title || t("browserBookmarks.title");
      back?.classList.toggle("hidden", searching);
      for (const button of doc.querySelectorAll?.("#groupTabs .active, #recentTab.active") || [])
        button.classList.remove("active");
      nativeRenderer?.renderGrid();
    }

    function openFolder(id) {
      onNavigate();
      expandSidebar?.();
      selectedId = id;
      active = true;
      selectNative();
      saveView();
      renderTree();
    }

    const currentNodes = () =>
      (getSearchQuery().trim() ? searchNodes() : findNode(selectedId)?.children || [])
        .filter((node) => node.type !== "separator" && (!node.url || normalizeUrl(node.url)))
        .map((node) => ({
          ...node,
          type: node.url ? "item" : "folder",
          children: (node.children || []).map((child) => child.id),
          iconType: "auto",
        }));
    const nativeRenderer = grid
      ? createGridRenderer({
          getElements: () => ({ grid, folderGrid: null, emptyState: null }),
          getData: () => ({ settings: { ...getSettings(), keyboardNav: true } }),
          getState: () => ({ activeGroupId: selectedId, openFolderId: null }),
          getCurrentNodes: currentNodes,
          getRecentItems: () => [],
          getSearchQuery,
          loadIconCache: async () => ({}),
          iconManager,
          dragManager: { bindTileDragEvents: (tile, node) => bindNativeDrag(tile, findNode(node.id) || node) },
          selectionMgr: { has: () => false, isBatchModeActive: () => false },
          touchDrag: {
            isClickSuppressed: () => !!touchDrag?.isClickSuppressed(),
            bindTileTouchEvents: (tile, node) => touchDrag?.bindNativeTouchEvents(tile, findNode(node.id) || node),
          },
          tooltipMgr: { scheduleShow() {}, hideTooltip() {} },
          openModeMgr: { openCard: openBookmark },
          openFolder,
          openUrl: (url) => openBookmark(url, null),
          openContextMenu() {},
          toast() {},
          t,
          isRecentGroup: () => false,
          qs: () => null,
          updateEmptyState: onEmptyStateChanged,
        })
      : null;

    async function refresh() {
      if (!started || !granted || importing) return;
      dirty = true;
      if (readPromise) return readPromise;
      readPromise = (async () => {
        while (dirty && started && granted && !importing) {
          dirty = false;
          const currentGeneration = generation;
          try {
            const result = await callExtensionApi(api, api.bookmarks, "getTree");
            if (!started || !granted || generation !== currentGeneration) continue;
            // Chrome 和 Firefox 的无标题根节点只负责容纳系统书签目录。
            nativeTree = result || [];
            const systemRoots = nativeTree.flatMap((node) =>
              !node.parentId && !node.url ? node.children || [] : [node],
            );
            const bars = systemRoots.filter(
              (node) => node.folderType === "bookmarks-bar" || node.id === "toolbar_____" || node.id === "1",
            );
            toolbarId = bars[0]?.id || systemRoots[0]?.id;
            const barIds = new Set(bars.length ? bars.map((node) => node.id) : [toolbarId]);
            // 书签栏的直接子项与本程序的默认文件夹同级，两个区域各自保存数据。
            roots = systemRoots.flatMap((node) => (barIds.has(node.id) ? node.children || [] : [node]));
            if (rememberedId) {
              if (findNode(rememberedId) && !findNode(rememberedId).url) {
                selectedId = rememberedId;
                active = true;
                selectNative();
              }
              rememberedId = null;
            }
            statusKey = "";
            renderTree();
            logger.info("[bookmarks] 浏览器书签已刷新", { rootCount: roots.length });
          } catch (error) {
            if (!started || !granted || generation !== currentGeneration) continue;
            statusKey = "browserBookmarks.failed";
            updateLabels();
            logger.warn("[bookmarks] 读取浏览器书签失败", error?.message);
          }
        }
      })().finally(() => {
        if (!dirty) clearTimeout(timer);
        readPromise = null;
        updateLabels();
      });
      updateLabels();
      return readPromise;
    }

    function scheduleRefresh() {
      generation++;
      dirty = true;
      clearTimeout(timer);
      if (!importing) timer = setTimeout(() => void refresh(), 100);
    }

    function setPermission(allowed) {
      generation++;
      if (allowed && !granted) statusKey = "browserBookmarks.loading";
      granted = !!allowed;
      clearListeners(bookmarkListeners);
      clearTimeout(timer);
      if (granted) {
        for (const name of ["onCreated", "onRemoved", "onChanged", "onMoved", "onChildrenReordered"])
          listen(api.bookmarks?.[name], scheduleRefresh, bookmarkListeners);
        listen(
          api.bookmarks?.onImportBegan,
          () => {
            importing = true;
            generation++;
            clearTimeout(timer);
          },
          bookmarkListeners,
        );
        listen(
          api.bookmarks?.onImportEnded,
          () => {
            importing = false;
            scheduleRefresh();
          },
          bookmarkListeners,
        );
      } else {
        importing = false;
        dirty = false;
        roots = [];
        nativeTree = [];
        active = false;
        selectedId = null;
        rememberedId = null;
        saveView();
        renderActive();
        tree.replaceChildren();
        statusKey = "browserBookmarks.permission";
      }
      updateLabels();
    }

    async function checkPermission() {
      const currentGeneration = generation;
      try {
        const allowed = api.permissions?.contains
          ? await callExtensionApi(api, api.permissions, "contains", [{ permissions: ["bookmarks"] }])
          : !!api.bookmarks?.getTree;
        if (!started || currentGeneration !== generation) return;
        if (!!allowed !== granted) {
          setPermission(allowed);
          if (allowed) expanded = true;
        }
        if (allowed) {
          await refresh();
        }
      } catch (error) {
        logger.warn("[bookmarks] 书签权限检查失败", error?.message);
        statusKey = "browserBookmarks.failed";
        updateLabels();
      }
    }

    async function activate() {
      if (busy) return;
      expandSidebar?.();
      if (!granted) {
        busy = true;
        expanded = true;
        updateLabels();
        try {
          // 权限请求直接发生在用户点击中，前面不能插入异步权限查询。
          const allowed = await callExtensionApi(api, api.permissions, "request", [{ permissions: ["bookmarks"] }]);
          if (!started) return;
          setPermission(allowed);
          logger.info("[bookmarks] 浏览器书签授权结果", { granted });
          if (granted) await refresh();
        } catch (error) {
          statusKey = "browserBookmarks.permission";
          logger.warn("[bookmarks] 浏览器书签授权失败", error?.message);
        } finally {
          busy = false;
          updateLabels();
        }
        return;
      }
      expanded = true;
      updateLabels();
      if (expanded) await refresh();
    }

    const retryRead = () => void refresh();
    const handleNavigationKey = (event) => {
      // 侧栏使用 Tab 与 Enter 导航，方向键滚动留给书签列表，避免主网格抢走焦点。
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
        event.stopPropagation();
    };
    const restore = () => {
      if (doc.visibilityState !== "hidden") void checkPermission();
    };

    function start() {
      if (started) return;
      const manifest = api?.runtime?.getManifest?.();
      const supported = !!api?.bookmarks?.getTree || manifest?.optional_permissions?.includes("bookmarks");
      section.classList.toggle("hidden", !supported);
      if (!supported) return;
      started = true;
      toggle.addEventListener("click", activate);
      retry.addEventListener("click", retryRead);
      tree.addEventListener("keydown", handleNavigationKey);
      view?.addEventListener("keydown", handleNavigationKey);
      if (view) {
        back.addEventListener("click", () => {
          const parentId = findNode(selectedId)?.parentId;
          if (parentId && parentId !== nativeTree[0]?.id) openFolder(parentId);
          else deactivate();
        });
        bindNativeDrop(grid, () => ({ parentId: selectedId || toolbarId }));
      }
      // 左侧空白也是书签栏的有效投放区，右侧卡片无需依赖标题按钮。
      bindNativeDrop(tree, () => ({ parentId: toolbarId }));
      bindNativeDrop(toggle, () => ({ parentId: toolbarId }));
      doc.addEventListener("visibilitychange", restore);
      listen(
        api.permissions?.onAdded,
        (change) => {
          if (change.permissions?.includes("bookmarks")) void checkPermission();
        },
        permissionListeners,
      );
      listen(
        api.permissions?.onRemoved,
        (change) => {
          if (change.permissions?.includes("bookmarks")) setPermission(false);
        },
        permissionListeners,
      );
      updateLabels();
      return checkPermission();
    }

    function stop() {
      started = false;
      generation++;
      granted = false;
      dirty = false;
      importing = false;
      clearTimeout(timer);
      clearListeners(bookmarkListeners);
      clearListeners(permissionListeners);
      toggle.removeEventListener("click", activate);
      retry.removeEventListener("click", retryRead);
      tree.removeEventListener("keydown", handleNavigationKey);
      view?.removeEventListener("keydown", handleNavigationKey);
      doc.removeEventListener("visibilitychange", restore);
    }

    function deactivate() {
      active = false;
      saveView();
      renderActive();
      renderTree();
    }
    const nativeSource = (event) => draggedNativeId || event?.dataTransfer?.getData(nativeDragType);
    return {
      start,
      stop,
      refresh,
      updateLabels,
      renderActive,
      getSearchResultCount: () => (granted && getSearchQuery().trim() ? searchNodes().length : 0),
      deactivate,
      nativeSource,
      isActive: () => active,
      openFolder,
      resolveTouchDrop(source, point, _x, y) {
        const control = point?.closest?.("[data-bookmark-id], #browserBookmarksGrid .tile");
        const id = control?.dataset?.bookmarkId || control?.dataset?.id;
        const node = findNode(id);
        let destination;
        if (node) {
          const rect = control.getBoundingClientRect();
          const fraction = (y - rect.top) / Math.max(1, rect.height);
          const siblings = findNode(node.parentId)?.children || [];
          const index = siblings.findIndex((entry) => entry.id === id);
          destination =
            !node.url && fraction >= 0.25 && fraction <= 0.75
              ? { parentId: id }
              : { parentId: node.parentId, index: Math.max(0, index) + (fraction >= 0.5 ? 1 : 0) };
        } else if (point?.closest?.("#browserBookmarksTree")) destination = { parentId: toolbarId };
        else if (point?.closest?.("#browserBookmarksGrid")) destination = { parentId: selectedId || toolbarId };
        const parent = findNode(destination?.parentId);
        if (!parent || parent.url || parent.unmodifiable || source.id === destination.parentId) return null;
        // 禁止原生目录移入自己的后代，避免把无效目标高亮成可放置。
        if (source.kind === "native" && findNode(destination.parentId, [findNode(source.id)].filter(Boolean)))
          return null;
        return {
          element: control || tree,
          perform: () =>
            source.kind === "native"
              ? callExtensionApi(api, api.bookmarks, "move", [source.id, destination]).then(refresh)
              : moveAcross?.({
                  direction: "to_browser",
                  id: source.id,
                  targetId: destination.parentId,
                  index: destination.index,
                }),
        };
      },
    };
  }

  return { createBrowserBookmarks };
})();

export const createBrowserBookmarks = HomepageBrowserBookmarks.createBrowserBookmarks;
