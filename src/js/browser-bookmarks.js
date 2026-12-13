/** 浏览器原生书签的实时侧栏，只在页面内保存读取快照。 */
import { callExtensionApi, normalizeUrl } from "./shared-utils.js";

var HomepageBrowserBookmarks = (() => {
  function createBrowserBookmarks({ api, elements, t, openBookmark, expandSidebar, doc = document, logger = console }) {
    const { section, toggle, panel, tree, status, retry } = elements;
    const expandedFolders = new Set();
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

    function listen(event, handler, cleanups) {
      if (!event?.addListener) return;
      event.addListener(handler);
      cleanups.push(() => event.removeListener(handler));
    }

    function clearListeners(cleanups) {
      for (const cleanup of cleanups.splice(0)) cleanup();
    }

    function updateLabels() {
      toggle.textContent = t("browserBookmarks.title");
      toggle.dataset.short = t("browserBookmarks.short");
      toggle.setAttribute("aria-label", t(granted ? "browserBookmarks.title" : "browserBookmarks.permission"));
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
    }

    function renderNodes(nodes, parent) {
      for (const node of nodes) {
        if (node.type === "separator") continue;
        const url = node.url ? normalizeUrl(node.url) : "";
        if (node.url && !url) continue;
        const item = doc.createElement("li");
        const control = doc.createElement(url ? "a" : "button");
        control.className = "browser-bookmark-entry";
        control.dataset.bookmarkId = node.id;
        control.textContent = node.title || (url ? url : t("browserBookmarks.untitledFolder"));
        if (!node.title && !url) control.dataset.bookmarkI18n = "browserBookmarks.untitledFolder";
        control.title = url ? `${node.title || url}\n${url}` : control.textContent;
        if (url) {
          control.href = url;
          const open = (event) => {
            if (event.type === "auxclick" && event.button !== 1) return;
            event.preventDefault();
            openBookmark(url, event);
          };
          control.addEventListener("click", open);
          control.addEventListener("auxclick", open);
        } else {
          control.type = "button";
          const isOpen = expandedFolders.has(node.id);
          control.classList.add("browser-bookmark-folder");
          control.setAttribute("aria-expanded", String(isOpen));
          control.addEventListener("click", () => {
            if (expandedFolders.has(node.id)) expandedFolders.delete(node.id);
            else expandedFolders.add(node.id);
            renderTree();
          });
          item.appendChild(control);
          if (isOpen) {
            const children = doc.createElement("ul");
            children.className = "browser-bookmark-list";
            // 折叠文件夹不创建子节点，大书签库仅渲染当前展开路径。
            renderNodes(node.children || [], children);
            if (!children.children.length) {
              const empty = doc.createElement("li");
              empty.className = "browser-bookmark-empty";
              empty.dataset.bookmarkI18n = "browserBookmarks.empty";
              empty.textContent = t("browserBookmarks.empty");
              children.appendChild(empty);
            }
            item.appendChild(children);
          }
          parent.appendChild(item);
          continue;
        }
        item.appendChild(control);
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
    }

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
            roots = (result || []).flatMap((node) => (!node.parentId && !node.url ? node.children || [] : [node]));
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
        expandedFolders.clear();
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
      const sidebarWasCollapsed = !!expandSidebar?.();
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
      expanded = sidebarWasCollapsed || !expanded;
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
      doc.removeEventListener("visibilitychange", restore);
    }

    return { start, stop, refresh, updateLabels };
  }

  return { createBrowserBookmarks };
})();

export const createBrowserBookmarks = HomepageBrowserBookmarks.createBrowserBookmarks;
