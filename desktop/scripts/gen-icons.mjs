#!/usr/bin/env node
/**
 * Generate the LOOM desktop icon set (pure Node, no image dependencies).
 *
 * Motif: LOOM brand mark from the web UI — amber rounded tile with two white
 * warp threads (no BATON lettering). Outputs:
 *   src-tauri/icons/32x32.png
 *   src-tauri/icons/128x128.png
 *   src-tauri/icons/128x128@2x.png
 *   src-tauri/icons/icon.png        (512x512 source)
 *   src-tauri/icons/icon.ico        (16/24/32/48/64/128/256, 32-bit DIB entries)
 *
 * Run: node desktop/scripts/gen-icons.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(HERE, '..', 'src-tauri', 'icons');

const ACCENT_TOP = [224, 154, 90]; // #E09A5A (accent-hover)
const ACCENT_BOTTOM = [196, 124, 62]; // slightly deeper amber
const BAR = [255, 255, 255];
const BG_APP = [11, 12, 14];

// --- tiny PNG encoder -------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- SDF drawing (supersampled) --------------------------------------------
function sdRoundRect(px, py, cx, cy, hx, hy, r) {
  const qx = Math.abs(px - cx) - (hx - r);
  const qy = Math.abs(py - cy) - (hy - r);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
}

function over(dst, src, alpha) {
  const a = alpha;
  const outA = a + dst[3] * (1 - a);
  if (outA <= 0) return [0, 0, 0, 0];
  return [
    (src[0] * a + dst[0] * dst[3] * (1 - a)) / outA,
    (src[1] * a + dst[1] * dst[3] * (1 - a)) / outA,
    (src[2] * a + dst[2] * dst[3] * (1 - a)) / outA,
    outA,
  ];
}

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const SS = 4;
  const inv = 1 / size;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let alphaSum = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const u = (x + (sx + 0.5) / SS) * inv;
          const v = (y + (sy + 0.5) / SS) * inv;
          let col = [0, 0, 0, 0];
          // outer tile: 6% margin, 22% corner radius
          const dTile = sdRoundRect(u, v, 0.5, 0.5, 0.44, 0.44, 0.2);
          if (dTile <= 0) {
            const grad = mix(ACCENT_TOP, ACCENT_BOTTOM, Math.min(1, Math.max(0, (v - 0.06) / 0.88)));
            col = [grad[0], grad[1], grad[2], 1];
            // subtle inner darkening at the very edge (reads on light taskbars)
            const edge = Math.min(1, Math.max(0, -dTile / 0.02));
            const border = mix(BG_APP, grad, 0.55 + 0.45 * edge);
            if (dTile > -0.012) col = [border[0], border[1], border[2], 1];
            // two warp threads (brand mark proportions 6/20, 12/20, w 2/20, y 5/20..15/20)
            const dBarA = sdRoundRect(u, v, 0.35, 0.5, 0.05, 0.25, 0.025);
            const dBarB = sdRoundRect(u, v, 0.65, 0.5, 0.05, 0.25, 0.025);
            if (dBarA <= 0 || dBarB <= 0) {
              col = [BAR[0], BAR[1], BAR[2], 1];
            }
          }
          if (col[3] > 0) {
            r += col[0] * col[3];
            g += col[1] * col[3];
            b += col[2] * col[3];
            alphaSum += col[3];
          }
        }
      }
      const samples = SS * SS;
      const a = alphaSum / samples;
      const idx = (y * size + x) * 4;
      if (a > 0) {
        rgba[idx] = Math.round(r / alphaSum);
        rgba[idx + 1] = Math.round(g / alphaSum);
        rgba[idx + 2] = Math.round(b / alphaSum);
        rgba[idx + 3] = Math.round(a * 255);
      }
    }
  }
  return rgba;
}

// --- ICO encoder (32-bit DIB entries; widest compatibility) ----------------
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  const blobs = [];
  let offset = 6 + 16 * entries.length;
  entries.forEach((entry, i) => {
    const { size, rgba } = entry;
    const maskRow = Math.ceil(size / 32) * 4;
    const maskSize = maskRow * size;
    const dib = Buffer.alloc(40 + size * size * 4 + maskSize);
    dib.writeUInt32LE(40, 0);
    dib.writeInt32LE(size, 4);
    dib.writeInt32LE(size * 2, 8); // XOR + AND
    dib.writeUInt16LE(1, 12);
    dib.writeUInt16LE(32, 14);
    dib.writeUInt32LE(0, 16); // BI_RGB
    dib.writeUInt32LE(size * size * 4 + maskSize, 20);
    let p = 40;
    for (let y = size - 1; y >= 0; y -= 1) {
      for (let x = 0; x < size; x += 1) {
        const idx = (y * size + x) * 4;
        dib[p] = rgba[idx + 2];
        dib[p + 1] = rgba[idx + 1];
        dib[p + 2] = rgba[idx];
        dib[p + 3] = rgba[idx + 3];
        p += 4;
      }
    }
    // AND mask: 1 where transparent
    for (let y = size - 1; y >= 0; y -= 1) {
      const rowStart = p;
      for (let x = 0; x < size; x += 1) {
        const alpha = rgba[(y * size + x) * 4 + 3];
        if (alpha === 0) dib[rowStart + (x >> 3)] |= 1 << (7 - (x & 7));
      }
      p += maskRow;
    }
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(dib.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += dib.length;
    blobs.push(dib);
  });
  return Buffer.concat([header, dir, ...blobs]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const pngTargets = [
  ['32x32.png', 32],
  ['128x128.png', 128],
  ['128x128@2x.png', 256],
  ['icon.png', 512],
];
for (const [name, size] of pngTargets) {
  const rgba = renderIcon(size);
  fs.writeFileSync(path.join(OUT_DIR, name), encodePng(size, size, rgba));
}
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const icoEntries = icoSizes.map((size) => ({ size, rgba: renderIcon(size) }));
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), encodeIco(icoEntries));
console.log(
  `Generated icons in ${OUT_DIR}: ${pngTargets.map(([n]) => n).join(', ')}, icon.ico (${icoSizes.join('/')})`,
);
