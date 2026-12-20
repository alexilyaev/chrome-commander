import type { FileSyncDeps, SyncFile } from './file-sync';
import type { KeyValueStore } from './storage';

// A file handle cannot go into chrome.storage, but IndexedDB keeps it, and the
// service worker and the pages share the extension's IndexedDB.
const DB_NAME = 'chrome-commander';
const DB_VERSION = 1;
const STORE_NAME = 'file-sync';
const HANDLE_KEY = 'file';
/** The folder the file is in, when the user picked it; renaming needs it. */
const FOLDER_KEY = 'folder';
const LOCK_NAME = 'chrome-commander-file-sync';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.addEventListener('upgradeneeded', () => {
      request.result.createObjectStore(STORE_NAME);
    });
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('IndexedDB did not open'));
    });
  });
}

async function inStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase();

  try {
    return await new Promise((resolve, reject) => {
      const request = run(
        db.transaction(STORE_NAME, mode).objectStore(STORE_NAME),
      );

      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('IndexedDB request failed'));
      });
    });
  } finally {
    db.close();
  }
}

export async function loadHandle(): Promise<FileSystemFileHandle | null> {
  const stored: unknown = await inStore('readonly', (store) =>
    store.get(HANDLE_KEY),
  );

  return stored instanceof FileSystemFileHandle ? stored : null;
}

export async function saveHandle(handle: FileSystemFileHandle): Promise<void> {
  await inStore('readwrite', (store) => store.put(handle, HANDLE_KEY));
}

export async function clearHandle(): Promise<void> {
  await inStore('readwrite', (store) => store.delete(HANDLE_KEY));
  await clearFolder();
}

export async function loadFolder(): Promise<FileSystemDirectoryHandle | null> {
  const stored: unknown = await inStore('readonly', (store) =>
    store.get(FOLDER_KEY),
  );

  return stored instanceof FileSystemDirectoryHandle ? stored : null;
}

export async function saveFolder(
  folder: FileSystemDirectoryHandle,
): Promise<void> {
  await inStore('readwrite', (store) => store.put(folder, FOLDER_KEY));
}

export async function clearFolder(): Promise<void> {
  await inStore('readwrite', (store) => store.delete(FOLDER_KEY));
}

export function fileFromHandle(handle: FileSystemFileHandle): SyncFile {
  return {
    get name() {
      return handle.name;
    },
    permission: () => handle.queryPermission({ mode: 'readwrite' }),
    allowWrite: async () =>
      (await handle.requestPermission({ mode: 'readwrite' })) === 'granted',
    read: async () => (await handle.getFile()).text(),
    write: async (text) => {
      // Chrome writes to a swap file and moves it into place on close, so a
      // reader never sees half a file.
      const writable = await handle.createWritable();

      await writable.write(text);
      await writable.close();
    },
    rename: async (name) => {
      await handle.move(name);
      // The stored copy still names the old path.
      await saveHandle(handle);
    },
    remove: () => handle.remove(),
  };
}

/** The file-sync dependencies of a page or the service worker in Chrome. */
export function chromeFileSyncDeps(store: KeyValueStore): FileSyncDeps {
  return {
    store,
    openFile: async () => {
      const handle = await loadHandle();

      return handle ? fileFromHandle(handle) : null;
    },
    forgetFile: clearHandle,
    now: () => Date.now(),
    withLock: (task) => navigator.locks.request(LOCK_NAME, task),
  };
}

const SCRIPTS_KEY = 'scripts-folder';

export async function loadScriptsFolder(): Promise<FileSystemDirectoryHandle | null> {
  const stored: unknown = await inStore('readonly', (store) =>
    store.get(SCRIPTS_KEY),
  );

  return stored instanceof FileSystemDirectoryHandle ? stored : null;
}

export async function saveScriptsFolder(
  folder: FileSystemDirectoryHandle | null,
): Promise<void> {
  if (folder) {
    await inStore('readwrite', (store) => store.put(folder, SCRIPTS_KEY));
  } else {
    await inStore('readwrite', (store) => store.delete(SCRIPTS_KEY));
  }
}
