#!/usr/bin/env bun
/**
 * Draw the extension icon — a `>_` prompt on a rounded indigo tile — and write
 * it as PNG at every size the manifest lists. Run after changing the design:
 *
 *   bun scripts/generate-icons.ts
 *
 * The shapes are signed distance fields sampled several times per pixel, so
 * the same description stays crisp from 16 to 128 pixels.
 */

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const OUT_DIR = join(import.meta.dir, '..', 'public', 'icons');
const SIZES = [16, 32, 48, 128];
/** Samples per pixel along each axis. */
const SUPERSAMPLING = 4;

type Rgb = readonly [number, number, number];

const TILE_TOP: Rgb = [99, 102, 241];
const TILE_BOTTOM: Rgb = [67, 56, 202];
const GLYPH: Rgb = [255, 255, 255];

/** All geometry is in a unit square: (0, 0) top-left, (1, 1) bottom-right. */
const TILE_RADIUS = 0.22;
const STROKE = 0.055;
const CHEVRON: readonly [number, number][] = [
  [0.27, 0.3],
  [0.49, 0.5],
  [0.27, 0.7],
];
const UNDERSCORE: readonly [number, number][] = [
  [0.55, 0.7],
  [0.75, 0.7],
];

function tileDistance(x: number, y: number): number {
  const dx = Math.abs(x - 0.5) - (0.5 - TILE_RADIUS);
  const dy = Math.abs(y - 0.5) - (0.5 - TILE_RADIUS);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));

  return outside + Math.min(Math.max(dx, dy), 0) - TILE_RADIUS;
}

function segmentDistance(
  x: number,
  y: number,
  [ax, ay]: readonly [number, number],
  [bx, by]: readonly [number, number],
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const along = ((x - ax) * abx + (y - ay) * aby) / (abx * abx + aby * aby);
  const clamped = Math.min(Math.max(along, 0), 1);

  return Math.hypot(x - (ax + abx * clamped), y - (ay + aby * clamped));
}

function polylineDistance(
  x: number,
  y: number,
  points: readonly [number, number][],
): number {
  let nearest = Number.POSITIVE_INFINITY;

  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];

    if (from && to) {
      nearest = Math.min(nearest, segmentDistance(x, y, from, to));
    }
  }

  return nearest;
}

/** Colour and opacity of one sample point. */
function sample(x: number, y: number): readonly [Rgb, number] {
  if (tileDistance(x, y) > 0) {
    return [TILE_TOP, 0];
  }

  const onGlyph =
    Math.min(
      polylineDistance(x, y, CHEVRON),
      polylineDistance(x, y, UNDERSCORE),
    ) <= STROKE;

  if (onGlyph) {
    return [GLYPH, 1];
  }

  const mix = (top: number, bottom: number): number => top + (bottom - top) * y;

  return [
    [
      mix(TILE_TOP[0], TILE_BOTTOM[0]),
      mix(TILE_TOP[1], TILE_BOTTOM[1]),
      mix(TILE_TOP[2], TILE_BOTTOM[2]),
    ],
    1,
  ];
}

/** RGBA pixels, row by row. */
function render(size: number): Uint8Array {
  const pixels = new Uint8Array(size * size * 4);
  const samples = SUPERSAMPLING * SUPERSAMPLING;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const sum = [0, 0, 0, 0];

      for (let sy = 0; sy < SUPERSAMPLING; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLING; sx += 1) {
          const x = (px + (sx + 0.5) / SUPERSAMPLING) / size;
          const y = (py + (sy + 0.5) / SUPERSAMPLING) / size;
          const [[red, green, blue], alpha] = sample(x, y);

          sum[0] = (sum[0] ?? 0) + red * alpha;
          sum[1] = (sum[1] ?? 0) + green * alpha;
          sum[2] = (sum[2] ?? 0) + blue * alpha;
          sum[3] = (sum[3] ?? 0) + alpha;
        }
      }

      const coverage = sum[3] ?? 0;
      const offset = (py * size + px) * 4;

      // PNG stores straight alpha: colour is averaged over covered samples.
      pixels[offset] = coverage > 0 ? Math.round((sum[0] ?? 0) / coverage) : 0;
      pixels[offset + 1] =
        coverage > 0 ? Math.round((sum[1] ?? 0) / coverage) : 0;
      pixels[offset + 2] =
        coverage > 0 ? Math.round((sum[2] ?? 0) / coverage) : 0;
      pixels[offset + 3] = Math.round((coverage / samples) * 255);
    }
  }

  return pixels;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);

  view.setUint32(0, data.length);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(
    8 + data.length,
    Bun.hash.crc32(out.subarray(4, 8 + data.length)),
  );

  return out;
}

function encodePng(size: number, pixels: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  const rowLength = size * 4 + 1;
  const scanlines = new Uint8Array(size * rowLength);

  headerView.setUint32(0, size);
  headerView.setUint32(4, size);
  // Bit depth 8, colour type 6 (RGBA); compression, filter, interlace all 0.
  header.set([8, 6, 0, 0, 0], 8);

  for (let row = 0; row < size; row += 1) {
    // Each scanline starts with its filter type; 0 means unfiltered.
    scanlines.set(
      pixels.subarray(row * size * 4, (row + 1) * size * 4),
      row * rowLength + 1,
    );
  }

  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;

  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }

  return png;
}

await mkdir(OUT_DIR, { recursive: true });

for (const size of SIZES) {
  await Bun.write(join(OUT_DIR, `${size}.png`), encodePng(size, render(size)));
}

process.stdout.write(`Wrote ${SIZES.length} icons to ${OUT_DIR}\n`);
