import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

const ASSETS_DIR = path.resolve(process.cwd(), 'assets');
fs.mkdirSync(ASSETS_DIR, { recursive: true });

function clamp(v, min = 0, max = 255) {
  return Math.max(min, Math.min(max, Math.round(v)));
}

function mix(a, b, t) {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

/**
 * Draws the MORE / Astra cosmic split-brain orb emblem into an RGBA buffer.
 */
function drawCosmicOrb(rgba, width, height, cx, cy, radius) {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const nr = dist / radius;
      if (nr > 1.35) continue;

      const idx = (y * width + x) * 4;
      let r = rgba[idx];
      let g = rgba[idx + 1];
      let b = rgba[idx + 2];
      let a = rgba[idx + 3];

      // Outer nebula halo (orange on left, cyan-blue on right)
      if (nr > 0.85) {
        const glow = Math.pow(Math.max(0, 1 - (nr - 0.85) / 0.5), 2.2) * 0.55;
        const side = dx < 0 ? 0 : 1;
        const gr = side === 0 ? 249 : 56;
        const gg = side === 0 ? 115 : 189;
        const gb = side === 0 ? 22 : 248;
        r = clamp(r + gr * glow);
        g = clamp(g + gg * glow);
        b = clamp(b + gb * glow);
        a = clamp(Math.max(a, glow * 255));
      }

      // Main orb sphere
      if (nr <= 1.0) {
        const edgeAA = nr > 0.96 ? (1.0 - nr) / 0.04 : 1.0;
        // Deep cosmic dark core
        let or = 12;
        let og = 16;
        let ob = 30;

        // Subtle rim glow
        const rim = Math.pow(nr, 3.2);
        const sideT = (dx / radius + 1) * 0.5;
        or += mix(242, 30, sideT) * rim * 0.45;
        og += mix(101, 136, sideT) * rim * 0.45;
        ob += mix(34, 229, sideT) * rim * 0.45;

        // Split-brain emblem inside orb (radius ~0.58)
        const bx = dx / (radius * 0.62);
        const by = dy / (radius * 0.62);
        const inLeftHalf = bx < -0.06 && Math.hypot((bx + 0.36) * 1.05, by * 0.85) < 0.56;
        const inRightHalf = bx > 0.06 && Math.hypot((bx - 0.36) * 1.05, by * 0.85) < 0.56;

        if (inLeftHalf) {
          const gt = (by + 0.7) / 1.4;
          or = mix(253, 242, gt);
          og = mix(186, 101, gt);
          ob = mix(116, 34, gt);
        } else if (inRightHalf) {
          const gt = (by + 0.7) / 1.4;
          or = mix(125, 30, gt);
          og = mix(211, 136, gt);
          ob = mix(252, 229, gt);
        }

        // Diagonal glowing orbital swoosh across the orb
        const swooshY = -bx * 0.62 + 0.05 * Math.sin(bx * 2.5);
        const distSwoosh = Math.abs(by - swooshY);
        if (Math.abs(bx) < 0.82 && distSwoosh < 0.11) {
          const st = 1 - distSwoosh / 0.11;
          or = mix(or, 248, st);
          og = mix(og, 250, st);
          ob = mix(ob, 252, st);
        }

        // Subtle outer border ring
        if (nr > 0.91 && nr <= 0.98) {
          or = mix(or, 255, 0.25);
          og = mix(og, 255, 0.25);
          ob = mix(ob, 255, 0.25);
        }

        r = clamp(mix(r, or, edgeAA));
        g = clamp(mix(g, og, edgeAA));
        b = clamp(mix(b, ob, edgeAA));
        a = clamp(Math.max(a, edgeAA * 255));
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }
}

function drawStarfieldBackdrop(rgba, width, height, seed = 42) {
  const rand = seededRand(seed);
  // Deep cosmic gradient background
  for (let y = 0; y < height; y++) {
    const ty = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const tx = x / Math.max(1, width - 1);
      const idx = (y * width + x) * 4;

      // Subtle orange-to-blue nebula wash
      const d1 = Math.hypot(tx - 0.2, ty - 0.3);
      const d2 = Math.hypot(tx - 0.82, ty - 0.72);
      const neb1 = Math.exp(-d1 * d1 * 5.5);
      const neb2 = Math.exp(-d2 * d2 * 4.5);

      const r = clamp(9 + ty * 6 + neb1 * 62 + neb2 * 12);
      const g = clamp(12 + ty * 8 + neb1 * 26 + neb2 * 42);
      const b = clamp(24 + ty * 14 + neb1 * 18 + neb2 * 76);

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }

  // Orbital rings
  const cx = width * 0.5;
  const cy = height * 0.42;
  for (const ringR of [Math.min(width, height) * 0.34, Math.min(width, height) * 0.46]) {
    for (let a = 0; a < 720; a++) {
      const rad = (a / 720) * Math.PI * 2;
      const rx = Math.round(cx + Math.cos(rad) * ringR);
      const ry = Math.round(cy + Math.sin(rad) * ringR * 0.42);
      if (rx < 0 || rx >= width || ry < 0 || ry >= height) continue;
      const idx = (ry * width + rx) * 4;
      rgba[idx] = clamp(rgba[idx] + 38);
      rgba[idx + 1] = clamp(rgba[idx + 1] + 54);
      rgba[idx + 2] = clamp(rgba[idx + 2] + 72);
    }
  }

  // Twinkling stars
  const starCount = Math.max(25, Math.round((width * height) / 700));
  for (let i = 0; i < starCount; i++) {
    const sx = Math.floor(rand() * width);
    const sy = Math.floor(rand() * height);
    const bright = 140 + Math.floor(rand() * 115);
    const idx = (sy * width + sx) * 4;
    rgba[idx] = clamp(Math.max(rgba[idx], bright));
    rgba[idx + 1] = clamp(Math.max(rgba[idx + 1], bright));
    rgba[idx + 2] = clamp(Math.max(rgba[idx + 2], Math.min(255, bright + 20)));
  }
}

/** Encodes an RGBA buffer into a minimal valid PNG Buffer (for ICO 256x256). */
function encodePng(rgba, width, height) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter type 0
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/** Encodes an RGBA buffer into a standard 24-bit Windows BMP (required by NSIS). */
function encodeBmp24(rgba, width, height) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize);

  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(pixelBytes, 34);

  for (let y = 0; y < height; y++) {
    const dstRow = 54 + (height - 1 - y) * rowStride;
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      buf[dstRow + x * 3] = rgba[src + 2]; // B
      buf[dstRow + x * 3 + 1] = rgba[src + 1]; // G
      buf[dstRow + x * 3 + 2] = rgba[src]; // R
    }
  }
  return buf;
}

