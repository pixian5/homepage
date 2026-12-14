/** 浏览器新网址书签只置顶一次；后续移动、排序和批量导入均保留用户顺序。 */
import { callExtensionApi } from "./shared-utils.js";

var HomepageBookmarkAutoTop = (() => {
  const importStateKey = "homepage_bookmark_auto_top_importing";
  const transferKey = "homepage_bookmark_transfer";

  function createBookmarkAutoTop({ api, logger = console } = {}) {
    const stateArea = api?.storage?.session || api?.storage?.local;
    const pending = new Map();
    const bookmarkCleanups = [];
    const permissionCleanups = [];
    let started = false;
    let attached = false;
    let importing = false;
    let generation = 0;
    let importRevision = 0;
    let loadingImportState = false;
    const importEvents = [];
    let queue = Promise.resolve();
    let stateWrites = Promise.resolve();
    let ready = Promise.resolve();

    function listen(event, listener, cleanups) {
      event.addListener(listener);
      cleanups.push(() => event.removeListener(listener));
    }

    function cancelAll(reason) {
      generation++;
      if (pending.size) logger.info("[bookmarks:auto-top] 取消待处理书签", { reason, count: pending.size });
      pending.clear();
    }

    function saveImportState(value) {
      stateWrites = stateWrites
        .then(() => callExtensionApi(api, stateArea, "set", [{ [importStateKey]: value }]))
        .catch((error) => logger.warn("[bookmarks:auto-top] 导入状态保存失败", { error: error?.message }));
    }

    function importBegan() {
      if (loadingImportState) {
        importEvents.push(["begin"]);
        return;
      }
      importRevision++;
      importing = true;
      cancelAll("批量导入开始");
      saveImportState(true);
      logger.info("[bookmarks:auto-top] 批量导入期间暂停置顶");
    }

    function importEnded() {
      if (loadingImportState) {
        importEvents.push(["end"]);
        return;
      }
      importRevision++;
      importing = false;
      saveImportState(false);
      logger.info("[bookmarks:auto-top] 批量导入结束，保留导入顺序");
    }

    function cancelMoved(id) {
      if (loadingImportState) {
        importEvents.push(["move", id]);
        return;
      }
      const job = pending.get(id);
      // 自己的一次置顶也会触发移动事件；其它移动只取消，绝不产生新的置顶任务。
      if (job && !job.applying) {
        pending.delete(id);
        logger.info("[bookmarks:auto-top] 书签已移动，取消首次置顶", { id });
      }
    }

    function cancelReordered(parentId) {
      if (loadingImportState) {
        importEvents.push(["reorder", parentId]);
        return;
      }
      for (const [id, job] of pending) {
        if (job.parentId === parentId && !job.applying) pending.delete(id);
      }
    }

    function removed(id) {
      if (loadingImportState) importEvents.push(["remove", id]);
      else pending.delete(id);
    }

    function created(id, node) {
      // 本程序创建时附加唯一操作标记，事件晚于待办清除到达时也能保留迁移顺序。
      if (/^【首页移动:[0-9a-f-]{36}:/.test(node?.title || "")) return;
      if (loadingImportState) {
        importEvents.push(["create", id, node]);
        return;
      }
      if (!started || importing || !node?.url || !node.parentId || node.unmodifiable || node.index === 0) return;
      if (pending.has(id)) return;
      const job = { id, parentId: node.parentId, index: node.index, url: node.url, generation, applying: false };
      pending.set(id, job);
      // 在事件到达时读取移动日志，避免本程序批量迁移生成的网址被倒序置顶。
      const transfer = api.storage?.local
        ? callExtensionApi(api, api.storage.local, "get", [transferKey])
        : Promise.resolve({});
      // 立即接住读取失败，等待队列期间也不会产生未处理的拒绝。
      const context = transfer.then(
        (saved) => ({ saved }),
        (error) => ({ error }),
      );
      const valid = () => started && attached && !importing && generation === job.generation && pending.get(id) === job;
      const run = async () => {
        try {
          await ready;
          if (!valid()) return;
          const { saved, error } = await context;
          if (error) throw error;
          if (!valid()) return;
          const journal = saved?.[transferKey];
          const pendingCreate = journal?.pendingCreate;
          const movedByHomepage =
            journal?.direction === "to_browser" &&
            (Object.values(journal.created || {}).includes(id) ||
              (pendingCreate?.parentId === node.parentId && pendingCreate.marker === node.title));
          if (movedByHomepage) {
            logger.info("[bookmarks:auto-top] 保留本程序批量迁移顺序", { id });
            return;
          }
          const [latest] = await callExtensionApi(api, api.bookmarks, "get", [id]);
          if (!valid()) return;
          // 读取期间用户调整目录或位置时放弃操作，不追踪到新目录，也不重试。
          if (
            !latest ||
            latest.unmodifiable ||
            latest.parentId !== job.parentId ||
            latest.url !== job.url ||
            (Number.isInteger(job.index) && latest.index !== job.index) ||
            latest.index === 0
          )
            return;
          job.applying = true;
          await callExtensionApi(api, api.bookmarks, "move", [id, { parentId: job.parentId, index: 0 }]);
          logger.info("[bookmarks:auto-top] 新网址书签首次置顶完成", { id, parentId: job.parentId });
        } catch (error) {
          logger.warn("[bookmarks:auto-top] 首次置顶取消，不自动重试", { id, error: error?.message });
        } finally {
          if (pending.get(id) === job) pending.delete(id);
        }
      };
      // 按新增事件顺序处理，连续收藏时较新的在前，已有书签的相对顺序不变。
      queue = queue.then(run, run);
    }

    function detach() {
      attached = false;
      cancelAll("权限撤销或后台停止");
      importEvents.length = 0;
      loadingImportState = false;
      importRevision++;
      for (const cleanup of bookmarkCleanups.splice(0)) cleanup();
    }

    function attach() {
      if (attached || !started) return;
      const bookmarks = api?.bookmarks;
      // 缺少导入事件时不能可靠排除批量导入，因此 Firefox 等浏览器不启用此功能。
      if (
        !stateArea ||
        !bookmarks?.get ||
        !bookmarks.move ||
        !["onCreated", "onMoved", "onRemoved", "onChildrenReordered", "onImportBegan", "onImportEnded"].every(
          (name) => bookmarks[name]?.addListener,
        )
      )
        return;
      attached = true;
      loadingImportState = true;
      // 同步注册事件，确保 Chrome 后台被新增书签唤醒时能接到首个事件。
      listen(bookmarks.onCreated, created, bookmarkCleanups);
      listen(bookmarks.onMoved, cancelMoved, bookmarkCleanups);
      listen(bookmarks.onRemoved, removed, bookmarkCleanups);
      listen(bookmarks.onChildrenReordered, cancelReordered, bookmarkCleanups);
      listen(bookmarks.onImportBegan, importBegan, bookmarkCleanups);
      listen(bookmarks.onImportEnded, importEnded, bookmarkCleanups);
      const revision = importRevision;
      ready = callExtensionApi(api, stateArea, "get", [importStateKey])
        .then(
          (saved) => {
            if (importRevision === revision) importing = saved[importStateKey] === true;
          },
          (error) => {
            // 无法确认导入状态时保守跳过，避免误改用户批量导入的顺序。
            if (importRevision === revision) importing = true;
            logger.warn("[bookmarks:auto-top] 导入状态读取失败，暂停置顶", { error: error?.message });
          },
        )
        .then(() => {
          if (!started || !attached || importRevision !== revision) return;
          loadingImportState = false;
          // 恢复状态后按到达顺序重放，导入末条不会被后到的结束事件误当成普通收藏。
          for (const [kind, id, node] of importEvents.splice(0)) {
            if (kind === "begin") importBegan();
            else if (kind === "end") importEnded();
            else if (kind === "move") cancelMoved(id);
            else if (kind === "reorder") cancelReordered(id);
            else if (kind === "remove") removed(id);
            else created(id, node);
          }
        });
      logger.info("[bookmarks:auto-top] 已启用新网址一次置顶，保留后续手动排序");
    }

    function start() {
      if (started) return;
      started = true;
      if (api?.permissions?.onAdded)
        listen(
          api.permissions.onAdded,
          (change) => {
            if (change.permissions?.includes("bookmarks")) attach();
          },
          permissionCleanups,
        );
      if (api?.permissions?.onRemoved)
        listen(
          api.permissions.onRemoved,
          (change) => {
            if (change.permissions?.includes("bookmarks")) detach();
          },
          permissionCleanups,
        );
      attach();
    }

    function stop() {
      started = false;
      detach();
      for (const cleanup of permissionCleanups.splice(0)) cleanup();
    }

    return { start, stop };
  }

  return { createBookmarkAutoTop };
})();

export const createBookmarkAutoTop = HomepageBookmarkAutoTop.createBookmarkAutoTop;
