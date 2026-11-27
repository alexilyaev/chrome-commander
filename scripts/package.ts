#!/usr/bin/env bun
/**
 * Build the extension for production and zip `dist/` into
 * `release/chrome-commander-<version>.zip`.
 */

import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { build, DIST, readPackageJson, ROOT } from './build';

const RELEASE = join(ROOT, 'release');

const { version } = await readPackageJson();
const archive = join(RELEASE, `chrome-commander-${version}.zip`);

await rm(DIST, { recursive: true, force: true });
await build({ production: true });
await rm(RELEASE, { recursive: true, force: true });
await mkdir(RELEASE, { recursive: true });

const zip = Bun.spawn(['zip', '-qr', archive, '.'], {
  cwd: DIST,
  stdout: 'inherit',
  stderr: 'inherit',
});
const exitCode = await zip.exited;

if (exitCode !== 0) {
  console.error(`zip exited with code ${exitCode}`);
  process.exit(exitCode);
}

process.stdout.write(`Packaged ${archive}\n`);