/** Encodes a multi-resolution Windows ICO containing PNG frames. */
function encodeIco(pngFrames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICON
  header.writeUInt16LE(pngFrames.length, 4);

  let offset = 6 + pngFrames.length * 16;
  const entries = [];
  for (const frame of pngFrames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += frame.png.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...pngFrames.map((f) => f.png)]);
}

// 1. Generate assets/icon.ico (256, 64, 32, 16) + assets/icon.png
const iconSizes = [256, 64, 32, 16];
const icoFrames = iconSizes.map((size) => {
  const rgba = Buffer.alloc(size * size * 4);
  drawCosmicOrb(rgba, size, size, size / 2, size / 2, size * 0.42);
  const png = encodePng(rgba, size, size);
  if (size === 256) {
    fs.writeFileSync(path.join(ASSETS_DIR, 'icon.png'), png);
  }
  return { size, png };
});
fs.writeFileSync(path.join(ASSETS_DIR, 'icon.ico'), encodeIco(icoFrames));

// 2. Generate assets/installerSidebar.bmp (164x314 — NSIS Welcome/Finish cosmic art)
const sbW = 164;
const sbH = 314;
const sbRgba = Buffer.alloc(sbW * sbH * 4);
drawStarfieldBackdrop(sbRgba, sbW, sbH, 108);
drawCosmicOrb(sbRgba, sbW, sbH, sbW / 2, sbH * 0.42, 48);
fs.writeFileSync(path.join(ASSETS_DIR, 'installerSidebar.bmp'), encodeBmp24(sbRgba, sbW, sbH));

// 3. Generate assets/installerHeader.bmp (150x57 — NSIS top header strip)
const hdW = 150;
const hdH = 57;
const hdRgba = Buffer.alloc(hdW * hdH * 4);
drawStarfieldBackdrop(hdRgba, hdW, hdH, 209);
drawCosmicOrb(hdRgba, hdW, hdH, hdW - 32, hdH / 2, 20);
fs.writeFileSync(path.join(ASSETS_DIR, 'installerHeader.bmp'), encodeBmp24(hdRgba, hdW, hdH));

console.log('Generated branded cosmic assets in assets/ (icon.ico, icon.png, installerSidebar.bmp, installerHeader.bmp).');
