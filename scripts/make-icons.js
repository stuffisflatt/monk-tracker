// Draws the app icon (a simple open circle, like an ensō) as PNG files. No extra tools needed.
// Run: node scripts/make-icons.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return (buf) => { let c = 0xffffffff; for (const b of buf) c = t[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
})();
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(CRC(td));
  return Buffer.concat([len, td, crc]);
}
function png(size) {
  const bg = [25, 25, 25], ink = [235, 235, 235];
  const rows = [];
  const c = size / 2, R = size * 0.30, w = size * 0.055;
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - c, dy = y + 0.5 - c;
      const d = Math.abs(Math.hypot(dx, dy) - R);
      const ang = Math.atan2(dy, dx); // leave a small gap at the top right, like a brush circle
      const gap = ang > -1.25 && ang < -0.75;
      let a = gap ? 0 : Math.max(0, Math.min(1, w / 2 - d + 0.5));
      for (let i = 0; i < 3; i++) row[1 + x * 3 + i] = Math.round(bg[i] * (1 - a) + ink[i] * a);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const out = path.join(__dirname, '..', 'public');
for (const s of [180, 512]) fs.writeFileSync(path.join(out, `icon-${s}.png`), png(s));
console.log('Icons written to public/');
