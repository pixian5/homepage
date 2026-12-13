import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { markNodeDeleted, mergeRootBookmarkData } from "../src/js/data-utils.js";
import { exportSyncBundle, importSyncBundle } from "../src/js/sync_bundle.js";
import { _setDeviceIdForTests, createDocId } from "../src/js/sync_ids.js";
import { mergeHomepage, mergeNode, mergePlacements, newerField } from "../src/js/sync_merge.js";
import {
  nextSyncTimestamp,
  normalizeSyncInterval,
  SYNC_TOTAL_SOFT_BYTES,
  syncBytesBudgetLevel,
  syncIntervalToMs,
} from "../src/js/sync_policy.js";
import {
  collectPlacementSnapshot,
  estimateSyncProjectionBytes,
  hashSyncDocument,
  stampChangedPlacementClock,
  syncDocumentToHomepageShape,
  toSyncDocument,
} from "../src/js/sync_projection.js";
import { mergeSettingsByClock, stampChangedSyncSettings } from "../src/js/sync_settings.js";

function baseData(overrides = {}) {
  return {
    schemaVersion: 1,
    settings: { language: "zh-CN", syncEnabled: true, showSearch: true },
    groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["n1"], updatedAt: 1000, updatedBy: "dev_a" }],
    nodes: {
      n1: {
        id: "n1",
        type: "item",
        title: "A",
        url: "https://a.example/",
        iconType: "auto",
        iconData: "",
        color: "",
        updatedAt: 1000,
        updatedBy: "dev_a",
        createdAt: 1000,
      },
    },
    backups: [],
    lastUpdated: 1000,
    ...overrides,
  };
}

describe("sync_policy", () => {
  it("设置编辑在系统时钟回拨后仍推进已接收的未来版本", () => {
    const data = baseData({
      _syncMeta: { settingsClock: { language: { updatedAt: 9000, updatedBy: "peer" } } },
      settings: { language: "en" },
    });
    stampChangedSyncSettings(data, { language: "zh-CN" }, { deviceId: "local", now: 1000 });
    assert.equal(data._syncMeta.settingsClock.language.updatedAt, 9001);
    const merged = mergeSettingsByClock(data.settings, { language: "zh-CN" }, data._syncMeta.settingsClock, {
      language: { updatedAt: 9000, updatedBy: "peer" },
    });
    assert.equal(merged.settings.language, "en");
  });
  it("budget levels", () => {
    assert.equal(syncBytesBudgetLevel(0), "green");
    assert.equal(syncBytesBudgetLevel(SYNC_TOTAL_SOFT_BYTES), "yellow");
    assert.equal(syncBytesBudgetLevel(999999), "green");
    assert.equal(syncBytesBudgetLevel(17 * 1024 * 1024), "red");
  });

  it("advances past an observed future clock", () => {
    const future = 4_102_444_800_000;
    assert.equal(nextSyncTimestamp(2_000, future), future + 1);
  });

  it("sync interval normalize and ms", () => {
    assert.equal(normalizeSyncInterval("1h"), "1h");
    assert.equal(normalizeSyncInterval("nope"), "5m");
    assert.equal(syncIntervalToMs("off"), 0);
    assert.equal(syncIntervalToMs("1m"), 60_000);
    assert.equal(syncIntervalToMs("1h"), 3_600_000);
    assert.equal(syncIntervalToMs("1d"), 86_400_000);
  });
});

describe("newerField", () => {
  it("newer timestamp wins", () => {
    const r = newerField("old", 1, "dev_a", "new", 2, "dev_b");
    assert.equal(r.value, "new");
  });

  it("empty does not overwrite non-empty on tie", () => {
    const r = newerField("keep", 5, "dev_a", "", 5, "dev_b");
    assert.equal(r.value, "keep");
  });

  it("deviceId tie-break is deterministic", () => {
    const r = newerField("x", 5, "dev_a", "y", 5, "dev_z");
    assert.equal(r.value, "y");
  });
});

