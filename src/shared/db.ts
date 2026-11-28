/**
 * Tiny promise wrapper around IndexedDB. Shared by the service worker and extension pages
 * (same origin → same database).
 */
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from './settings';

const DB_NAME = 'dsc';
const DB_VERSION = 1;

export const STORES = {
  memories: 'memories',
  core: 'core',
  kdocs: 'kdocs',
  kchunks: 'kchunks',
  feed: 'feed',
  chat: 'chat',
  stats: 'stats',
  approvals: 'approvals',
  files: 'files',
  kv: 'kv',
} as const;
export type StoreName = (typeof STORES)[keyof typeof STORES];

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const mk = (name: string, keyPath: string, indexes: string[] = []) => {
        if (db.objectStoreNames.contains(name)) return;
        const s = db.createObjectStore(name, { keyPath });
        for (const i of indexes) s.createIndex(i, i);
      };
      mk(STORES.memories, 'id', ['kind', 'updatedAt']);
      mk(STORES.core, 'id');
      mk(STORES.kdocs, 'id');
      mk(STORES.kchunks, 'id', ['docId']);
      mk(STORES.feed, 'id', ['ts', 'activationId']);
      mk(STORES.chat, 'id', ['ts']);
      mk(STORES.stats, 'date');
      mk(STORES.approvals, 'id', ['ts']);
      mk(STORES.files, 'id', ['path', 'createdAt']);
      mk(STORES.kv, 'key');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const wrap = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export async function dbGet<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).get(key)) as Promise<T | undefined>;
}

export async function dbAll<T>(store: StoreName): Promise<T[]> {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).getAll()) as Promise<T[]>;
}

export async function dbByIndex<T>(store: StoreName, index: string, query: IDBValidKey | IDBKeyRange): Promise<T[]> {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).index(index).getAll(query)) as Promise<T[]>;
}

/** newest-first by index, limited */
export async function dbLatest<T>(store: StoreName, index: string, limit: number): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const out: T[] = [];
    const req = db.transaction(store).objectStore(store).index(index).openCursor(null, 'prev');
    req.onsuccess = () => {
      const c = req.result;
      if (!c || out.length >= limit) return resolve(out);
      out.push(c.value as T);
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function dbPut<T>(store: StoreName, value: T): Promise<void> {
  const db = await openDb();
  await wrap(db.transaction(store, 'readwrite').objectStore(store).put(value as any));
}

export async function dbPutMany<T>(store: StoreName, values: T[]): Promise<void> {
  if (!values.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const s = tx.objectStore(store);
  for (const v of values) s.put(v as any);
  await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
}

export async function dbDelete(store: StoreName, key: IDBValidKey | IDBKeyRange): Promise<void> {
  const db = await openDb();
  await wrap(db.transaction(store, 'readwrite').objectStore(store).delete(key));
}

export async function dbClear(store: StoreName): Promise<void> {
  const db = await openDb();
  await wrap(db.transaction(store, 'readwrite').objectStore(store).clear());
}

/** delete rows whose index value is below `upper` */
export async function dbDeleteBelow(store: StoreName, index: string, upper: number): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let n = 0;
    const tx = db.transaction(store, 'readwrite');
    const req = tx.objectStore(store).index(index).openCursor(IDBKeyRange.upperBound(upper, true));
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      c.delete(); n++; c.continue();
    };
    tx.oncomplete = () => resolve(n);
    tx.onerror = () => reject(tx.error);
  });
}

export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const row = await dbGet<{ key: string; value: T }>(STORES.kv, key);
  return row ? row.value : fallback;
}
export async function kvSet<T>(key: string, value: T): Promise<void> {
  await dbPut(STORES.kv, { key, value });
}

// ---------- settings live in chrome.storage.local (small, observable) ----------

export async function loadSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  return mergeSettings(settings ?? DEFAULT_SETTINGS);
}

export async function saveSettings(s: Settings): Promise<void> {
  await chrome.storage.local.set({ settings: s });
}

export async function patchSettings(fn: (s: Settings) => void): Promise<Settings> {
  const s = await loadSettings();
  fn(s);
  await saveSettings(s);
  return s;
}

export const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
