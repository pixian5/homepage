/** 本程序与浏览器书签之间的移动，目标落盘后才移除来源，持久记录支持中断恢复。 */
import { createFolderNode, createItemNode, isAllBookmarksGroup, markNodeDeleted } from "./data-utils.js";
import { callExtensionApi, isLocalTrimWarning, normalizeUrl } from "./shared-utils.js";
import { createBackupSnapshot, loadDataFromArea, saveData } from "./storage.js";
import { getOrCreateDeviceId } from "./sync_ids.js";
import { collectPlacementSnapshot, stampChangedPlacementClock } from "./sync_projection.js";

var HomepageBookmarkTransfer = (() => {
  const journalKey = "homepage_bookmark_transfer";
  let chain = Promise.resolve();

  function nativeFingerprint(node) {
    return JSON.stringify({
      id: node.id,
      parentId: node.parentId,
      title: node.title || "",
      url: node.url || "",
      type: node.type || "",
      children: (node.children || []).map(nativeFingerprint),
    });
  }

  function homeTree(data, id, seen = new Set()) {
    const node = data.nodes?.[id];
    if (!node || node.deletedAt || node.purgedAt || seen.has(id)) throw new Error("source_changed");
    seen.add(id);
    const result = { ...node };
    if (node.type === "folder") result.children = (node.children || []).map((child) => homeTree(data, child, seen));
    return result;
  }

  function homeContent(node) {
    return JSON.stringify({
      id: node.id,
      title: node.title || "",
      type: node.type,
      url: node.url || "",
      children: node.type === "folder" ? (node.children || []).map(homeContent) : [],
    });
  }

  function findNative(nodes, id) {
    for (const node of nodes || []) {
      if (node.id === id) return node;
      const found = findNative(node.children, id);
      if (found) return found;
    }
    return null;
  }

  function validateNativeTree(node) {
    if (node.unmodifiable || node.type === "separator" || (node.url && !normalizeUrl(node.url)))
      throw new Error("unsupported_bookmark");
    for (const child of node.children || []) validateNativeTree(child);
  }

  function validateHomeTree(node) {
    if (node.type !== "folder" && !normalizeUrl(node.url)) throw new Error("unsupported_bookmark");
    for (const child of node.type === "folder" ? node.children || [] : []) validateHomeTree(child);
  }

  function buildHomeTree(node) {
    const converted = node.url
      ? createItemNode({ title: node.title || node.url, url: normalizeUrl(node.url), iconType: "auto" })
      : createFolderNode({ title: node.title || "", children: [] });
    return { node: converted, children: (node.children || []).map(buildHomeTree) };
  }

  function flattenHomeTree(tree) {
    const children = tree.children.map(flattenHomeTree);
    const nodes = Object.assign({}, ...children.map((child) => child.nodes));
    const node = { ...tree.node };
    if (node.type === "folder") node.children = tree.children.map((child) => child.node.id);
    nodes[node.id] = node;
    return { nodes, id: node.id };
  }

  function getContainer(data, id) {
    const root = data.groups.find((group) => isAllBookmarksGroup(group)) || data.groups[0];
    const target = id === root?.id ? root : data.nodes[id];
    if (!target || target.deletedAt || target.purgedAt || (target !== root && target.type !== "folder"))
      throw new Error("target_missing");
    return { target, list: target === root ? target.nodes : target.children };
  }

  function matchesCreatedNative(source, native, ids) {
    if (!native || native.id !== ids[source.id] || native.title !== source.title) return false;
    if (source.type !== "folder") return normalizeUrl(native.url) === normalizeUrl(source.url);
    return (
      (native.children || []).length === source.children.length &&
      source.children.every((child, index) => matchesCreatedNative(child, native.children[index], ids))
    );
  }

  function createBookmarkTransfer({
    api,
    beforeMove,
    onChanged = () => {},
    logger = console,
    loadHomepage = loadDataFromArea,
    saveHomepage = saveData,
    getDeviceId = getOrCreateDeviceId,
  } = {}) {
    const call = (method, args) => callExtensionApi(api, api.bookmarks, method, args);
    const area = api?.storage?.local;
    const readJournal = async () => (await callExtensionApi(api, area, "get", [journalKey]))[journalKey];
    const writeJournal = (journal) => callExtensionApi(api, area, "set", [{ [journalKey]: journal }]);
    const clearJournal = () => callExtensionApi(api, area, "remove", [journalKey]);

    async function saveHome(data, baseline, validateLatest) {
      const placement = collectPlacementSnapshot(baseline);
      const deviceId = await getDeviceId();
      stampChangedPlacementClock(data, placement, { deviceId });
      data._syncMeta ||= {};
      data._syncMeta.lastWriteSource = "external";
      if (data.settings.maxBackups > 0) {
        data.backups.unshift(createBackupSnapshot(baseline));
        data.backups = data.backups.slice(0, data.settings.maxBackups);
      }
      const error = await saveHomepage(data, false, { baselineSource: baseline, validateLatest });
      if (error && !isLocalTrimWarning(error)) throw new Error("save_failed");
    }

    async function readHome() {
      const data = await loadHomepage();
      if (!data) throw new Error("save_failed");
      return data;
    }

    async function subtree(id) {
      const result = await call("getSubTree", [id]);
      if (!result?.[0]) throw new Error("source_missing");
      return result[0];
    }

    async function removeNativeSource(source) {
      const latest = findNative(await call("getTree", []), source.id);
      if (!latest) return;
      if (nativeFingerprint({ ...source, children: [] }) !== nativeFingerprint({ ...latest, children: [] }))
        throw new Error("source_changed");
      const expectedIds = new Set((source.children || []).map((child) => child.id));
      if ((latest.children || []).some((child) => !expectedIds.has(child.id))) throw new Error("source_changed");
      for (const child of source.children || []) await removeNativeSource(child);
      // 文件夹只在空目录时移除，移动期间新增的内容会让浏览器拒绝删除。
      await call("remove", [source.id]);
    }

    async function createNativeTree(source, parentId, journal) {
      let id = journal.created[source.id];
      if (!id) {
        const details = { parentId, title: source.title || "" };
        if (source.type !== "folder") details.url = normalizeUrl(source.url);
        if (source.id === journal.source.id && Number.isInteger(journal.index)) details.index = journal.index;
        const created = await call("create", [details]);
        id = created.id;
        journal.created[source.id] = id;
        try {
          await writeJournal(journal);
        } catch (error) {
          // 记录失败时撤销刚创建的空节点，来源仍完整保留。
          await call(source.type === "folder" ? "removeTree" : "remove", [id]);
          delete journal.created[source.id];
          throw error;
        }
      }
      const actual = await subtree(id);
      if (
        actual.title !== (source.title || "") ||
        actual.parentId !== parentId ||
        (source.type !== "folder" && normalizeUrl(actual.url) !== normalizeUrl(source.url))
      )
        throw new Error("target_changed");
      for (const child of source.type === "folder" ? source.children || [] : [])
        await createNativeTree(child, id, journal);
      return id;
    }

    async function finish(journal) {
      if (journal.direction === "to_homepage") {
        const baseline = await readHome();
        const data = structuredClone(baseline);
        const converted = flattenHomeTree(journal.converted);
        if (!data.nodes[converted.id] && !data._syncMeta?.nodeTombstones?.[converted.id]) {
          const { list } = getContainer(data, journal.targetId);
          Object.assign(data.nodes, converted.nodes);
          list.splice(Math.min(journal.index ?? list.length, list.length), 0, converted.id);
          await saveHome(data, baseline, (latest) => {
            getContainer(latest, journal.targetId);
          });
        }
        const stored = await readHome();
        const expected = { nodes: converted.nodes };
        if (homeContent(homeTree(stored, converted.id)) !== homeContent(homeTree(expected, converted.id)))
          throw new Error("target_changed");
        // 保存到本程序后再次读取来源，移动期间发生编辑时保留两边供用户核对。
        await removeNativeSource(journal.source);
      } else {
        const rootId = await createNativeTree(journal.source, journal.targetId, journal);
        const created = await subtree(rootId);
        if (!matchesCreatedNative(journal.source, created, journal.created)) throw new Error("target_changed");
        const baseline = await readHome();
        if (baseline.nodes[journal.source.id]) {
          if (JSON.stringify(homeTree(baseline, journal.source.id)) !== JSON.stringify(journal.source))
            throw new Error("source_changed");
          const data = structuredClone(baseline);
          const ids = new Set(Object.keys(journal.created));
          for (const group of data.groups) group.nodes = group.nodes.filter((id) => !ids.has(id));
          for (const node of Object.values(data.nodes)) {
            if (node.type === "folder") node.children = node.children.filter((id) => !ids.has(id));
          }
          for (const id of ids) markNodeDeleted(data, id);
          await saveHome(data, baseline, (latest) => {
            if (JSON.stringify(homeTree(latest, journal.source.id)) !== JSON.stringify(journal.source))
              throw new Error("source_changed");
          });
        }
      }
      await clearJournal();
      logger.info("[bookmarks] 跨分组移动完成", { direction: journal.direction, transferId: journal.id });
      try {
        await onChanged();
      } catch (error) {
        logger.warn("[bookmarks] 移动已完成，界面刷新失败", error?.message);
      }
      return { ok: true };
    }

    function serialized(task) {
      const run = () =>
        globalThis.navigator?.locks?.request ? navigator.locks.request("homepage_bookmark_transfer", task) : task();
      const next = chain.then(run, run);
      chain = next.catch(() => {});
      return next;
    }

    async function move({ direction, id, targetId, index }) {
      return serialized(async () => {
        if (await readJournal()) throw new Error("transfer_pending");
        await beforeMove?.();
        const homepage = await readHome();
        const journal = {
          id: crypto.randomUUID(),
          direction,
          targetId,
          index,
          backup: createBackupSnapshot(homepage),
          created: {},
        };
        if (direction === "to_homepage") {
          journal.source = await subtree(id);
          if (
            !journal.source.parentId ||
            journal.source.folderType ||
            [
              "0",
              "1",
              "2",
              "3",
              "root________",
              "toolbar_____",
              "menu________",
              "unfiled_____",
              "mobile______",
            ].includes(id)
          )
            throw new Error("unsupported_bookmark");
          validateNativeTree(journal.source);
          getContainer(homepage, targetId);
          journal.converted = buildHomeTree(journal.source);
        } else {
          journal.source = homeTree(homepage, id);
          validateHomeTree(journal.source);
          const parent = await subtree(targetId);
          if (parent.url || parent.unmodifiable) throw new Error("target_missing");
        }
        await writeJournal(journal);
        logger.info("[bookmarks] 开始跨分组移动", { direction, transferId: journal.id });
        return finish(journal);
      });
    }

    const recover = () =>
      serialized(async () => {
        const journal = await readJournal();
        return journal ? finish(journal) : { ok: true, skipped: true };
      });
    const cancel = () =>
      serialized(async () => {
        await clearJournal();
      });
    return { move, recover, cancel };
  }

  return { createBookmarkTransfer };
})();

export const createBookmarkTransfer = HomepageBookmarkTransfer.createBookmarkTransfer;
