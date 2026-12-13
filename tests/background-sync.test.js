import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { createBackgroundSync } from "../src/js/background-sync.js";
import { defaultData, loadDataFromArea, saveData } from "../src/js/storage.js";
import { httpPullState } from "../src/js/sync_http_transport.js";
import { startSyncServer, stopSyncServer } from "./helpers/sync-server.js";

it("首页全关后的持久待办在后台重建与联网后同步，并保留发送期间的新改动", { timeout: 15000 }, async () => {
  const originalApi = globalThis.chrome;
  const originalFetch = globalThis.fetch;
  const directory = await mkdtemp(path.join(os.tmpdir(), "homepage-background-sync-"));
  const backgrounds = [];
  let child;
  try {
    const service = await startSyncServer({ dataFile: path.join(directory, "state.json") });
    child = service.child;
    const data = defaultData();
    Object.assign(data.settings, {
      syncEnabled: true,
      syncInterval: "off",
      syncServerUrl: service.baseUrl,
      syncServerToken: "test-token",
    });
    const store = { homepage_data: structuredClone(data) };
    const alarms = [];
    const api = {
      runtime: {},
      storage: {
        local: {
          get(keys, callback) {
            const result = Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys])
                .filter((key) => key in store)
                .map((key) => [key, structuredClone(store[key])]),
            );
            callback(result);
          },
          set(values, callback) {
            Object.assign(store, structuredClone(values));
            callback();
          },
        },
      },
      alarms: { create: async (...args) => alarms.push(args), clear: async () => {} },
    };
    globalThis.chrome = api;
    const create = () => {
      const background = createBackgroundSync({ api, delayMs: 60000, logger: { info() {}, warn() {} } });
      backgrounds.push(background);
      return background;
    };
    const add = (current, id) => {
      current.nodes[id] = {
        id,
        type: "item",
        title: id,
        url: "https://test.invalid/" + id,
        updatedAt: Date.now(),
        iconType: "color",
      };
      current.groups[0].nodes.push(id);
      current._syncMeta = { ...current._syncMeta, lastWriteSource: "external" };
    };
    const saved = await loadDataFromArea();
    add(saved, "saved_from_popup");
    assert.equal(await saveData(saved), null);
    const first = create();
    await first.markPending(saved);
    first.stop();
    globalThis.fetch = async () => {
      throw new TypeError("offline");
    };
    const recovered = create();
    assert.equal((await recovered.wake()).ok, false);
    assert.ok(store.homepage_background_sync);
    assert.equal(store.homepage_sync_outbox.length, 1);
    globalThis.fetch = originalFetch;
    assert.equal((await recovered.wake()).ok, true);
    assert.equal(store.homepage_background_sync, null);
    let injected = false;
    globalThis.fetch = async (url, options) => {
      if (options?.method === "PUT" && !injected) {
        injected = true;
        const other = await loadDataFromArea();
        add(other, "during_background_push");
        await saveData(other);
        await recovered.markPending(other);
      }
      return originalFetch(url, options);
    };
    const next = await loadDataFromArea();
    add(next, "saved_from_sidebar");
    await saveData(next);
    await recovered.markPending(next);
    assert.equal((await recovered.wake()).ok, true);
    assert.ok(store.homepage_background_sync, "发送期间的新待办不能清除");
    assert.equal((await recovered.wake()).ok, true);
    const remote = await httpPullState({ baseUrl: service.baseUrl, token: "test-token" });
    assert.deepEqual(
      new Set(remote.doc.nodes.map((node) => node.id)),
      new Set(["saved_from_popup", "saved_from_sidebar", "during_background_push"]),
    );
    assert.ok(alarms.length > 0);
  } finally {
    for (const background of backgrounds) background.stop();
    globalThis.fetch = originalFetch;
    globalThis.chrome = originalApi;
    await stopSyncServer(child);
    await rm(directory, { recursive: true, force: true });
  }
});