describe("toSyncDocument", () => {
  it("strips upload icon data and backups stay local-only", () => {
    const data = baseData({
      nodes: {
        n1: {
          id: "n1",
          type: "item",
          title: "A",
          url: "https://a.example/",
          iconType: "upload",
          iconData: "data:image/png;base64,aaaa",
          color: "",
          updatedAt: 1000,
        },
      },
      backups: [{ id: "b1", ts: 1, data: {} }],
      settings: {
        language: "zh-CN",
        syncEnabled: true,
        backgroundType: "custom",
        backgroundCustom: "data:image/png;base64,huge",
      },
    });
    const doc = toSyncDocument(data, { deviceId: "dev_a", docId: "doc1", revision: 1 });
    assert.equal(doc.schema, "homepage.sync.doc.v1");
    assert.equal(doc.nodes[0].iconType, "auto");
    assert.equal(doc.nodes[0].iconData, "");
    assert.equal(doc.settings.backgroundCustom, "");
    assert.ok(doc.placements.some((p) => p.nodeId === "n1" && p.parentKind === "group"));
    assert.equal(hashSyncDocument(doc), doc.contentHash);
  });

  it("projects settings clocks but never projects sync server token", () => {
    const data = baseData({
      settings: {
        language: "zh-CN",
        syncEnabled: true,
        syncTransport: "http",
        syncServerUrl: "https://sync.example",
        syncServerToken: "secret-token",
        theme: "dark",
      },
      _syncMeta: {
        settingsClock: {
          theme: { updatedAt: 3000, updatedBy: "dev_a" },
          syncServerToken: { updatedAt: 4000, updatedBy: "dev_a" },
        },
      },
    });
    const doc = toSyncDocument(data, { deviceId: "dev_a", docId: "doc1", revision: 1 });
    assert.equal(doc.settings.theme, "dark");
    assert.equal(doc.settings.syncEnabled, undefined);
    assert.equal(doc.settings.syncTransport, undefined);
    assert.equal(doc.settings.syncServerUrl, undefined);
    assert.equal(doc.settings.syncInterval, undefined);
    assert.equal(doc.settings.syncServerToken, undefined);
    assert.deepEqual(doc.settingsMeta.theme, { updatedAt: 3000, updatedBy: "dev_a" });
    assert.equal(doc.settingsMeta.syncServerToken, undefined);
  });

  it("roundtrips a real root folder and its children", () => {
    const data = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["folder"], updatedAt: 1000 }],
      nodes: {
        ...baseData().nodes,
        folder: {
          id: "folder",
          type: "folder",
          title: "工作",
          children: ["n1"],
          updatedAt: 1000,
        },
      },
    });
    const doc = toSyncDocument(data, { deviceId: "dev_a", docId: "doc1", revision: 1 });
    assert.ok(doc.placements.some((row) => row.nodeId === "folder" && row.parentId === "grp_all"));
    assert.ok(doc.placements.some((row) => row.nodeId === "n1" && row.parentId === "folder"));
    const restored = syncDocumentToHomepageShape(doc);
    assert.deepEqual(restored.groups[0].nodes, ["folder"]);
    assert.deepEqual(restored.nodes.folder.children, ["n1"]);
  });

  it("projects invisible group tombstones", () => {
    const data = baseData({
      _syncMeta: {
        groupTombstones: [{ id: "g0", name: "Deleted", order: 0, updatedAt: 3000, deletedAt: 3000 }],
      },
    });
    const doc = toSyncDocument(data, { deviceId: "dev_a", docId: "doc1", revision: 1, writtenAt: 4000 });
    assert.ok(doc.groups.some((group) => group.id === "g0" && group.deletedAt === 3000));
  });

  it("estimateSyncProjectionBytes returns positive size", () => {
    const n = estimateSyncProjectionBytes(baseData());
    assert.ok(n > 50);
  });
});

