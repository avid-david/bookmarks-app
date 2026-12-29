// Draws the icon (a resistor with four bands) as SVG and PNG. Run: node dev/make-icons.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

const S = 64; // drawing units; everything important stays inside the middle 80% for round masks
const shapes = [
  [0, 0, S, S, 0, '#12252e'],
  [6, 30, 52, 4, 0, '#9fb4bd'],
  [12, 19, 40, 26, 8, '#cfe2e9'],
  [19, 19, 4, 26, 0, '#c8322b'], [27, 19, 4, 26, 0, '#e8b90c'], [35, 19, 4, 26, 0, '#2166b0'], [43, 19, 4, 26, 0, '#b08a2e'],
];
const inside = ([x, y, w, h, r], px, py) => {
  if (px < x || py < y || px >= x + w || py >= y + h) return false;
  const dx = Math.max(x + r - px, px - (x + w - r), 0), dy = Math.max(y + r - py, py - (y + h - r), 0);
  return dx * dx + dy * dy <= r * r || !r;
};
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function png(size) {
  const rows = Buffer.alloc((size * 3 + 1) * size);
  const N = 3; // samples per axis, for smooth corners
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const sum = [0, 0, 0];
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
      const px = ((x + (a + 0.5) / N) * S) / size, py = ((y + (b + 0.5) / N) * S) / size;
      const c = rgb(shapes.findLast((s) => inside(s, px, py))[5]);
      c.forEach((v, i) => { sum[i] += v; });
    }
    sum.forEach((v, i) => { rows[y * (size * 3 + 1) + 1 + x * 3 + i] = Math.round(v / (N * N)); });
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync('icons', { recursive: true });
for (const size of [180, 192, 512]) writeFileSync(`icons/icon-${size}.png`, png(size));
writeFileSync('icons/icon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}">${shapes.map(([x, y, w, h, r, c]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`).join('')}</svg>\n`);
