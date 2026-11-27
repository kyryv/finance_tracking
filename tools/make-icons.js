// Renders the app icon (a three-segment ring on a dark tile) to PNG/ICO files.
// Usage: node tools/make-icons.js            (writes into icons/ and app.ico)
// No packages needed: draws with 4x4 supersampling and writes PNG with zlib.
'use strict';
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const BG = [0x16, 0x16, 0x1a];
// [start°, end°, colour] clockwise from 12 o'clock, 64-unit canvas
const ARCS = [[6, 204, [0x3b, 0x8b, 0xf0]], [216, 290, [0xf0, 0x74, 0x3e]], [302, 354, [0x22, 0xc0, 0x88]]];

function draw(N, { rounded, scale }) {
  const ss = 4, buf = Buffer.alloc(N * N * 4);
  const R1 = 21 * scale, R0 = 13 * scale, cx = 32, cy = 32, rr = 14;
  const sample = (x, y) => {
    if (rounded) { // rounded tile
      const qx = Math.max(rr - x, x - (64 - rr), 0), qy = Math.max(rr - y, y - (64 - rr), 0);
      if (qx * qx + qy * qy > rr * rr) return null;
    }
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
    if (d >= R0 && d <= R1) {
      const a = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
      for (const [a0, a1, c] of ARCS) if (a >= a0 && a <= a1) return c;
    }
    return BG;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const c = sample((x + (sx + 0.5) / ss) * 64 / N, (y + (sy + 0.5) / ss) * 64 / N);
      if (c) { r += c[0]; g += c[1]; b += c[2]; n++; }
    }
    const i = (y * N + x) * 4;
    if (n) { buf[i] = r / n; buf[i + 1] = g / n; buf[i + 2] = b / n; }
    buf[i + 3] = Math.round(n / (ss * ss) * 255);
  }
  return buf;
}

const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = b => { let c = -1; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(N, opts) {
  const px = draw(N, opts), raw = Buffer.alloc(N * (N * 4 + 1));
  for (let y = 0; y < N; y++) px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4);
  const ih = Buffer.alloc(13); ih.writeUInt32BE(N, 0); ih.writeUInt32BE(N, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function ico(sizes) {
  const imgs = sizes.map(s => png(s, { rounded: true, scale: 1 }));
  const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let off = 6 + 16 * sizes.length;
  const dir = sizes.map((s, i) => {
    const e = Buffer.alloc(16); e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s;
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(imgs[i].length, 8); e.writeUInt32LE(off, 12);
    off += imgs[i].length; return e;
  });
  return Buffer.concat([head, ...dir, ...imgs]);
}

const root = path.join(__dirname, '..');
const out = path.join(root, 'icons');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'icon-192.png'), png(192, { rounded: true, scale: 1 }));
fs.writeFileSync(path.join(out, 'icon-512.png'), png(512, { rounded: true, scale: 1 }));
fs.writeFileSync(path.join(out, 'maskable-512.png'), png(512, { rounded: false, scale: 0.92 }));
fs.writeFileSync(path.join(out, 'apple-touch-icon.png'), png(180, { rounded: false, scale: 1 }));
fs.writeFileSync(path.join(root, 'app.ico'), ico([16, 24, 32, 48, 64, 128, 256]));
console.log('icons written');