describe("mergeHomepage", () => {
  it("S8 empty remote does not wipe local", () => {
    const local = baseData();
    const remote = toSyncDocument(
      { schemaVersion: 1, settings: {}, groups: [], nodes: {}, backups: [], lastUpdated: 9999 },
      { deviceId: "dev_b", docId: "doc1", revision: 2, writtenAt: 9999 },
    );
    const result = mergeHomepage(local, remote, { deviceId: "dev_a" });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "empty_remote");
    assert.equal(result.state.nodes.n1.title, "A");
  });

  it("S3 both sides add different nodes keeps both", () => {
    const local = baseData();
    const remoteData = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["n2"], updatedAt: 2000, updatedBy: "dev_b" }],
      nodes: {
        n2: {
          id: "n2",
          type: "item",
          title: "B",
          url: "https://b.example/",
          iconType: "auto",
          iconData: "",
          color: "",
          updatedAt: 2000,
          updatedBy: "dev_b",
          createdAt: 2000,
        },
      },
      lastUpdated: 2000,
    });
    // remote only has n2; merge with local n1
    const remote = toSyncDocument(remoteData, { deviceId: "dev_b", docId: "doc1", revision: 2, writtenAt: 2000 });
    // Fix remote placements: only n2 — local will contribute n1 via its projection inside merge
    const result = mergeHomepage(local, remote, { deviceId: "dev_a" });
    assert.equal(result.ok, true);
    assert.ok(result.state.nodes.n1);
    assert.ok(result.state.nodes.n2);
    const g = result.state.groups.find((x) => x.id === "grp_all");
    assert.ok(g.nodes.includes("n1"));
    assert.ok(g.nodes.includes("n2"));
  });

  it("keeps a moved node only in its newest parent", () => {
    const local = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["n1", "folder"], updatedAt: 1000 }],
      nodes: {
        ...baseData().nodes,
        folder: { id: "folder", type: "folder", title: "工作", children: [], updatedAt: 1000 },
      },
    });
    const remoteData = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["folder"], updatedAt: 2000 }],
      nodes: {
        ...baseData().nodes,
        folder: { id: "folder", type: "folder", title: "工作", children: ["n1"], updatedAt: 2100 },
      },
      lastUpdated: 2100,
    });
    const remote = toSyncDocument(remoteData, {
      deviceId: "dev_b",
      docId: "doc1",
      revision: 2,
      writtenAt: 2100,
    });

    const result = mergeHomepage(local, remote, { deviceId: "dev_a", now: 2200 });
    assert.equal(result.ok, true);
    assert.deepEqual(result.state.groups[0].nodes, ["folder"]);
    assert.deepEqual(result.state.nodes.folder.children, ["n1"]);
  });

  it("does not revive an old position when the stale parent has an unrelated newer edit", () => {
    const item = baseData().nodes.n1;
    const folder = { id: "folder", type: "folder", title: "工作", children: ["n1"], updatedAt: 2000 };
    const local = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["folder"], updatedAt: 2000 }],
      nodes: { n1: item, folder },
      lastUpdated: 2000,
    });
    const beforeMove = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["n1", "folder"], updatedAt: 1000 }],
      nodes: { n1: item, folder: { ...folder, children: [], updatedAt: 1000 } },
    });
    stampChangedPlacementClock(local, collectPlacementSnapshot(beforeMove), {
      deviceId: "chrome",
      now: 2000,
    });

    const stale = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["n1", "folder", "other"], updatedAt: 3000 }],
      nodes: {
        n1: item,
        folder: { ...folder, children: [], updatedAt: 1000 },
        other: { id: "other", type: "item", title: "Other", url: "https://other.example/", updatedAt: 3000 },
      },
      lastUpdated: 3000,
    });
    stale._syncMeta = {
      placementClock: {
        n1: { parentKind: "group", parentId: "grp_all", index: 0, updatedAt: 1000, updatedBy: "firefox" },
        folder: { parentKind: "group", parentId: "grp_all", index: 1, updatedAt: 1000, updatedBy: "firefox" },
        other: { parentKind: "group", parentId: "grp_all", index: 2, updatedAt: 3000, updatedBy: "firefox" },
      },
    };
    const remote = toSyncDocument(stale, { deviceId: "firefox", docId: "doc1", revision: 2, writtenAt: 3000 });
    const result = mergeHomepage(local, remote, { deviceId: "chrome", now: 4000 });

    assert.equal(result.ok, true);
    assert.deepEqual(result.state.groups[0].nodes, ["folder", "other"]);
    assert.deepEqual(result.state.nodes.folder.children, ["n1"]);
    assert.equal(result.state._syncMeta.placementClock.n1.parentId, "folder");
  });

  it("merges newer fields for existing IDs while add-only import keeps local fields", () => {
    const local = baseData();
    const incoming = baseData({
      nodes: { n1: { ...baseData().nodes.n1, title: "New", updatedAt: 5000, titleUpdatedAt: 5000 } },
      lastUpdated: 5000,
    });
    const addOnly = structuredClone(local);
    mergeRootBookmarkData(addOnly, structuredClone(incoming));
    assert.equal(addOnly.nodes.n1.title, "A");

    const remote = toSyncDocument(incoming, { deviceId: "import", docId: "doc-import", writtenAt: 5000 });
    const merged = mergeHomepage(local, remote, { deviceId: "local", now: 6000 });
    assert.equal(merged.state.nodes.n1.title, "New");
  });

  it("removes placement clocks for nodes that are no longer visible", () => {
    const data = baseData({
      _syncMeta: {
        placementClock: {
          n1: { parentKind: "group", parentId: "grp_all", index: 0, updatedAt: 1000, updatedBy: "dev_a" },
          deleted: { parentKind: "group", parentId: "grp_all", index: 1, updatedAt: 1000, updatedBy: "dev_a" },
        },
      },
    });
    stampChangedPlacementClock(data, collectPlacementSnapshot(data), { deviceId: "dev_a", now: 2000 });
    assert.deepEqual(Object.keys(data._syncMeta.placementClock), ["n1"]);
  });

  it("produces the same order regardless of merge direction", () => {
    const makeSide = (deviceId, nodeId) =>
      baseData({
        groups: [{ id: "grp_all", name: "全部", order: -1, nodes: [nodeId], updatedAt: 2000, updatedBy: deviceId }],
        nodes: {
          [nodeId]: {
            id: nodeId,
            type: "item",
            title: nodeId,
            url: `https://${nodeId}.example/`,
            updatedAt: 2000,
            updatedBy: deviceId,
            createdAt: 2000,
          },
        },
        lastUpdated: 2000,
      });
    const chrome = makeSide("chrome", "a");
    const firefox = makeSide("firefox", "b");
    const chromeDoc = toSyncDocument(chrome, { deviceId: "chrome", docId: "doc1", revision: 2, writtenAt: 2000 });
    const firefoxDoc = toSyncDocument(firefox, {
      deviceId: "firefox",
      docId: "doc1",
      revision: 2,
      writtenAt: 2000,
    });

    const onChrome = mergeHomepage(chrome, firefoxDoc, { deviceId: "chrome", now: 2100 });
    const onFirefox = mergeHomepage(firefox, chromeDoc, { deviceId: "firefox", now: 2100 });
    assert.equal(onChrome.ok, true);
    assert.equal(onFirefox.ok, true);
    assert.deepEqual(onChrome.state.groups[0].nodes, onFirefox.state.groups[0].nodes);
  });

  it("S4 delete tombstone wins over older live", () => {
    const local = baseData();
    const remoteData = baseData({
      nodes: {
        n1: {
          id: "n1",
          type: "item",
          title: "A",
          url: "https://a.example/",
          iconType: "auto",
          iconData: "",
          color: "",
          updatedAt: 500,
          deletedAt: 3000,
          updatedBy: "dev_b",
        },
      },
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: [], updatedAt: 3000, updatedBy: "dev_b" }],
      lastUpdated: 3000,
    });
    // force tombstone into projection by keeping deleted node in data.nodes
    const remote = toSyncDocument(
      {
        ...remoteData,
        nodes: remoteData.nodes,
        groups: remoteData.groups,
      },
      { deviceId: "dev_b", docId: "doc1", revision: 3, writtenAt: 3000 },
    );
    // toSyncDocument skips deleted from placements but keeps deleted nodes in nodes array — check
    assert.ok(remote.nodes.some((n) => n.id === "n1" && n.deletedAt));
    const result = mergeHomepage(local, remote, { deviceId: "dev_a" });
    assert.equal(result.ok, true);
    assert.equal(result.state.nodes.n1.deletedAt, 3000);
    assert.equal(result.state.groups[0].nodes.includes("n1"), false);
  });

  it("keeps a local delete tombstone when the remote still has the old live node", () => {
    const local = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: [], updatedAt: 3000, updatedBy: "dev_a" }],
      nodes: {
        n1: {
          id: "n1",
          type: "item",
          title: "A",
          url: "https://a.example/",
          iconType: "auto",
          updatedAt: 3000,
          deletedAt: 3000,
          updatedBy: "dev_a",
        },
      },
      lastUpdated: 3000,
    });
    const remote = toSyncDocument(baseData(), { deviceId: "dev_b", docId: "doc1", revision: 2, writtenAt: 2000 });
    const result = mergeHomepage(local, remote, { deviceId: "dev_a", now: 4000 });
    assert.equal(result.ok, true);
    assert.equal(result.state.nodes.n1.deletedAt, 3000);
    assert.equal(result.state.groups[0].nodes.includes("n1"), false);
  });

  it("keeps a deleted node deleted after the receiving device syncs it back", () => {
    const deletedOnChrome = baseData();
    markNodeDeleted(deletedOnChrome, "n1", 3000);
    deletedOnChrome.groups[0].nodes = [];
    deletedOnChrome.groups[0].updatedAt = 3000;
    const chromeDoc = toSyncDocument(deletedOnChrome, {
      deviceId: "chrome",
      docId: "doc1",
      revision: 2,
      writtenAt: 3000,
    });

    const firefoxResult = mergeHomepage(baseData(), chromeDoc, { deviceId: "firefox", now: 4000 });
    assert.equal(firefoxResult.ok, true);
    assert.equal(firefoxResult.state.nodes.n1.deletedAt, 3000);
    assert.equal(firefoxResult.state.groups[0].nodes.includes("n1"), false);

    const firefoxDoc = toSyncDocument(firefoxResult.state, {
      deviceId: "firefox",
      docId: "doc1",
      revision: 3,
      writtenAt: 4000,
    });
    assert.ok(firefoxDoc.nodes.some((node) => node.id === "n1" && node.deletedAt === 3000));

    const chromeResult = mergeHomepage(deletedOnChrome, firefoxDoc, { deviceId: "chrome", now: 5000 });
    assert.equal(chromeResult.ok, true);
    assert.equal(chromeResult.state.nodes.n1.deletedAt, 3000);
    assert.equal(chromeResult.state.groups[0].nodes.includes("n1"), false);
  });

  it("keeps a deleted group tombstone when the remote still has the old group", () => {
    const local = baseData({
      groups: [],
      nodes: {},
      _syncMeta: {
        groupTombstones: [{ id: "g1", name: "默认", order: 0, updatedAt: 3000, deletedAt: 3000, nodes: [] }],
      },
      lastUpdated: 3000,
    });
    const remote = toSyncDocument(baseData(), { deviceId: "dev_b", docId: "doc1", revision: 2, writtenAt: 2000 });
    const result = mergeHomepage(local, remote, { deviceId: "dev_a", now: 4000 });
    assert.equal(result.ok, true);
    assert.equal(
      result.state.groups.some((group) => group.id === "g1"),
      false,
    );
    assert.equal(result.state._syncMeta.groupTombstones[0].id, "g1");
  });

  it("newer title wins on same node", () => {
    const local = baseData();
    const remoteData = baseData({
      nodes: {
        n1: {
          id: "n1",
          type: "item",
          title: "RemoteTitle",
          url: "https://a.example/",
          iconType: "auto",
          iconData: "",
          color: "",
          updatedAt: 5000,
          titleUpdatedAt: 5000,
          updatedBy: "dev_b",
          createdAt: 1000,
        },
      },
      lastUpdated: 5000,
    });
    const remote = toSyncDocument(remoteData, { deviceId: "dev_b", docId: "doc1", revision: 4, writtenAt: 5000 });
    const result = mergeHomepage(local, remote, { deviceId: "dev_a" });
    assert.equal(result.ok, true);
    assert.equal(result.state.nodes.n1.title, "RemoteTitle");
  });

  it("remote bookmark update does not overwrite a newer local setting", () => {
    const local = baseData({
      settings: { language: "zh-CN", syncEnabled: true, showSearch: true, theme: "dark" },
      _syncMeta: {
        settingsClock: {
          theme: { updatedAt: 3000, updatedBy: "dev_a" },
        },
      },
    });
    const remoteData = baseData({
      settings: { language: "zh-CN", syncEnabled: true, showSearch: true, theme: "light" },
      _syncMeta: {
        settingsClock: {
          theme: { updatedAt: 1000, updatedBy: "dev_b" },
        },
      },
      nodes: {
        n1: {
          id: "n1",
          type: "item",
          title: "RemoteTitle",
          url: "https://a.example/",
          iconType: "auto",
          iconData: "",
          color: "",
          updatedAt: 5000,
          titleUpdatedAt: 5000,
          updatedBy: "dev_b",
          createdAt: 1000,
        },
      },
      lastUpdated: 5000,
    });
    const remote = toSyncDocument(remoteData, { deviceId: "dev_b", docId: "doc1", revision: 5, writtenAt: 5000 });
    const result = mergeHomepage(local, remote, { deviceId: "dev_a" });
    assert.equal(result.ok, true);
    assert.equal(result.state.nodes.n1.title, "RemoteTitle");
    assert.equal(result.state.settings.theme, "dark");
    assert.deepEqual(result.state._syncMeta.settingsClock.theme, { updatedAt: 3000, updatedBy: "dev_a" });
  });

  it("newer remote setting clock wins only for that setting", () => {
    const local = baseData({
      settings: { language: "zh-CN", syncEnabled: true, showSearch: true, theme: "dark", fontSize: 16 },
      _syncMeta: {
        settingsClock: {
          theme: { updatedAt: 1000, updatedBy: "dev_a" },
          fontSize: { updatedAt: 4000, updatedBy: "dev_a" },
        },
      },
    });
    const remoteData = baseData({
      settings: { language: "zh-CN", syncEnabled: true, showSearch: true, theme: "light", fontSize: 12 },
      _syncMeta: {
        settingsClock: {
          theme: { updatedAt: 5000, updatedBy: "dev_b" },
          fontSize: { updatedAt: 1000, updatedBy: "dev_b" },
        },
      },
      lastUpdated: 5000,
    });
    const remote = toSyncDocument(remoteData, { deviceId: "dev_b", docId: "doc1", revision: 6, writtenAt: 5000 });
    const result = mergeHomepage(local, remote, { deviceId: "dev_a" });
    assert.equal(result.ok, true);
    assert.equal(result.state.settings.theme, "light");
    assert.equal(result.state.settings.fontSize, 16);
  });

  it("legacy remote settings without clocks only fill missing keys", () => {
    const local = baseData({
      settings: { language: "zh-CN", syncEnabled: true, showSearch: true, theme: "dark" },
      _syncMeta: {
        settingsClock: {
          theme: { updatedAt: 3000, updatedBy: "dev_a" },
        },
      },
    });
    const remoteData = baseData({
      settings: { language: "zh-CN", syncEnabled: true, showSearch: false, theme: "light" },
      lastUpdated: 8000,
    });
    const remote = toSyncDocument(remoteData, { deviceId: "dev_b", docId: "doc1", revision: 7, writtenAt: 8000 });
    const result = mergeHomepage(local, remote, { deviceId: "dev_a" });
    assert.equal(result.ok, true);
    assert.equal(result.state.settings.theme, "dark");
    assert.equal(result.state.settings.showSearch, true);
  });

  it("purged rejects older live from other side", () => {
    const left = {
      id: "n1",
      type: "item",
      title: "gone",
      url: "https://a.example/",
      updatedAt: 100,
      purgedAt: 9000,
      updatedBy: "dev_a",
    };
    const right = {
      id: "n1",
      type: "item",
      title: "stale",
      url: "https://a.example/",
      updatedAt: 8000,
      updatedBy: "dev_b",
    };
    const m = mergeNode(left, right);
    assert.ok(m.purgedAt);
  });
});

