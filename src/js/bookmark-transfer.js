/** 本程序与浏览器书签之间的移动，目标落盘后才移除来源，持久记录支持中断恢复。 */
import { exportNetscapeBookmarksHtml } from "./bookmark-html.js";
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

  function verifyNativeRemoval(source, remainingTree) {
    // 从完整快照取编号，包含中断前已删除或被用户移到其他目录的节点。剩余书签库只遍历一次。
    const ids = new Set();
    const stack = [source];
    while (stack.length) {
      const node = stack.pop();
      ids.add(node.id);
      for (const child of node.children || []) stack.push(child);
    }
    for (const root of remainingTree) stack.push(root);
    while (stack.length) {
      const node = stack.pop();
      if (ids.has(node.id)) throw new Error("source_changed");
      for (const child of node.children || []) stack.push(child);
    }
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

  function homeToNative(node) {
    if (node.type !== "folder") return { title: node.title, url: node.url };
    return { title: node.title, children: (node.children || []).map(homeToNative) };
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
    locks = globalThis.navigator?.locks,
  } = {}) {
    const call = (method, args) => callExtensionApi(api, api.bookmarks, method, args);
    const area = api?.storage?.local;
    const persisted = new WeakSet();
    const payloadKey = (journal) => `homepage_bookmark_transfer_payload_${journal.id}`;
    const progressKey = (journal, id) => `homepage_bookmark_transfer_progress_${journal.id}_${id}`;
    async function readJournal() {
      const header = (await callExtensionApi(api, area, "get", [journalKey]))[journalKey];
      if (header?.schemaVersion !== 3) return header;
      const payload = (await callExtensionApi(api, area, "get", [payloadKey(header)]))[payloadKey(header)];
      if (!payload?.source) throw new Error("transfer_payload_missing");
      const ids = header.direction === "to_browser" ? collectHomeIds(payload.source) : [];
      const keys = ids.map((id) => progressKey(header, id));
      const progress = keys.length ? await callExtensionApi(api, area, "get", [keys]) : {};
      const created = Object.fromEntries(
        ids.filter((id) => progress[progressKey(header, id)]).map((id) => [id, progress[progressKey(header, id)]]),
      );
      const journal = { ...header, ...payload, created };
      persisted.add(journal);
      return journal;
    }
    async function writeJournal(journal, progressId) {
      const { source, converted, sourcePlacement, created, ...header } = journal;
      header.schemaVersion = 3;
      const values = { [journalKey]: header };
      if (!persisted.has(journal)) {
        values[payloadKey(journal)] = { source, converted, sourcePlacement };
        for (const [id, targetId] of Object.entries(created)) values[progressKey(journal, id)] = targetId;
      }
      // 每次最多新增一个映射，避免逐项重新扫描并复制整张进度表。
      if (progressId) values[progressKey(journal, progressId)] = created[progressId];
      await callExtensionApi(api, area, "set", [values]);
      persisted.add(journal);
    }
    async function clearJournal(journal) {
      const ids = journal.direction === "to_browser" ? collectHomeIds(journal.source) : [];
      await callExtensionApi(api, area, "remove", [
        [journalKey, payloadKey(journal), ...ids.map((id) => progressKey(journal, id))],
      ]);
    }

    function markerTitle(journal, source) {
      return `【首页移动:${journal.id}:${source.id}】${source.title || ""}`;
    }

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

    async function readNativeChild(source) {
      let node;
      try {
        [node] = await call("get", [source.id]);
      } catch (error) {
        // get 对已删除编号报错时，再读父目录确认缺失，权限或其它读取失败继续向上传递。
        const children = await call("getChildren", [source.parentId]);
        if (children?.some((child) => child.id === source.id)) throw error;
        return null;
      }
      if (!node) return null;
      if (!node.url) node.children = await call("getChildren", [node.id]);
      return node;
    }

    async function removeNativeSource(journal) {
      const removedEvent = api.bookmarks.onRemoved;
      if (!removedEvent?.addListener || !removedEvent.removeListener)
        throw new Error("removal_verification_unavailable");
      // 整次移回复用监听器。串行删除时只有一个编号在等待，忽略其他标签页和上一项的事件。
      let pending;
      let receipts = 0;
      const listener = (id, info) => {
        if (!pending || id !== pending.id) return;
        pending.resolve(info?.node ? { ...info.node, parentId: info.node.parentId || info.parentId } : null);
        pending = null;
      };
      async function removeWithReceipt(source) {
        let timer;
        const receipt = new Promise((resolve) => {
          pending = { id: source.id, resolve };
        });
        try {
          // 接口报错时删除仍可能已经生效。先保留回执里的并发编辑，再把失败交给恢复流程。
          let failure;
          try {
            await call("remove", [source.id]);
          } catch (error) {
            failure = error;
          }
          // 回执可能早于接口返回。只给尚未到达的回执设置超时，慢删除不占用等待时间。
          if (pending) timer = setTimeout(pending.resolve, 1500, null);
          const removed = await receipt;
          if (!removed) throw failure || new Error("removal_verification_unavailable");
          receipts++;
          if (nativeFingerprint({ ...source, children: [] }) !== nativeFingerprint({ ...removed, children: [] })) {
            journal.changedSources ||= [];
            journal.changedSources.push(removed);
            await writeJournal(journal);
            throw new Error("source_changed");
          }
          if (failure) throw failure;
        } finally {
          clearTimeout(timer);
          pending = null;
        }
      }
      const started = performance.now();
      removedEvent.addListener(listener);
      try {
        await removeNativeNode(journal.source, removeWithReceipt);
      } catch (error) {
        logger.warn("[bookmarks] 移回来源删除中断", { transferId: journal.id, reason: error?.message });
        throw error;
      } finally {
        removedEvent.removeListener(listener);
        logger.info("[bookmarks] 移回来源删除阶段结束", {
          transferId: journal.id,
          receipts,
          elapsedMs: Math.round(performance.now() - started),
        });
      }
    }

    async function removeNativeNode(source, removeWithReceipt) {
      const latest = await readNativeChild(source);
      if (!latest) {
        return;
      }
      if (nativeFingerprint({ ...source, children: [] }) !== nativeFingerprint({ ...latest, children: [] }))
        throw new Error("source_changed");
      // 网址核对后可直接移除。目录递归期间可能变化，删除前仍需重读检查。
      if (!source.url) {
        const children = source.children || [];
        const expectedIds = new Set(children.map((child) => child.id));
        const presentIds = new Set((latest.children || []).map((child) => child.id));
        for (const id of presentIds) if (!expectedIds.has(id)) throw new Error("source_changed");
        // 从末尾逐项移除，减少同级后续书签的位置调整。原始快照和首页副本始终保留原序。
        for (let index = children.length - 1; index >= 0; index--) {
          const child = children[index];
          if (presentIds.has(child.id)) await removeNativeNode(child, removeWithReceipt);
        }
        const beforeRemove = await readNativeChild(source);
        if (!beforeRemove) return;
        if (
          beforeRemove.children?.length ||
          nativeFingerprint({ ...source, children: [] }) !== nativeFingerprint({ ...beforeRemove, children: [] })
        )
          throw new Error("source_changed");
      }
      // 文件夹只在空目录时移除，移动期间新增的内容会让浏览器拒绝删除。
      await removeWithReceipt(source);
    }

    async function findPendingNative(parentId, source, journal) {
      const marker = markerTitle(journal, source);
      const children = await call("getChildren", [parentId]);
      const matches = (children || []).filter((node) => node.title === marker);
      if (matches.length > 1) throw new Error("target_ambiguous");
      const match = matches[0];
      if (
        match &&
        (source.type === "folder" ? Boolean(match.url) : normalizeUrl(match.url) !== normalizeUrl(source.url))
      )
        throw new Error("target_changed");
      return match || null;
    }

    async function finishNativeTitle(source, parentId, journal) {
      const id = journal.created[source.id];
      const actual = await subtree(id);
      if (
        ![source.title || "", markerTitle(journal, source)].includes(actual.title) ||
        actual.parentId !== parentId ||
        (source.type !== "folder" && normalizeUrl(actual.url) !== normalizeUrl(source.url))
      )
        throw new Error("target_changed");
      if (actual.title !== (source.title || "")) await call("update", [id, { title: source.title || "" }]);
    }

    async function createNativeBatch(sources, parentId, journal) {
      let progressId;
      for (const source of sources) {
        if (journal.created[source.id]) continue;
        let id;
        if (journal.pendingCreate) {
          // 重启时只认上次留下的唯一标记，标记丢失或进度不连贯时保留来源。
          const pending = journal.pendingCreate;
          if (pending.sourceId !== source.id || pending.parentId !== parentId) throw new Error("creation_unconfirmed");
          id = (await findPendingNative(parentId, source, journal))?.id;
          if (!id) throw new Error("creation_unconfirmed");
          logger.info("[bookmarks] 从临时标记恢复创建结果", { transferId: journal.id, sourceId: source.id });
        } else {
          // 合并上一个编号和本次意图，写入成功前绝不调用下一次创建。
          const marker = markerTitle(journal, source);
          journal.pendingCreate = { sourceId: source.id, parentId, marker };
          await writeJournal(journal, progressId);
          const details = { parentId, title: marker };
          if (source.type !== "folder") details.url = normalizeUrl(source.url);
          if (source.id === journal.source.id && Number.isInteger(journal.index)) details.index = journal.index;
          id = (await call("create", [details]))?.id;
          if (!id) throw new Error("target_missing");
        }
        journal.created[source.id] = id;
        journal.pendingCreate = null;
        progressId = source.id;
      }
      // 末项单独落盘。全部编号可恢复后才允许清除这一批的临时标记。
      if (progressId) await writeJournal(journal, progressId);
      for (const source of sources) await finishNativeTitle(source, parentId, journal);
      if (sources.length > 1)
        logger.info("[bookmarks] 同目录书签批次已核对", {
          transferId: journal.id,
          parentId,
          count: sources.length,
          lastSourceId: sources.at(-1).id,
        });
    }

    async function createNativeTree(source, parentId, journal) {
      await createNativeBatch([source], parentId, journal);
      const id = journal.created[source.id];
      // 仅合并同级连续网址。遇到目录先递归，保持插入顺序和父子归属。
      const children = source.type === "folder" ? source.children : [];
      for (let start = 0; start < children.length; ) {
        if (children[start].type === "folder") {
          await createNativeTree(children[start++], id, journal);
          continue;
        }
        let end = start + 1;
        while (end < children.length && end - start < 32 && children[end].type !== "folder") end++;
        await createNativeBatch(children.slice(start, end), id, journal);
        start = end;
      }
      return id;
    }

    async function archiveRecovery(journal, reason) {
      // 恢复材料独立保存，普通历史备份设为零或被裁剪时仍可找回。
      const key =
        reason === "completed"
          ? "homepage_bookmark_transfer_last_completed"
          : `homepage_bookmark_transfer_recovery_${journal.id}`;
      await callExtensionApi(api, area, "set", [{ [key]: { ...journal, archivedAt: Date.now(), reason } }]);
      logger.info("[bookmarks] 已保存独立移动恢复材料", { transferId: journal.id, reason });
    }

    function collectHomeIds(node) {
      return [node.id, ...(node.type === "folder" ? (node.children || []).flatMap(collectHomeIds) : [])];
    }

    async function verifyNativeTarget(journal, rootId) {
      const parent = await subtree(journal.targetId);
      if (parent.url || parent.unmodifiable) throw new Error("target_missing");
      const created = await subtree(rootId);
      if (created.parentId !== journal.targetId || !matchesCreatedNative(journal.source, created, journal.created))
        throw new Error("target_changed");
    }

    function assertHomeTarget(data, rootId, targetId, expectedNodes) {
      const { list } = getContainer(data, targetId);
      if (!list.includes(rootId)) throw new Error("target_changed");
      const actualContent = homeContent(homeTree(data, rootId));
      const expectedContent = homeContent(homeTree({ nodes: expectedNodes }, rootId));
      if (actualContent !== expectedContent) throw new Error("target_changed");
    }

    function assertHomepageSource(data, journal) {
      const source = homeTree(data, journal.source.id);
      if (JSON.stringify(source) !== JSON.stringify(journal.source)) throw new Error("source_changed");
      if (journal.sourcePlacement) {
        const actualPlacement = collectPlacementSnapshot(data)[journal.source.id];
        if (
          !actualPlacement ||
          actualPlacement.parentKind !== journal.sourcePlacement.parentKind ||
          actualPlacement.parentId !== journal.sourcePlacement.parentId
        )
          throw new Error("source_changed");
      }
    }

    function verifyHomepageRemoval(data, ids) {
      for (const id of ids) {
        if (data.nodes[id] || !data._syncMeta?.nodeTombstones?.[id]) throw new Error("source_changed");
      }
      // 每个容器仅扫描一次，避免为每条已移出的书签重复遍历整个书签库。
      const hasRemoved = (id) => ids.has(id);
      if (data.groups.some((group) => group.nodes.some(hasRemoved))) throw new Error("source_changed");
      if (Object.values(data.nodes).some((node) => node.type === "folder" && node.children.some(hasRemoved)))
        throw new Error("source_changed");
    }

    async function finish(journal) {
      if (journal.changedSources?.length) throw new Error("source_changed");
      if (journal.direction === "to_homepage") {
        if (!journal.sourceRemovalStarted) {
          const initialSource = await subtree(journal.source.id);
          if (nativeFingerprint(initialSource) !== nativeFingerprint(journal.source)) throw new Error("source_changed");
        }
        const baseline = await readHome();
        const data = structuredClone(baseline);
        const converted = flattenHomeTree(journal.converted);
        if (data._syncMeta?.nodeTombstones?.[converted.id]) throw new Error("target_changed");
        if (!data.nodes[converted.id]) {
          const { list } = getContainer(data, journal.targetId);
          Object.assign(data.nodes, converted.nodes);
          list.splice(Math.min(journal.index ?? list.length, list.length), 0, converted.id);
          await saveHome(data, baseline, (latest) => {
            getContainer(latest, journal.targetId);
            if (latest.nodes[converted.id] || latest._syncMeta?.nodeTombstones?.[converted.id])
              throw new Error("target_changed");
          });
        }
        let stored = await readHome();
        assertHomeTarget(stored, converted.id, journal.targetId, converted.nodes);
        if (!journal.sourceRemovalStarted) {
          const latestSource = await subtree(journal.source.id);
          if (nativeFingerprint(latestSource) !== nativeFingerprint(journal.source)) throw new Error("source_changed");
          journal.sourceRemovalStarted = true;
          await writeJournal(journal);
        }
        // 保留删除阶段标记。中断后可继续清理剩余节点，因为本程序中的完整副本已逐项验证。
        await removeNativeSource(journal);
        verifyNativeRemoval(journal.source, await call("getTree", []));
        stored = await readHome();
        assertHomeTarget(stored, converted.id, journal.targetId, converted.nodes);
      } else {
        const rootId = await createNativeTree(journal.source, journal.targetId, journal);
        await verifyNativeTarget(journal, rootId);
        const baseline = await readHome();
        if (baseline.nodes[journal.source.id]) {
          assertHomepageSource(baseline, journal);
          const data = structuredClone(baseline);
          const ids = new Set(collectHomeIds(journal.source));
          for (const group of data.groups) group.nodes = group.nodes.filter((id) => !ids.has(id));
          for (const node of Object.values(data.nodes)) {
            if (node.type === "folder") node.children = node.children.filter((id) => !ids.has(id));
          }
          for (const id of ids) markNodeDeleted(data, id);
          journal.sourceRemovalStarted = true;
          await writeJournal(journal);
          await saveHome(data, baseline, (latest) => {
            assertHomepageSource(latest, journal);
          });
          const stored = await readHome();
          verifyHomepageRemoval(stored, ids);
          await verifyNativeTarget(journal, rootId);
        } else if (journal.sourceRemovalStarted) {
          const ids = new Set(collectHomeIds(journal.source));
          verifyHomepageRemoval(baseline, ids);
          await verifyNativeTarget(journal, rootId);
        } else {
          throw new Error("source_changed");
        }
      }
      // 只保留最近一次成功移动，未完成与主动保留的记录分别保留，避免每次成功都累积整棵树。
      await archiveRecovery(journal, "completed");
      if (journal.direction === "to_homepage") {
        const converted = flattenHomeTree(journal.converted);
        assertHomeTarget(await readHome(), converted.id, journal.targetId, converted.nodes);
      } else {
        await verifyNativeTarget(journal, journal.created[journal.source.id]);
      }
      await clearJournal(journal);
      logger.info("[bookmarks] 跨分组移动完成", { direction: journal.direction, transferId: journal.id });
      try {
        await onChanged();
      } catch (error) {
        logger.warn("[bookmarks] 移动已完成，界面刷新失败", error?.message);
      }
      return { ok: true };
    }

    function serialized(task) {
      const run = () => (locks?.request ? locks.request("homepage_bookmark_transfer", task) : task());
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
          schemaVersion: 2,
          targetId,
          index,
          created: {},
          pendingCreate: null,
          sourceRemovalStarted: false,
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
          journal.sourcePlacement = collectPlacementSnapshot(homepage)[id];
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
    async function countRemainingMarkers(journal) {
      if (journal.direction !== "to_browser") return 0;
      try {
        // 只读核对本次移动前缀，包含移到其他目录的副本。绝不按标题改写用户内容。
        const prefix = `【首页移动:${journal.id}:`;
        const nodes = [...(await call("getTree", []))];
        let count = 0;
        while (nodes.length) {
          const node = nodes.pop();
          if (node.title?.startsWith(prefix)) count++;
          for (const child of node.children || []) nodes.push(child);
        }
        return count;
      } catch (error) {
        // 权限撤销时仍可保存恢复材料，不能把读取失败显示成零个标记。
        logger.warn("[bookmarks] 无法统计残留移动标记", { transferId: journal.id, reason: error?.message });
        return null;
      }
    }

    const cancel = () =>
      serialized(async () => {
        const journal = await readJournal();
        if (!journal) return { ok: true, skipped: true };
        await archiveRecovery(journal, "keep_current_copies");
        const markerCount = await countRemainingMarkers(journal);
        await clearJournal(journal);
        logger.info("[bookmarks] 用户保留原始书签，清除未完成移动记录", {
          direction: journal.direction,
          transferId: journal.id,
        });
        return { ok: true, retainedCopies: true, markerCount };
      });
    const exportRecovery = async () => {
      const saved = await callExtensionApi(api, area, "get", [null]);
      const records = Object.entries(saved || {})
        .filter(
          ([key]) =>
            key.startsWith("homepage_bookmark_transfer_recovery_") ||
            key === "homepage_bookmark_transfer_last_completed",
        )
        .map(([, value]) => value);
      records.sort((left, right) => Number(right.archivedAt || 0) - Number(left.archivedAt || 0));
      const current = await readJournal();
      if (current) records.unshift(current);
      const data = { nodes: {}, groups: [{ id: "grp_all", order: -1, nodes: [] }] };
      const seen = new Set();
      for (const record of records) {
        if (!record?.source || seen.has(record.id)) continue;
        seen.add(record.id);
        const source = record.direction === "to_homepage" ? record.source : homeToNative(record.source);
        const converted = flattenHomeTree(buildHomeTree(source));
        Object.assign(data.nodes, converted.nodes);
        data.groups[0].nodes.push(converted.id);
        for (const changed of record.changedSources || []) {
          const observed = flattenHomeTree(buildHomeTree(changed));
          Object.assign(data.nodes, observed.nodes);
          data.groups[0].nodes.push(observed.id);
        }
      }
      return exportNetscapeBookmarksHtml(data);
    };
    return { move, recover, cancel, exportRecovery };
  }

  return { createBookmarkTransfer };
})();

export const createBookmarkTransfer = HomepageBookmarkTransfer.createBookmarkTransfer;
