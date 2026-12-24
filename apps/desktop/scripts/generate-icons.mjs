import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const buildDir = path.join(repoRoot, 'build');

const SIZE = 256;

// CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const lenBytes = Buffer.alloc(4);
  lenBytes.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBytes = Buffer.alloc(4);
  crcBytes.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBytes, typeBytes, data, crcBytes]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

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
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter type 0 (None)
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function wrapPngAsIco(pngBuffer, width, height) {
  // Standard Windows ICO header (6 bytes) + 1 ICONDIRENTRY (16 bytes) + PNG payload
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // image type: 1 = icon
  header.writeUInt16LE(1, 4); // image count: 1

  const entry = Buffer.alloc(16);
  entry[0] = width >= 256 ? 0 : width; // 0 represents 256px in ICO spec
  entry[1] = height >= 256 ? 0 : height;
  entry[2] = 0; // color palette
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4); // color planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(pngBuffer.length, 8);
  entry.writeUInt32LE(22, 12); // offset = 6 + 16

  return Buffer.concat([header, entry, pngBuffer]);
}

function blendPixel(buf, x, y, r, g, b, a) {
  if (x < 0 || x >= SIZE || y < 0 || y >= SIZE || a <= 0) return;
  const idx = (y * SIZE + x) * 4;
  const alpha = Math.min(1, Math.max(0, a));
  const inv = 1 - alpha;
  buf[idx] = Math.round(r * alpha + buf[idx] * inv);
  buf[idx + 1] = Math.round(g * alpha + buf[idx + 1] * inv);
  buf[idx + 2] = Math.round(b * alpha + buf[idx + 2] * inv);
  buf[idx + 3] = Math.min(255, Math.round(alpha * 255 + buf[idx + 3] * inv));
}

function fillRoundedRect(buf, x0, y0, w, h, radius, color) {
  const x1 = x0 + w;
  const y1 = y0 + h;
  for (let y = Math.floor(y0); y < Math.ceil(y1); y += 1) {
    for (let x = Math.floor(x0); x < Math.ceil(x1); x += 1) {
      const cx = Math.max(x0 + radius, Math.min(x + 0.5, x1 - radius));
      const cy = Math.max(y0 + radius, Math.min(y + 0.5, y1 - radius));
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      if (dist <= radius + 0.7) {
        const cov = Math.min(1, Math.max(0, radius + 0.7 - dist));
        blendPixel(buf, x, y, color[0], color[1], color[2], (color[3] / 255) * cov);
      }
    }
  }
}

function strokeRoundedRect(buf, x0, y0, w, h, radius, thickness, color) {
  const x1 = x0 + w;
  const y1 = y0 + h;
  const half = thickness / 2;
  for (let y = Math.floor(y0 - thickness); y < Math.ceil(y1 + thickness); y += 1) {
    for (let x = Math.floor(x0 - thickness); x < Math.ceil(x1 + thickness); x += 1) {
      const cx = Math.max(x0 + radius, Math.min(x + 0.5, x1 - radius));
      const cy = Math.max(y0 + radius, Math.min(y + 0.5, y1 - radius));
      const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - radius;
      const edgeDist = Math.abs(dist);
      if (edgeDist <= half + 0.8) {
        const cov = Math.min(1, Math.max(0, half + 0.8 - edgeDist));
        blendPixel(buf, x, y, color[0], color[1], color[2], (color[3] / 255) * cov);
      }
    }
  }
}

function fillCircle(buf, cx, cy, r, color) {
  for (let y = Math.floor(cy - r - 2); y <= Math.ceil(cy + r + 2); y += 1) {
    for (let x = Math.floor(cx - r - 2); x <= Math.ceil(cx + r + 2); x += 1) {
      const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (dist <= r + 0.8) {
        const cov = Math.min(1, Math.max(0, r + 0.8 - dist));
        blendPixel(buf, x, y, color[0], color[1], color[2], (color[3] / 255) * cov);
      }
    }
  }
}

// 5x7 crisp bitmap glyphs for "e", "c", "o", "n" rendered with smooth rounded blocks
const GLYPHS = {
  e: [
    '01110',
    '10001',
    '11111',
    '10000',
    '01111',
  ],
  c: [
    '01111',
    '10000',
    '10000',
    '10000',
    '01111',
  ],
  o: [
    '01110',
    '10001',
    '10001',
    '10001',
    '01110',
  ],
  n: [
    '10110',
    '11001',
    '10001',
    '10001',
    '10001',
  ],
};

function drawGlyphWord(buf) {
  const letters = ['e', 'c', 'o', 'n'];
  const cell = 8; // each glyph is 40x40
  const gap = 8;
  const totalWidth = letters.length * 5 * cell + (letters.length - 1) * gap;
  const startX = Math.round((SIZE - totalWidth) / 2);
  const startY = 104;

  for (let li = 0; li < letters.length; li += 1) {
    const rows = GLYPHS[letters[li]];
    const gx = startX + li * (5 * cell + gap);
    for (let r = 0; r < rows.length; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (rows[r][c] === '1') {
          // Brand indigo gradient from #1E40AF to #2B4C7E
          const t = (gx + c * cell - startX) / totalWidth;
          const cr = Math.round(30 + (43 - 30) * t);
          const cg = Math.round(64 + (76 - 64) * t);
          const cb = Math.round(175 + (126 - 175) * t);
          fillRoundedRect(
            buf,
            gx + c * cell,
            startY + r * cell,
            cell + 0.5,
            cell + 0.5,
            1.8,
            [cr, cg, cb, 255]
          );
        }
      }
    }
  }
}

function renderIconRgba() {
  const buf = Buffer.alloc(SIZE * SIZE * 4, 0);

  // White academic card background
  fillRoundedRect(buf, 8, 8, 240, 240, 44, [255, 255, 255, 255]);
  // Warm paper border #E5E0D5
  strokeRoundedRect(buf, 8, 8, 240, 240, 44, 6, [229, 224, 213, 255]);

  // Top editorial rule lines
  fillRoundedRect(buf, 44, 42, 168, 3, 1.5, [229, 224, 213, 255]);
  fillRoundedRect(buf, 44, 52, 92, 3, 1.5, [43, 76, 126, 130]);

  // Brand indigo "econ" wordmark
  drawGlyphWord(buf);

  // Bottom academic rule + three-circle motif
  fillRoundedRect(buf, 48, 178, 160, 4, 2, [43, 76, 126, 255]);
  fillCircle(buf, 102, 206, 6, [43, 76, 126, 255]);
  fillCircle(buf, 128, 206, 6, [46, 125, 91, 255]);
  fillCircle(buf, 154, 206, 6, [180, 105, 30, 255]);

  return buf;
}

fs.mkdirSync(buildDir, { recursive: true });
const rgba = renderIconRgba();
const pngBuf = encodePng(SIZE, SIZE, rgba);
const icoBuf = wrapPngAsIco(pngBuf, SIZE, SIZE);

fs.writeFileSync(path.join(buildDir, 'icon.png'), pngBuf);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), icoBuf);
console.log(`Generated build/icon.png (${pngBuf.length} bytes) and build/icon.ico (${icoBuf.length} bytes)`);