describe("mergePlacements", () => {
  it("union placements from both sides", () => {
    const left = [{ nodeId: "n1", parentKind: "group", parentId: "g1", index: 0, updatedAt: 1, updatedBy: "a" }];
    const right = [{ nodeId: "n2", parentKind: "group", parentId: "g1", index: 1, updatedAt: 2, updatedBy: "b" }];
    const m = mergePlacements(left, right);
    assert.equal(m.length, 2);
  });

  it("selects one newest parent per node", () => {
    const oldPlacement = {
      nodeId: "n1",
      parentKind: "group",
      parentId: "grp_all",
      index: 0,
      updatedAt: 1000,
      updatedBy: "a",
    };
    const movedPlacement = {
      nodeId: "n1",
      parentKind: "folder",
      parentId: "folder",
      index: 0,
      updatedAt: 2000,
      updatedBy: "b",
    };

    assert.deepEqual(mergePlacements([oldPlacement], [movedPlacement]), [movedPlacement]);
    assert.deepEqual(mergePlacements([movedPlacement], [oldPlacement]), [movedPlacement]);
  });
});

describe("sync regression coverage", () => {
  it("reports an identical repeated remote merge as not applied", () => {
    const remote = toSyncDocument(baseData(), {
      deviceId: "dev_b",
      docId: "doc1",
      revision: 2,
      writtenAt: 2000,
    });
    const first = mergeHomepage(baseData(), remote, { deviceId: "dev_a", now: 2100 });
    assert.equal(first.ok, true);
    const second = mergeHomepage(first.state, remote, { deviceId: "dev_a", now: 2200 });

    assert.equal(second.ok, true);
    assert.equal(second.stats.applied, false);
  });

  it("keeps independent title and url edits when field clocks are present", () => {
    const local = baseData();
    local.nodes.n1.urlUpdatedAt = 1000;
    local.nodes.n1.title = "Title from A";
    local.nodes.n1.titleUpdatedAt = 3000;
    local.nodes.n1.updatedAt = 3000;
    local.nodes.n1.updatedBy = "dev_a";
    const remoteData = baseData();
    remoteData.nodes.n1.titleUpdatedAt = 1000;
    remoteData.nodes.n1.url = "https://edited.example/";
    remoteData.nodes.n1.urlUpdatedAt = 3100;
    remoteData.nodes.n1.updatedAt = 3100;
    remoteData.nodes.n1.updatedBy = "dev_b";
    const remote = toSyncDocument(remoteData, {
      deviceId: "dev_b",
      docId: "doc1",
      revision: 2,
      writtenAt: 3100,
    });

    const result = mergeHomepage(local, remote, { deviceId: "dev_a", now: 3200 });

    assert.equal(result.state.nodes.n1.title, "Title from A");
    assert.equal(result.state.nodes.n1.url, "https://edited.example/");
  });

  it("allows a local edit to advance past a remote future clock", () => {
    const future = 4_102_444_800_000;
    const remoteData = baseData();
    remoteData.nodes.n1.title = "Future title";
    remoteData.nodes.n1.titleUpdatedAt = future;
    remoteData.nodes.n1.updatedAt = future;
    remoteData.nodes.n1.updatedBy = "dev_future";
    const remote = toSyncDocument(remoteData, {
      deviceId: "dev_future",
      docId: "doc1",
      revision: 2,
      writtenAt: future,
    });
    const received = mergeHomepage(baseData(), remote, { deviceId: "dev_a", now: 2000 }).state;
    const localClock = nextSyncTimestamp(3000, received.nodes.n1.updatedAt, received.nodes.n1.titleUpdatedAt);
    received.nodes.n1.title = "Recovered local title";
    received.nodes.n1.titleUpdatedAt = localClock;
    received.nodes.n1.updatedAt = localClock;
    received.nodes.n1.updatedBy = "dev_a";

    const result = mergeHomepage(received, remote, { deviceId: "dev_a", now: 4000 });

    assert.equal(result.state.nodes.n1.title, "Recovered local title");
  });

  it("retains a 61-day tombstone so an offline node cannot revive", () => {
    const day = 24 * 60 * 60 * 1000;
    const deleted = baseData();
    markNodeDeleted(deleted, "n1", 10_000);
    deleted.groups[0].nodes = [];
    const remote = toSyncDocument(deleted, {
      deviceId: "dev_a",
      docId: "doc1",
      revision: 2,
      writtenAt: 10_000 + 61 * day,
    });

    assert.ok(remote.nodes.some((node) => node.id === "n1" && node.deletedAt === 10_000));
    const result = mergeHomepage(baseData(), remote, { deviceId: "dev_b", now: 10_000 + 61 * day });
    assert.equal(result.state.nodes.n1.deletedAt, 10_000);
    assert.equal(result.state.groups[0].nodes.includes("n1"), false);
  });
});

