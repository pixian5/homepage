/**
 * 同一浏览器内的三方合并：以本页上次读到的快照为基线，只把本页实际修改叠加到最新磁盘数据。
 * 保留完整本地字段（上传图标、长标题、备份、凭据），不能复用会裁剪字段的云端同步投影。
 */
import { collectPlacementSnapshot } from "./data-utils.js";
import { createRuntimeDiagnostics } from "./runtime-diagnostics.js";
import { comparePlacementVersion } from "./sync_policy.js";

var HomepageLocalDataMerge = (() => {
  const diagnostics = createRuntimeDiagnostics();
  const copy = (value) => (value === undefined ? undefined : structuredClone(value));
  const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);

  function equal(left, right) {
    if (Object.is(left, right)) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    if (Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]))
    );
  }

  /** 按相邻锚点插入新增 ID，避免一侧新增书签被另一侧完整列表覆盖。 */
  function insertMissing(result, desired) {
    const members = new Set(result);
    for (let index = 0; index < desired.length; index += 1) {
      const id = desired[index];
      if (members.has(id)) continue;
      const after = desired.slice(index + 1).find((other) => members.has(other));
      const before = desired
        .slice(0, index)
        .reverse()
        .find((other) => members.has(other));
      const target =
        after !== undefined ? result.indexOf(after) : before !== undefined ? result.indexOf(before) + 1 : result.length;
      result.splice(target, 0, id);
      members.add(id);
    }
    return result;
  }

  function mergeOrder(base, local, disk) {
    const baseIds = new Set(base);
    const localIds = new Set(local);
    const diskIds = new Set(disk);
    const keptDisk = disk.filter((id) => !baseIds.has(id) || localIds.has(id));
    // 别的标签页已删除的旧 ID 不能因本页沿用旧列表被重新挂回。
    const keptLocal = local.filter((id) => !baseIds.has(id) || diskIds.has(id));
    const localOld = keptLocal.filter((id) => baseIds.has(id));
    const baseOld = base.filter((id) => localIds.has(id) && diskIds.has(id));
    const reordered = !equal(localOld, baseOld);
    return reordered ? insertMissing(keptLocal, keptDisk) : insertMissing(keptDisk, keptLocal);
  }

  function merge(base, local, disk) {
    if (equal(base, local)) return copy(disk);
    // 整个记录已由其它标签页删除，旧副本的局部编辑不能自动复活它。
    if (base !== undefined && disk === undefined) return undefined;
    if (Array.isArray(base) && Array.isArray(local) && Array.isArray(disk)) {
      if ([base, local, disk].every((list) => list.every((entry) => typeof entry === "string"))) {
        return mergeOrder(base, local, disk);
      }
      if ([base, local, disk].every((list) => list.every((entry) => isRecord(entry) && typeof entry.id === "string"))) {
        const maps = [base, local, disk].map((list) => Object.fromEntries(list.map((entry) => [entry.id, entry])));
        const merged = merge(maps[0], maps[1], maps[2]);
        const ids = mergeOrder(...[base, local, disk].map((list) => list.map((entry) => entry.id)));
        return ids.filter((id) => merged[id] !== undefined).map((id) => merged[id]);
      }
    }
    if ((base === undefined || isRecord(base)) && isRecord(local) && isRecord(disk)) {
      base = base || {};
      const result = {};
      for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(disk)])) {
        const field = (record) => (Object.hasOwn(record, key) ? record[key] : undefined);
        const value = merge(field(base), field(local), field(disk));
        if (value !== undefined) {
          // 用户导入的键不能通过 __proto__ 修改结果对象的原型。
          Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true });
        }
      }
      return result;
    }
    return copy(local);
  }

  /** 仅字段编辑时线性核对结构，避免为整库重建四套位置与裁决记录。 */
  function samePlacementStructure(left, right) {
    if (!left?.nodes || !right?.nodes || !Array.isArray(left.groups) || !Array.isArray(right.groups)) return false;
    const groups = new Map(right.groups.map((group) => [group.id, group]));
    if (groups.size !== left.groups.length) return false;
    for (const group of left.groups) {
      const other = groups.get(group.id);
      if (
        !other ||
        group.deletedAt !== other.deletedAt ||
        group.purgedAt !== other.purgedAt ||
        !equal(group.nodes, other.nodes)
      )
        return false;
    }
    const ids = Object.keys(left.nodes);
    if (ids.length !== Object.keys(right.nodes).length) return false;
    return ids.every((id) => {
      const node = left.nodes[id];
      const other = Object.hasOwn(right.nodes, id) ? right.nodes[id] : null;
      return (
        !!node &&
        !!other &&
        node.type === other.type &&
        node.deletedAt === other.deletedAt &&
        node.purgedAt === other.purgedAt &&
        (node.type !== "folder" || equal(node.children, other.children))
      );
    });
  }

  /** 旧数据含重复、孤儿或环时仍走完整修复，快速路径只接收有效树。 */
  function hasValidPlacementTree(data) {
    const seen = new Set();
    const stack = data.groups
      .filter((group) => !group.deletedAt && !group.purgedAt)
      .flatMap((group) => group.nodes || []);
    while (stack.length) {
      const id = stack.pop();
      const node = Object.hasOwn(data.nodes, id) ? data.nodes[id] : null;
      if (!node || node.deletedAt || node.purgedAt || seen.has(id)) return false;
      seen.add(id);
      if (node.type === "folder") for (const child of node.children || []) stack.push(child);
    }
    return Object.entries(data.nodes).every(([id, node]) => node?.deletedAt || node?.purgedAt || seen.has(id));
  }

  function rebaseHomepageChanges(base, local, disk) {
    const result = merge(base, local, disk);
    if (!isRecord(result?.nodes) || !Array.isArray(result.groups)) return result;
    if (samePlacementStructure(base, local) && samePlacementStructure(base, disk) && hasValidPlacementTree(base))
      return result;
    const before = collectPlacementSnapshot(base);
    const localPlaces = collectPlacementSnapshot(local);
    const diskPlaces = collectPlacementSnapshot(disk);
    const mergedPlaces = collectPlacementSnapshot(result);
    const root = result.groups.find((group) => group.id === "grp_all") || result.groups[0];
    const winners = new Map();
    const groupMaps = new Map(
      [base, local, disk, result].map((data) => [
        data,
        new Map((data?.groups || []).map((group) => [group.id, group])),
      ]),
    );

    const version = (data, nodeId, placement) => {
      if (!placement) return null;
      const clock = data?._syncMeta?.placementClock?.[nodeId];
      if (clock?.parentKind === placement.parentKind && clock?.parentId === placement.parentId) {
        return { ...clock, ...placement };
      }
      const parent =
        placement.parentKind === "folder"
          ? data?.nodes?.[placement.parentId]
          : groupMaps.get(data)?.get(placement.parentId);
      return {
        ...placement,
        updatedAt: Number(parent?.updatedAt || data?.lastUpdated) || 0,
        updatedBy: String(parent?.updatedBy || ""),
      };
    };

    for (const [nodeId, node] of Object.entries(result.nodes)) {
      if (!node || node.deletedAt || node.purgedAt) continue;
      const left = version(local, nodeId, localPlaces[nodeId]);
      const right = version(disk, nodeId, diskPlaces[nodeId]);
      const localChanged = !equal(before[nodeId], localPlaces[nodeId]);
      const diskChanged = !equal(before[nodeId], diskPlaces[nodeId]);
      let winner =
        localChanged && !diskChanged
          ? left
          : diskChanged && !localChanged
            ? right
            : comparePlacementVersion(left, right) > 0
              ? left
              : right;
      if (localChanged && diskChanged && left && right && !equal(localPlaces[nodeId], diskPlaces[nodeId])) {
        diagnostics.debugLog("placement_conflict", {
          nodeId,
          winnerParent: winner.parentId,
          winnerAt: winner.updatedAt,
        });
        console.info("[homepage] 裁决跨页面位置冲突", {
          nodeId,
          localParent: left.parentId,
          diskParent: right.parentId,
          winnerParent: winner.parentId,
          winnerAt: winner.updatedAt,
        });
      }
      if (!winner) winner = version(result, nodeId, mergedPlaces[nodeId]);
      if (!winner) continue;
      const parent =
        winner.parentKind === "folder" ? result.nodes[winner.parentId] : groupMaps.get(result).get(winner.parentId);
      if (
        !parent ||
        parent.deletedAt ||
        parent.purgedAt ||
        (winner.parentKind === "folder" && parent.type !== "folder")
      ) {
        if (!root) continue;
        console.warn("[homepage] 位置父容器已失效，恢复根目录", { nodeId, parentId: winner.parentId });
        diagnostics.debugLog("placement_parent_missing", { nodeId, parentId: winner.parentId });
        winner = { ...winner, parentKind: "group", parentId: root.id, index: root.nodes.length };
      }
      winners.set(nodeId, winner);
    }

    // 不同页面同时互移文件夹也可能构成环，固定把环中最小 ID 挂回根目录。
    const visited = new Set();
    for (const nodeId of [...winners.keys()].sort()) {
      const chain = [];
      const offsets = new Map();
      let current = nodeId;
      while (!visited.has(current) && winners.get(current)?.parentKind === "folder") {
        const repeated = offsets.get(current);
        if (repeated !== undefined) {
          const rescueId = chain.slice(repeated).sort()[0];
          if (root) {
            console.warn("[homepage] 并发移动形成文件夹环，恢复根目录", { nodeId: rescueId });
            diagnostics.debugLog("placement_cycle", { nodeId: rescueId });
            winners.set(rescueId, {
              ...winners.get(rescueId),
              parentKind: "group",
              parentId: root.id,
              index: root.nodes.length,
            });
          }
          break;
        }
        offsets.set(current, chain.length);
        chain.push(current);
        current = winners.get(current).parentId;
      }
      for (const id of chain) visited.add(id);
    }

    const containers = [
      ...result.groups.map((group) => ({ kind: "group", id: group.id, parent: group, key: "nodes" })),
      ...Object.entries(result.nodes)
        .filter(([, node]) => node?.type === "folder")
        .map(([id, node]) => ({ kind: "folder", id, parent: node, key: "children" })),
    ];
    const containerIndex = { group: new Map(), folder: new Map() };
    for (const container of containers) {
      const seen = new Set();
      container.members = seen;
      containerIndex[container.kind].set(container.id, container);
      container.parent[container.key] = (container.parent[container.key] || []).filter((id) => {
        const winner = winners.get(id);
        if (!winner || winner.parentKind !== container.kind || winner.parentId !== container.id || seen.has(id))
          return false;
        seen.add(id);
        return true;
      });
    }
    for (const [nodeId, winner] of winners) {
      const container = containerIndex[winner.parentKind]?.get(winner.parentId);
      const list = container?.parent[container.key];
      if (!list || container.members.has(nodeId)) continue;
      list.splice(Math.max(0, Math.min(Number(winner.index) || 0, list.length)), 0, nodeId);
      container.members.add(nodeId);
    }
    if (!isRecord(result._syncMeta)) result._syncMeta = {};
    result._syncMeta.placementClock = Object.fromEntries(winners);
    return result;
  }

  return { rebaseHomepageChanges };
})();

export const rebaseHomepageChanges = HomepageLocalDataMerge.rebaseHomepageChanges;
