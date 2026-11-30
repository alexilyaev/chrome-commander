import { object, optional, safeParse, string } from 'valibot';

const BUILT_MANIFEST_SCHEMA = object({
  version: string(),
  version_name: optional(string()),
});

export interface ReloadDependencies {
  /** The manifest Chrome loaded, from `chrome.runtime.getManifest()`. */
  loaded: { version: string; version_name?: string | undefined };
  /** The manifest file as it is now; for an unpacked extension, `dist/`. */
  readBuilt: () => Promise<unknown>;
  reload: () => void;
}

/**
 * Reloads the extension when `dist/` holds a newer build than the one Chrome
 * loaded, which only happens to an unpacked extension after a rebuild. Without
 * it the service worker and content script keep running the old build.
 * Resolves to whether it reloaded.
 */
export async function reloadIfRebuilt({
  loaded,
  readBuilt,
  reload,
}: ReloadDependencies): Promise<boolean> {
  const built = safeParse(BUILT_MANIFEST_SCHEMA, await readBuilt());

  if (
    !built.success ||
    (built.output.version_name ?? built.output.version) ===
      (loaded.version_name ?? loaded.version)
  ) {
    return false;
  }

  reload();

  return true;
}
