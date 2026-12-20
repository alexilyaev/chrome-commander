import {
  array,
  boolean,
  type InferOutput,
  nullable,
  object,
  optional,
  safeParse,
  string,
} from 'valibot';
import { sameValue } from './same-value';
import { fileNameKey, isScriptName, normalizeScriptName } from './file-name';
import { ensureScriptProject } from './script-project';
import { compileScript, METADATA_SCHEMA } from './script-source';
import { type KeyValueStore, loadSettings } from './storage';
import { loadScriptsFolder, saveScriptsFolder } from './sync-handle';

export const SCRIPTS_KEY = 'scripts';
// Leave space in storage.local for rules, their merge base and Activity.
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const SCRIPT_SCHEMA = object({
  id: string(),
  fileName: string(),
  source: string(),
  metadata: nullable(METADATA_SCHEMA),
  enabled: boolean(),
  error: string(),
});
const LIBRARY_SCHEMA = object({
  folder: string(),
  scripts: array(SCRIPT_SCHEMA),
  needsAccess: boolean(),
  projectWarning: optional(string()),
  error: string(),
});

export type Script = InferOutput<typeof SCRIPT_SCHEMA>;
export type Library = InferOutput<typeof LIBRARY_SCHEMA>;
export const EMPTY_LIBRARY: Library = {
  folder: '',
  scripts: [],
  needsAccess: false,
  error: '',
};
export const ALLOW_SCRIPTS =
  'In chrome://extensions, open Chrome Commander → Details, turn on Allow User Scripts and refresh this page.';

export async function loadLibrary(store: KeyValueStore): Promise<Library> {
  const stored = await store.get([SCRIPTS_KEY]);
  const parsed = safeParse(LIBRARY_SCHEMA, stored[SCRIPTS_KEY]);

  return parsed.success ? parsed.output : EMPTY_LIBRARY;
}

export function readScript(
  fileName: string,
  source: string,
  previous?: Script,
): Script {
  if (previous?.fileName === fileName && previous.source === source) {
    return previous;
  }

  // Approval belongs to this exact revision. An old options tab cannot
  // accidentally approve a replacement under the same name.
  const id = crypto.randomUUID();
  const script = { id, fileName, source, enabled: false };

  try {
    const { metadata, unchanged } = compileScript(fileName, source, id);

    // Carry an approval through the .js → .ts migration only when the
    // previously approved JavaScript is also exactly what Sucrase emits.
    if (
      unchanged &&
      previous?.metadata &&
      previous.source === source &&
      previous.fileName === fileName.replace(/\.ts$/, '.js')
    ) {
      return { ...previous, fileName, metadata };
    }

    return { ...script, metadata, error: '' };
  } catch (error) {
    return { ...script, metadata: null, error: String(error) };
  }
}

async function scan(
  folder: FileSystemDirectoryHandle,
  previous: Script[],
  names?: Set<string>,
): Promise<Script[]> {
  const scripts: Script[] = [];
  const byName = new Map(previous.map((script) => [script.fileName, script]));
  let bytes = 0;

  for await (const handle of folder.values()) {
    names?.add(fileNameKey(handle.name));

    if (
      !(handle instanceof FileSystemFileHandle) ||
      !isScriptName(handle.name)
    ) {
      continue;
    }

    const file = await handle.getFile();

    bytes += file.size;

    if (bytes > MAX_SOURCE_BYTES) {
      throw new Error('Choose a dedicated folder with up to 2 MiB of scripts.');
    }

    const source = await file.text();

    scripts.push(
      readScript(
        handle.name,
        source,
        byName.get(handle.name) ??
          byName.get(handle.name.replace(/\.ts$/, '.js')),
      ),
    );
  }

  return scripts.sort((a, b) => a.fileName.localeCompare(b.fileName));
}

interface RegistrationApi {
  getScripts: () => Promise<{ id: string }[]>;
  unregister: (filter: { ids: string[] }) => Promise<void>;
  register: (
    scripts: chrome.userScripts.RegisteredUserScript[],
  ) => Promise<void>;
  configureWorld: (properties: { messaging: boolean }) => Promise<void>;
}

