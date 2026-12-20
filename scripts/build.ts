#!/usr/bin/env bun
/**
 * Transpile the TypeScript sources to JavaScript and assemble the unpacked
 * extension in `dist/`.
 *
 *   bun scripts/build.ts               one build, readable output + sourcemaps
 *   bun scripts/build.ts --watch       rebuild whenever `src/` or `public/` changes
 *   bun scripts/build.ts --production  minified, no sourcemaps (used by `package`)
 */

import { watch } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { looseObject, parse, string } from 'valibot';

export const ROOT = join(import.meta.dir, '..');
export const DIST = join(ROOT, 'dist');

const SRC = join(ROOT, 'src');
const PUBLIC = join(ROOT, 'public');
const WATCH_DEBOUNCE_MS = 100;

const PACKAGE_JSON_SCHEMA = looseObject({
  version: string(),
  description: string(),
});

/** Pages and the service worker load as ES modules. */
const MODULE_ENTRYPOINTS = [
  'background/service-worker.ts',
  'ui/options/options.ts',
  'ui/options/script-highlight-worker.ts',
  'ui/popup/popup.ts',
];
/** Chrome runs content scripts as classic scripts, so this one is an IIFE. */
const CLASSIC_ENTRYPOINTS = ['content/content-script.ts'];
/** Copied as they are, to the root of `dist/`. */
const STATIC_FILES = [
  'ui/ui.css',
  'ui/options/options.html',
  'ui/options/options.css',
  'ui/popup/popup.html',
  'ui/popup/popup.css',
];

export interface BuildOptions {
  production: boolean;
}

export async function readPackageJson(): Promise<{
  version: string;
  description: string;
}> {
  const raw: unknown = await Bun.file(join(ROOT, 'package.json')).json();

  return parse(PACKAGE_JSON_SCHEMA, raw);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function bundle(
  entrypoints: string[],
  format: 'esm' | 'iife',
  options: BuildOptions,
): Promise<void> {
  await Bun.build({
    entrypoints: entrypoints.map((entry) => join(SRC, entry)),
    outdir: DIST,
    naming: '[name].[ext]',
    target: 'browser',
    format,
    minify: options.production,
    sourcemap: options.production ? 'none' : 'linked',
  });
}

/** Local build time, e.g. `2026-11-29 20:16:05`. */
function buildStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * `package.json` owns the version and description, so they are never stated
 * twice. Chrome's `version` takes only numbers, so each build's time goes in
 * `version_name`, which is what chrome://extensions and the options page show.
 */
async function writeManifest(): Promise<void> {
  const manifest: unknown = await Bun.file(join(SRC, 'manifest.json')).json();
  const { version, description } = await readPackageJson();

  if (!isRecord(manifest)) {
    throw new Error('src/manifest.json must contain a JSON object');
  }

  await Bun.write(
    join(DIST, 'manifest.json'),
    `${JSON.stringify(
      {
        ...manifest,
        version,
        version_name: `${version} (${buildStamp(new Date())})`,
        description,
      },
      null,
      2,
    )}\n`,
  );
}

async function copyStatic(): Promise<void> {
  await cp(PUBLIC, DIST, { recursive: true });

  await Promise.all(
    STATIC_FILES.map((file) => {
      const name = file.slice(file.lastIndexOf('/') + 1);

      return Bun.write(join(DIST, name), Bun.file(join(SRC, file)));
    }),
  );
}

export async function build(options: BuildOptions): Promise<void> {
  await mkdir(DIST, { recursive: true });
  await Promise.all([
    bundle(MODULE_ENTRYPOINTS, 'esm', options),
    bundle(CLASSIC_ENTRYPOINTS, 'iife', options),
    copyStatic(),
    writeManifest(),
  ]);
}

async function buildAndReport(options: BuildOptions): Promise<boolean> {
  const startedAt = performance.now();

  try {
    await build(options);
  } catch (error) {
    console.error(error);

    return false;
  }

  const elapsed = Math.round(performance.now() - startedAt);

  process.stdout.write(`Built dist/ in ${elapsed} ms\n`);

  return true;
}

function watchAndRebuild(options: BuildOptions): void {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const rebuild = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void buildAndReport(options);
    }, WATCH_DEBOUNCE_MS);
  };

  for (const directory of [SRC, PUBLIC]) {
    watch(directory, { recursive: true }, rebuild);
  }

  process.stdout.write('Watching src/ and public/ for changes\n');
}

if (import.meta.main) {
  const options: BuildOptions = {
    production: process.argv.includes('--production'),
  };

  await rm(DIST, { recursive: true, force: true });

  const succeeded = await buildAndReport(options);

  if (process.argv.includes('--watch')) {
    watchAndRebuild(options);
  } else if (!succeeded) {
    process.exit(1);
  }
}
