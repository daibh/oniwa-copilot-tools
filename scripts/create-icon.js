#!/usr/bin/env node
// Generates resources/icons/extension-icon.png (128×128) using only Node.js built-ins.
'use strict';

const zlib = require('zlib');
const fs   = require('fs');
const path = require('path');

const W = 128, H = 128;

// ── CRC32 ────────────────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf  = Buffer.allocUnsafe(4); lenBuf.writeUInt32BE(data.length);
  const crcBuf  = Buffer.allocUnsafe(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

// ── RGBA float pixel buffer ───────────────────────────────────────────────────
const buf = new Float32Array(W * H * 4).fill(0);

function blend(x, y, r, g, b, a) {
  if (x < 0 || x >= W || y < 0 || y >= H) return;
  const i = ((y | 0) * W + (x | 0)) * 4;
  const sa = a, da = buf[i + 3];
  const oa = sa + da * (1 - sa);
  if (oa < 1e-4) return;
  buf[i]     = (r * sa + buf[i]     * da * (1 - sa)) / oa;
  buf[i + 1] = (g * sa + buf[i + 1] * da * (1 - sa)) / oa;
  buf[i + 2] = (b * sa + buf[i + 2] * da * (1 - sa)) / oa;
  buf[i + 3] = oa;
}

// ── Drawing primitives ────────────────────────────────────────────────────────
function fillBG() {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = y / H;
      blend(x, y, 26 + t * 6, 22 + t * 6, 46 + t * 16, 1);
    }
  }
}

function diskGrad(cx, cy, rad) {
  const x0 = Math.floor(cx - rad - 1), x1 = Math.ceil(cx + rad + 1);
  const y0 = Math.floor(cy - rad - 1), y1 = Math.ceil(cy + rad + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy);
      const cov = Math.max(0, Math.min(1, rad + 0.6 - d));
      if (cov <= 0) continue;
      const t = d / rad;
      // Violet (#7c3aed) → Indigo (#4f46e5)
      blend(x, y, 124 - t * 45, 58 + t * 12, 237 - t * 8, cov);
    }
  }
}

function disk(cx, cy, rad, r, g, b) {
  const x0 = Math.floor(cx - rad - 1), x1 = Math.ceil(cx + rad + 1);
  const y0 = Math.floor(cy - rad - 1), y1 = Math.ceil(cy + rad + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const cov = Math.max(0, Math.min(1, rad + 0.6 - Math.hypot(x - cx, y - cy)));
      if (cov > 0) blend(x, y, r, g, b, cov);
    }
  }
}

function rect(x1, y1, x2, y2, r, g, b) {
  for (let y = y1; y <= y2; y++)
    for (let x = x1; x <= x2; x++)
      blend(x, y, r, g, b, 1);
}

// Arrow: vertical shaft + arrowhead, direction = 1 (down) | -1 (up)
function arrow(cx, baseY, dir, shaftLen, arrowHalf, arrowH, thick, r, g, b) {
  // Shaft
  const sy = dir === 1 ? baseY - shaftLen - arrowH : baseY + arrowH;
  const ey = dir === 1 ? baseY - arrowH            : baseY + shaftLen + arrowH;
  for (let y = Math.min(sy, ey); y <= Math.max(sy, ey); y++)
    disk(cx, y, thick, r, g, b);
  // Head
  for (let row = 0; row < arrowH; row++) {
    const hw = Math.round(arrowHalf * (dir === 1 ? row / arrowH : (arrowH - row) / arrowH));
    const ay = dir === 1 ? baseY - arrowH + row : baseY + row;
    for (let x = cx - hw; x <= cx + hw; x++)
      blend(x, ay, r, g, b, 1);
  }
}

// ── Compose ───────────────────────────────────────────────────────────────────
fillBG();
diskGrad(64, 64, 56);  // main circle

// Cloud silhouette (white)
const W3 = 252, W2 = 252, W1 = 252;
disk(46, 64, 12, W3, W2, W1);       // left bump
disk(64, 56, 14, W3, W2, W1);       // centre top bump
disk(82, 64, 12, W3, W2, W1);       // right bump
rect(34, 64, 94, 77, W3, W2, W1);   // body fill
// Erase bottom corners of cloud body to keep it clean -- overwrite with circle colour
for (let ry = 72; ry <= 77; ry++) {
  for (let rx = 34; rx <= 45; rx++) {
    const t = ry / H;
    blend(rx, ry, 100 - t * 15, 65 + t * 10, 220 - t * 10, 1);
  }
  for (let rx = 83; rx <= 94; rx++) {
    const t = ry / H;
    blend(rx, ry, 100 - t * 15, 65 + t * 10, 220 - t * 10, 1);
  }
}

// Bidirectional sync arrows (light-blue-white)
const AR = 210, AG = 225, AB = 255;
arrow(50, 101, 1,  14, 7, 7, 1.8, AR, AG, AB);  // ↓ download (left)
arrow(78,  79, -1, 14, 7, 7, 1.8, AR, AG, AB);  // ↑ upload   (right)

// ── Encode PNG ───────────────────────────────────────────────────────────────
const rows = [];
for (let y = 0; y < H; y++) {
  rows.push(0); // filter: None
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    rows.push(
      Math.max(0, Math.min(255, Math.round(buf[i]))),
      Math.max(0, Math.min(255, Math.round(buf[i + 1]))),
      Math.max(0, Math.min(255, Math.round(buf[i + 2])))
    );
  }
}

const ihdrData = Buffer.allocUnsafe(13);
ihdrData.writeUInt32BE(W, 0);
ihdrData.writeUInt32BE(H, 4);
ihdrData[8] = 8; ihdrData[9] = 2; ihdrData[10] = 0; ihdrData[11] = 0; ihdrData[12] = 0;

const sig  = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ihdr = pngChunk('IHDR', ihdrData);
const idat = pngChunk('IDAT', zlib.deflateSync(Buffer.from(rows), { level: 9 }));
const iend = pngChunk('IEND', Buffer.alloc(0));
const png  = Buffer.concat([sig, ihdr, idat, iend]);

const outPath = path.resolve(__dirname, '..', 'resources', 'icons', 'extension-icon.png');
fs.writeFileSync(outPath, png);
console.log(`Icon written → ${outPath}  (${png.length} bytes)`);