export async function reconcile(
  api: RegistrationApi,
  scripts: Script[],
  active: boolean,
): Promise<void> {
  const registered = new Set((await api.getScripts()).map(({ id }) => id));
  const desired = scripts.filter(
    (script) =>
      active &&
      script.enabled &&
      script.metadata &&
      isScriptName(script.fileName),
  );
  const stale = [...registered].filter(
    (id) => !desired.some((script) => script.id === id),
  );

  if (stale.length) {
    await api.unregister({ ids: stale });
  }

  const missing = desired.filter((script) => !registered.has(script.id));

  if (missing.length) {
    await api.configureWorld({ messaging: true });
  }

  for (const script of missing) {
    try {
      const { registration } = compileScript(
        script.fileName,
        script.source,
        script.id,
      );

      await api.register([registration]);
    } catch (error) {
      script.error = String(error);
      script.enabled = false;
    }
  }
}

export const EXAMPLE_NAME = 'YouTube.ts';

export class ScriptNameTaken extends Error {
  constructor(
    fileName: string,
    readonly names: ReadonlySet<string>,
  ) {
    super(`${fileName} already exists. The existing file was left untouched.`);
  }
}

interface ScriptEdit {
  fileName: string;
  original: Script | null;
  source: string;
}

type Change =
  | { setup: true }
  | { folder: FileSystemDirectoryHandle | null; starter?: string }
  | { save: ScriptEdit; folder?: FileSystemDirectoryHandle }
  | { remove: string }
  | { ids: ReadonlySet<string>; enabled: true }
  | { ids: 'all'; enabled: false }
  | { id: string; enabled: boolean; reason?: string };

async function removeScript(
  folder: FileSystemDirectoryHandle,
  scripts: Script[],
  id: string,
): Promise<void> {
  const script = scripts.find((item) => item.id === id);
  const stale =
    'The script changed or was removed. Sync now and review the latest version.';

  if (!script) {
    throw new Error(stale);
  }

  if ((await folder.requestPermission({ mode: 'readwrite' })) !== 'granted') {
    throw new Error('Allow write access to delete scripts in this folder.');
  }

  // The Web Lock covers other extension pages, but not editors or iCloud.
  const handle = await folder.getFileHandle(script.fileName);
  const file = await handle.getFile();

  if (file.name !== script.fileName || (await file.text()) !== script.source) {
    throw new Error(stale);
  }

  await folder.removeEntry(script.fileName);
}

async function writeScript(
  folder: FileSystemDirectoryHandle,
  previous: Script[],
  { fileName, original, source }: ScriptEdit,
): Promise<Script> {
  if (!original) {
    const checked = normalizeScriptName(fileName);

    if (!checked.ok) {
      throw new Error(checked.error);
    }
    if (checked.name !== fileName) {
      throw new Error('Use a .ts file name.');
    }
  }
  const normalized = original?.source.includes('\r\n')
    ? source.replace(/\r?\n/g, '\r\n')
    : source;

  const saved = readScript(fileName, normalized);

  if (!saved.metadata) {
    throw new Error(saved.error);
  }

  if ((await folder.requestPermission({ mode: 'readwrite' })) !== 'granted') {
    throw new Error('Allow write access to save scripts in this folder.');
  }

  const names = original ? undefined : new Set<string>();
  const current = await scan(folder, previous, names);

  if (names?.has(fileNameKey(fileName))) {
    throw new ScriptNameTaken(fileName, names);
  }
  const existing = current.find((item) => item.fileName === fileName);

  if (original && existing?.id !== original.id) {
    throw new Error(
      `${fileName} changed or was removed. Copy your edits, then discard to load the latest version.`,
    );
  }

  const sources = current
    .filter((item) => item !== existing)
    .map((item) => item.source);

  if (new Blob([...sources, normalized]).size > MAX_SOURCE_BYTES) {
    throw new Error('The scripts folder would exceed 2 MiB.');
  }

  const handle = await folder.getFileHandle(fileName, { create: !original });
  const writer = await handle.createWritable();

  try {
    await writer.write(normalized);

    // Chrome stages the write until close. Check the on-disk file again
    // because the Web Lock cannot stop iCloud or another editor.
    if ((await (await handle.getFile()).text()) !== (original?.source ?? '')) {
      throw new Error(
        `${fileName} changed while saving. Your draft is still here.`,
      );
    }
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => undefined);
    throw error;
  }

  return saved;
}

