/** 网页历史快照独立保存在 IndexedDB，主库仅持有不可变快照的引用。 */
import { getChromeApi } from "./shared-utils.js";

var HomepageBackupStore = (() => {
  const databaseName = "homepage_backups";
  const storeName = "snapshots";

  const enabled = () => !getChromeApi()?.storage?.local && !!globalThis.indexedDB;

  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("backup_store_blocked"));
    });
  }

  async function hydrate(data) {
    if (!data?.backupRefs?.length) return data;
    const database = await open();
    try {
      const backups = await new Promise((resolve, reject) => {
        const transaction = database.transaction(storeName, "readonly");
        const snapshots = transaction.objectStore(storeName);
        const results = new Array(data.backupRefs.length);
        data.backupRefs.forEach((reference, index) => {
          const request = snapshots.get(reference.key);
          request.onsuccess = () => {
            results[index] = request.result;
          };
        });
        transaction.oncomplete = () => resolve(results);
        transaction.onabort = () => reject(transaction.error || new Error("backup_read_failed"));
        transaction.onerror = () => {};
      });
      if (backups.some((backup) => !backup?.data)) throw new Error("backup_snapshot_missing");
      return { ...data, backups, backupRefs: undefined };
    } finally {
      database.close();
    }
  }

  async function stage(data) {
    if (!enabled()) return data;
    const snapshots = [];
    for (const backup of data.backups || []) {
      const text = JSON.stringify(backup);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      const key = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
      snapshots.push({ key, backup });
    }
    const database = await open();
    try {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(storeName, "readwrite");
        const store = transaction.objectStore(storeName);
        for (const { key, backup } of snapshots) {
          const lookup = store.getKey(key);
          lookup.onsuccess = () => {
            try {
              if (lookup.result === undefined) store.put(backup, key);
            } catch {
              transaction.abort();
            }
          };
        }
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error || new Error("backup_write_failed"));
        transaction.onerror = () => {};
      });
      return {
        ...data,
        backups: [],
        backupRefs: snapshots.map(({ key, backup }) => ({ key, id: backup.id, ts: backup.ts })),
      };
    } finally {
      database.close();
    }
  }

  async function prune(references) {
    if (!enabled()) return;
    const keep = new Set((references || []).map((reference) => reference.key));
    const database = await open();
    try {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(storeName, "readwrite");
        const store = transaction.objectStore(storeName);
        const request = store.openKeyCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          // 仅键游标不能调用 delete；通过同一事务的对象仓库删除，无需读取大快照。
          if (!keep.has(cursor.key)) store.delete(cursor.primaryKey);
          cursor.continue();
        };
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error || new Error("backup_cleanup_failed"));
        transaction.onerror = () => {};
      });
    } finally {
      database.close();
    }
  }

  return { enabled, hydrate, stage, prune };
})();

export const webBackupStore = HomepageBackupStore;