describe("sync_bundle", () => {
  it("export/import roundtrip merges", () => {
    _setDeviceIdForTests("dev_test");
    const local = baseData();
    const other = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["n9"], updatedAt: 4000, updatedBy: "dev_c" }],
      nodes: {
        n9: {
          id: "n9",
          type: "item",
          title: "Z",
          url: "https://z.example/",
          iconType: "auto",
          iconData: "",
          color: "",
          updatedAt: 4000,
          updatedBy: "dev_c",
          createdAt: 4000,
        },
      },
      lastUpdated: 4000,
    });
    const bundle = exportSyncBundle(other, { deviceId: "dev_c", docId: createDocId() });
    const result = importSyncBundle(local, bundle, { deviceId: "dev_a" });
    assert.equal(result.ok, true);
    assert.ok(result.state.nodes.n1);
    assert.ok(result.state.nodes.n9);
  });

  it("rejects encrypted E2EE envelopes and invalid bundle shapes explicitly", () => {
    const local = baseData();
    assert.deepEqual(
      importSyncBundle(
        local,
        { schema: "homepage.sync.e2ee.v1", encrypted: true, ciphertext: "abc" },
        { deviceId: "d" },
      ),
      { ok: false, reason: "encrypted_bundle_unsupported" },
    );
    assert.deepEqual(
      importSyncBundle(
        local,
        { schema: "homepage.sync.bundle.v1", payload: { schema: "homepage.sync.e2ee.v1", encrypted: true } },
        { deviceId: "d" },
      ),
      { ok: false, reason: "encrypted_bundle_unsupported" },
    );
    assert.deepEqual(importSyncBundle(local, ["not", "an", "object"], { deviceId: "d" }), {
      ok: false,
      reason: "invalid_bundle",
    });
  });
});