async function refreshLibrary(
  previous: Library,
  change?: Change,
): Promise<Library> {
  const linking = change && 'folder' in change;
  const folder = linking ? change.folder : await loadScriptsFolder();
  let saved: Script | undefined;

  if (change && ('save' in change || 'remove' in change)) {
    if (!folder) {
      throw new Error('The scripts folder is no longer linked.');
    }
    if ('remove' in change) {
      await removeScript(folder, previous.scripts, change.remove);
      previous.scripts = previous.scripts.filter(
        (item) => item.id !== change.remove,
      );
    } else {
      saved = await writeScript(folder, previous.scripts, change.save);
    }
  } else if (folder && linking && change.starter !== undefined) {
    const first = await folder.values().next();

    if (first.done) {
      await writeScript(folder, [], {
        fileName: EXAMPLE_NAME,
        original: null,
        source: change.starter,
      });
    }
  }

  if (linking) {
    await saveScriptsFolder(folder ?? null);
  }

  if (!folder) {
    return structuredClone(EMPTY_LIBRARY);
  }

  const library = {
    ...previous,
    folder: folder.name,
    needsAccess: false,
    error: '',
  };

  if (linking) {
    library.scripts = [];
  }

  if (saved) {
    // Save approves exactly what was written. A racing external edit will
    // fail the source comparison in readScript and get a fresh, disabled id.
    saved.enabled = true;
    library.scripts = [
      saved,
      ...library.scripts.filter((script) => script.fileName !== saved.fileName),
    ];
  }

  try {
    if ((await folder.queryPermission()) !== 'granted') {
      library.needsAccess = true;
    } else {
      library.scripts = await scan(folder, library.scripts);

      if (change && (linking || 'save' in change || 'setup' in change)) {
        try {
          await ensureScriptProject(folder);
          delete library.projectWarning;
        } catch (error) {
          library.projectWarning = `Could not set up TypeScript. ${String(error)}`;
        }
      }
    }
  } catch (error) {
    library.error = `Could not read the scripts folder. ${String(error)}`;
  }

  if (
    change &&
    'enabled' in change &&
    (!change.enabled || (!library.error && !library.needsAccess))
  ) {
    for (const script of library.scripts) {
      if ('id' in change) {
        if (script.id === change.id && script.metadata) {
          script.enabled = change.enabled;
          script.error = change.reason ?? '';
        }
      } else if (!change.enabled) {
        script.enabled = false;
      } else if (
        change.ids.has(script.id) &&
        script.metadata &&
        !script.error
      ) {
        script.enabled = true;
      }
    }
  }

  return library;
}

export function syncScripts(
  store: KeyValueStore,
  change?: Change,
): Promise<void> {
  return navigator.locks.request('chrome-commander-scripts', async () => {
    const previous = await loadLibrary(store);

    if (!previous.folder && !previous.error && (!change || 'setup' in change)) {
      return;
    }

    const library = await refreshLibrary(structuredClone(previous), change);
    const { enabled } = await loadSettings(store);
    let saved = previous;

    // Persist approvals before Chrome can run the code, so even an immediate
    // navigation finds its script in the worker's log handler.
    if (
      change &&
      ('save' in change || ('enabled' in change && change.enabled))
    ) {
      await store.set({ [SCRIPTS_KEY]: library });
      saved = structuredClone(library);
    }

    try {
      await reconcile(
        chrome.userScripts,
        library.scripts,
        enabled && !library.needsAccess && !library.error,
      );
    } catch {
      library.error ||= ALLOW_SCRIPTS;
    }

    if (!sameValue(saved, library)) {
      await store.set({ [SCRIPTS_KEY]: library });
    }
  });
}
