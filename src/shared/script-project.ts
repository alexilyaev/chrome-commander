export const SCRIPT_PROJECT_FILES = {
  'tsconfig.json': `${JSON.stringify(
    {
      compilerOptions: {
        target: 'ES2022',
        lib: ['ES2023', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        types: [],
        strict: true,
        isolatedModules: true,
        useDefineForClassFields: true,
        noEmit: true,
      },
      include: ['*.ts'],
    },
    null,
    2,
  )}\n`,
  'chrome-commander.d.ts': `// Provided by Chrome Commander in each user script.
declare const cc: {
  addStyle(css: string): HTMLStyleElement;
  waitForElement(selector: string, timeoutMs?: number): Promise<Element>;
};
`,
};

export async function ensureScriptProject(
  folder: FileSystemDirectoryHandle,
): Promise<void> {
  for (const [name, contents] of Object.entries(SCRIPT_PROJECT_FILES)) {
    try {
      await folder.getFileHandle(name);
      continue;
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
        throw error;
      }
    }

    if ((await folder.queryPermission({ mode: 'readwrite' })) !== 'granted') {
      throw new Error('Allow write access to set up TypeScript.');
    }

    const handle = await folder.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();

    try {
      await writer.write(contents);

      // Another editor or sync provider may have created the file meanwhile.
      if ((await handle.getFile()).size) {
        await writer.abort();
      } else {
        await writer.close();
      }
    } catch (error) {
      await writer.abort().catch(() => undefined);
      throw error;
    }
  }
}