describe("mergeSettingsByClock convergence", () => {
  // 回归：时钟完全一致（updatedAt 与 updatedBy 都相同）但值不同时，
  // 「远端优先」会让两端互相采纳对方的值，形成永久来回切换。
  it("converges to the same value from both directions on an exact clock tie", () => {
    const clock = { backgroundType: { updatedAt: 1000, updatedBy: "dev_a" } };
    const a = { backgroundType: "color" };
    const b = { backgroundType: "bing" };
    const ab = mergeSettingsByClock(a, b, clock, clock).settings.backgroundType;
    const ba = mergeSettingsByClock(b, a, clock, clock).settings.backgroundType;
    assert.equal(ab, ba, "两个方向必须收敛到同一个值，否则会来回切换");
  });

  it("still prefers the strictly newer clock", () => {
    const localClock = { backgroundType: { updatedAt: 2000, updatedBy: "dev_a" } };
    const remoteClock = { backgroundType: { updatedAt: 1000, updatedBy: "dev_b" } };
    const merged = mergeSettingsByClock(
      { backgroundType: "color" },
      { backgroundType: "bing" },
      localClock,
      remoteClock,
    );
    assert.equal(merged.settings.backgroundType, "color");
  });

  it("rescues live nodes orphaned by a concurrent folder deletion without deadlocking", () => {
    const local = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["fld_work"], updatedAt: 3000 }],
      nodes: {
        fld_work: { id: "fld_work", type: "folder", title: "工作", children: ["n1"], updatedAt: 1000 },
        n1: {
          id: "n1",
          type: "item",
          title: "New Bookmark",
          url: "https://new.example/",
          updatedAt: 2500,
          createdAt: 2500,
          updatedBy: "dev_a",
        },
      },
      _syncMeta: {
        placementClock: {
          fld_work: { parentKind: "group", parentId: "grp_all", index: 0, updatedAt: 1000, updatedBy: "dev_a" },
          n1: { parentKind: "folder", parentId: "fld_work", index: 0, updatedAt: 2500, updatedBy: "dev_a" },
        },
      },
      lastUpdated: 3000,
    });
    const remoteDeleted = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["fld_work"], updatedAt: 4000 }],
      nodes: { fld_work: { id: "fld_work", type: "folder", title: "工作", children: [], updatedAt: 1000 } },
      lastUpdated: 4000,
    });
    markNodeDeleted(remoteDeleted, "fld_work", 4000);
    remoteDeleted.groups[0].nodes = [];
    const remote = toSyncDocument(remoteDeleted, { deviceId: "dev_b", docId: "doc1", revision: 3, writtenAt: 4000 });

    const result = mergeHomepage(local, remote, { deviceId: "dev_a", now: 5000 });
    assert.equal(result.ok, true, "父文件夹被对端删除时不得因 missing_local_ids 卡死同步");
    assert.ok(result.state.nodes.fld_work.deletedAt, "已删文件夹墓碑保留");
    assert.ok(result.state.nodes.n1 && !result.state.nodes.n1.deletedAt, "存活子节点被挽救");
    assert.ok(result.state.groups[0].nodes.includes("n1"), "孤立存活节点应回挂至 grp_all");
    assert.equal(result.state._syncMeta.placementClock.n1.parentId, "grp_all");
  });

  it("deterministically breaks concurrent folder move cycles without losing either subtree", () => {
    const folderA = { id: "fld_a", type: "folder", title: "A", children: ["itm_a"], updatedAt: 1000 };
    const folderB = { id: "fld_b", type: "folder", title: "B", children: ["itm_b"], updatedAt: 1000 };
    const itemA = { id: "itm_a", type: "item", title: "A1", url: "https://a1.example/", updatedAt: 1000 };
    const itemB = { id: "itm_b", type: "item", title: "B1", url: "https://b1.example/", updatedAt: 1000 };

    const chrome = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["fld_b"], updatedAt: 5000 }],
      nodes: {
        fld_a: { ...folderA, children: ["itm_a"] },
        fld_b: { ...folderB, children: ["itm_b", "fld_a"] },
        itm_a: itemA,
        itm_b: itemB,
      },
      _syncMeta: {
        placementClock: {
          fld_b: { parentKind: "group", parentId: "grp_all", index: 0, updatedAt: 1000, updatedBy: "chrome" },
          fld_a: { parentKind: "folder", parentId: "fld_b", index: 1, updatedAt: 5000, updatedBy: "chrome" },
          itm_a: { parentKind: "folder", parentId: "fld_a", index: 0, updatedAt: 1000, updatedBy: "chrome" },
          itm_b: { parentKind: "folder", parentId: "fld_b", index: 0, updatedAt: 1000, updatedBy: "chrome" },
        },
      },
      lastUpdated: 5000,
    });
    const firefox = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["fld_a"], updatedAt: 5100 }],
      nodes: {
        fld_a: { ...folderA, children: ["itm_a", "fld_b"] },
        fld_b: { ...folderB, children: ["itm_b"] },
        itm_a: itemA,
        itm_b: itemB,
      },
      _syncMeta: {
        placementClock: {
          fld_a: { parentKind: "group", parentId: "grp_all", index: 0, updatedAt: 1000, updatedBy: "firefox" },
          fld_b: { parentKind: "folder", parentId: "fld_a", index: 1, updatedAt: 5100, updatedBy: "firefox" },
          itm_a: { parentKind: "folder", parentId: "fld_a", index: 0, updatedAt: 1000, updatedBy: "firefox" },
          itm_b: { parentKind: "folder", parentId: "fld_b", index: 0, updatedAt: 1000, updatedBy: "firefox" },
        },
      },
      lastUpdated: 5100,
    });

    const firefoxDoc = toSyncDocument(firefox, { deviceId: "firefox", docId: "doc1", revision: 2, writtenAt: 5100 });
    const chromeDoc = toSyncDocument(chrome, { deviceId: "chrome", docId: "doc1", revision: 2, writtenAt: 5000 });
    const onChrome = mergeHomepage(chrome, firefoxDoc, { deviceId: "chrome", now: 6000 });
    const onFirefox = mergeHomepage(firefox, chromeDoc, { deviceId: "firefox", now: 6000 });

    assert.equal(onChrome.ok, true);
    assert.equal(onFirefox.ok, true);
    for (const side of [onChrome.state, onFirefox.state]) {
      for (const id of ["fld_a", "fld_b", "itm_a", "itm_b"]) {
        assert.ok(side.nodes[id] && !side.nodes[id].deletedAt, `${id} 必须保留`);
      }
      assert.ok(side.groups[0].nodes.length >= 1, "破环后至少有一个文件夹挂在根分组下");
    }
    assert.deepEqual(onChrome.state.groups[0].nodes, onFirefox.state.groups[0].nodes);
  });

  it("produces deterministic projection order and returns applied=false when only node/folder key order differs", () => {
    const liveFolder1 = {
      id: "fld_b",
      type: "folder",
      title: "Folder B",
      children: ["itm_live_1"],
      updatedAt: 2000,
      updatedBy: "dev_a",
    };
    const liveFolder2 = {
      id: "fld_a",
      type: "folder",
      title: "Folder A",
      children: ["itm_live_2"],
      updatedAt: 2000,
      updatedBy: "dev_a",
    };
    const tombItem = {
      id: "itm_178602",
      type: "item",
      title: "Old Deleted",
      url: "https://deleted.example/",
      iconType: "auto",
      updatedAt: 1500,
      deletedAt: 1500,
      updatedBy: "dev_a",
    };
    const liveItem1 = {
      id: "itm_live_1",
      type: "item",
      title: "Live 1",
      url: "https://one.example/",
      iconType: "auto",
      updatedAt: 2000,
      titleUpdatedAt: 2000,
      urlUpdatedAt: 2000,
      updatedBy: "dev_a",
    };
    const liveItem2 = {
      id: "itm_live_2",
      type: "item",
      title: "Live 2",
      url: "https://two.example/",
      iconType: "auto",
      updatedAt: 2000,
      titleUpdatedAt: 2000,
      urlUpdatedAt: 2000,
      updatedBy: "dev_a",
    };

    // 模拟 LevelDB 键名字母序反序列化：墓碑 itm_178602 排在存活节点之前
    const alphaOrdered = baseData({
      groups: [
        { id: "grp_all", name: "全部", order: -1, nodes: ["fld_b", "fld_a"], updatedAt: 2000, updatedBy: "dev_a" },
      ],
      nodes: {
        fld_a: liveFolder2,
        fld_b: liveFolder1,
        itm_178602: tombItem,
        itm_live_1: liveItem1,
        itm_live_2: liveItem2,
      },
      lastUpdated: 2000,
    });

    // 模拟内存中先存活后墓碑的插入顺序
    const liveFirstOrdered = baseData({
      groups: [
        { id: "grp_all", name: "全部", order: -1, nodes: ["fld_b", "fld_a"], updatedAt: 2000, updatedBy: "dev_a" },
      ],
      nodes: {
        itm_live_2: liveItem2,
        fld_b: liveFolder1,
        itm_live_1: liveItem1,
        fld_a: liveFolder2,
        itm_178602: tombItem,
      },
      lastUpdated: 2000,
    });

    const docA = toSyncDocument(alphaOrdered, { deviceId: "dev_a", docId: "doc_order", revision: 5, writtenAt: 3000 });
    const docB = toSyncDocument(liveFirstOrdered, {
      deviceId: "dev_a",
      docId: "doc_order",
      revision: 5,
      writtenAt: 3000,
    });

    assert.equal(docA.contentHash, docB.contentHash);
    assert.deepEqual(
      docA.nodes.map((n) => n.id),
      docB.nodes.map((n) => n.id),
    );
    assert.deepEqual(
      docA.placements.map((p) => `${p.parentKind}:${p.parentId}:${p.index}:${p.nodeId}`),
      docB.placements.map((p) => `${p.parentKind}:${p.parentId}:${p.index}:${p.nodeId}`),
    );

    const merged = mergeHomepage(alphaOrdered, docB, { deviceId: "dev_a", now: 3000 });
    assert.equal(merged.ok, true);
    assert.equal(merged.stats.applied, false);
  });

  it("ignores expired tombstones consistently under finite tombstoneTtlMs so pull-merge-prune cannot ping-pong", () => {
    const ttl = 30 * 24 * 60 * 60 * 1000;
    const deletedAt = 1000;
    const now = deletedAt + ttl + 5000;

    // 远端在墓碑过期前生成，仍携带 itm_expired 的墓碑
    const remoteSource = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["n1"], updatedAt: 2000, updatedBy: "dev_b" }],
    });
    remoteSource.nodes.n1.titleUpdatedAt = 1000;
    remoteSource.nodes.n1.urlUpdatedAt = 1000;
    remoteSource.nodes.itm_expired = {
      id: "itm_expired",
      type: "item",
      title: "Expired",
      url: "https://expired.test/",
      iconType: "auto",
      updatedAt: deletedAt,
      deletedAt,
      updatedBy: "dev_b",
    };
    const remoteDoc = toSyncDocument(remoteSource, {
      deviceId: "dev_b",
      docId: "doc_ttl",
      revision: 3,
      writtenAt: deletedAt + 1000,
    });

    // 本端已用 purge/prune 把过期墓碑清理出 nodes
    const localPruned = baseData({
      groups: [{ id: "grp_all", name: "全部", order: -1, nodes: ["n1"], updatedAt: 2000, updatedBy: "dev_b" }],
    });
    localPruned.nodes.n1.titleUpdatedAt = 1000;
    localPruned.nodes.n1.urlUpdatedAt = 1000;

    const merged = mergeHomepage(localPruned, remoteDoc, {
      deviceId: "dev_a",
      now,
      tombstoneTtlMs: ttl,
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.stats.applied, false, "过期墓碑不得重插或判定为有变更");
    assert.equal("itm_expired" in merged.state.nodes, false, "已过期的远端墓碑不得复活进本地 nodes");
  });
});
