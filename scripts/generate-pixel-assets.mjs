/**
 * Zero-dependency Aseprite-compatible Pixel Art Generator for StrikeOps 3D.
 * Outputs crisp lossless RGBA .png spritesheets + Aseprite JSON hash metadata
 * into public/assets/pixel/ for:
 *  - Characters (4 Valorant Roles x CT/T, 4-frame animated 32x32 top-down spritesheets)
 *  - Skills (8 crisp 24x24 pixel-art ability icons + 32x32 pixel VFX textures)
 *  - Maps (32x32 pixel sandstone floor, stone bricks, parapet top, wooden crates, 64x64 A/B decals)
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve(process.cwd(), 'public/assets/pixel');
fs.mkdirSync(OUT_DIR, { recursive: true });

// ============================================================================
// Minimal Spec-Compliant Lossless RGBA PNG Encoder
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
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
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// ============================================================================
// Pixel Canvas Helper
// ============================================================================

class PixelCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4);
  }

  set(x, y, hex, a = 255) {
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || px >= this.width || py < 0 || py >= this.height) return;
    const r = (hex >> 16) & 255;
    const g = (hex >> 8) & 255;
    const b = hex & 255;
    const idx = (py * this.width + px) * 4;
    if (a >= 255) {
      this.data[idx] = r;
      this.data[idx + 1] = g;
      this.data[idx + 2] = b;
      this.data[idx + 3] = 255;
    } else if (a > 0) {
      const srcA = a / 255;
      const dstA = this.data[idx + 3] / 255;
      const outA = srcA + dstA * (1 - srcA);
      if (outA > 0) {
        this.data[idx] = Math.round((r * srcA + this.data[idx] * dstA * (1 - srcA)) / outA);
        this.data[idx + 1] = Math.round((g * srcA + this.data[idx + 1] * dstA * (1 - srcA)) / outA);
        this.data[idx + 2] = Math.round((b * srcA + this.data[idx + 2] * dstA * (1 - srcA)) / outA);
        this.data[idx + 3] = Math.round(outA * 255);
      }
    }
  }

  rect(x, y, w, h, hex, a = 255) {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        this.set(px, py, hex, a);
      }
    }
  }

  rectOutline(x, y, w, h, hex, a = 255) {
    for (let px = x; px < x + w; px++) {
      this.set(px, y, hex, a);
      this.set(px, y + h - 1, hex, a);
    }
    for (let py = y; py < y + h; py++) {
      this.set(x, py, hex, a);
      this.set(x + w - 1, py, hex, a);
    }
  }

  circle(cx, cy, r, hex, a = 255) {
    const r2 = r * r;
    for (let py = Math.floor(cy - r); py <= Math.ceil(cy + r); py++) {
      for (let px = Math.floor(cx - r); px <= Math.ceil(cx + r); px++) {
        const dx = px - cx;
        const dy = py - cy;
        if (dx * dx + dy * dy <= r2) {
          this.set(px, py, hex, a);
        }
      }
    }
  }

  ring(cx, cy, rInner, rOuter, hex, a = 255) {
    const ri2 = rInner * rInner;
    const ro2 = rOuter * rOuter;
    for (let py = Math.floor(cy - rOuter); py <= Math.ceil(cy + rOuter); py++) {
      for (let px = Math.floor(cx - rOuter); px <= Math.ceil(cx + rOuter); px++) {
        const d2 = (px - cx) ** 2 + (py - cy) ** 2;
        if (d2 >= ri2 && d2 <= ro2) this.set(px, py, hex, a);
      }
    }
  }

  line(x0, y0, x1, y1, hex, thickness = 1, a = 255) {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1) * 2;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = Math.round(x0 + (x1 - x0) * t);
      const py = Math.round(y0 + (y1 - y0) * t);
      if (thickness <= 1) this.set(px, py, hex, a);
      else this.circle(px, py, thickness * 0.5, hex, a);
    }
  }

  save(filename) {
    const buf = encodePNG(this.width, this.height, this.data);
    fs.writeFileSync(path.join(OUT_DIR, filename), buf);
  }
}

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ============================================================================
// 1. MAP TEXTURES — 128x128 PAINTERLY WINTER VENICE / TUDOR COURTYARD
//    Sampled directly from the top-down reference screenshot:
//    - Floor: Smooth warm-beige sandstone paving slabs (#c6b89e) with faint joints
//    - Walls: Smooth warm apricot-terracotta plaster (#d18056) + cream half-timbered upper frieze (#e4d4ba)
//    - Roofs: 1) Teal-Slate Blue Shingles (#58808f) + smooth snow along ridge peak
//             2) Deep Terracotta-Red Tile Roofs (#8a423b) + dark slate trim + snow
//    - Crates: Pale weathered sand-wood slatted crates (#c4b096) + patina teal site roofs
// ============================================================================

function generateMapAssets() {
  // Smooth organic hash noise in [0, 1] for painterly soft snow & plaster variation (NO circular blobs!)
  const hash2 = (x, y, seed) => {
    let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const smoothNoise = (x, y, scale, seed) => {
    const gx = x / scale;
    const gy = y / scale;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const fx = gx - ix;
    const fy = gy - iy;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy, seed);
    const b = hash2(ix + 1, iy, seed);
    const c = hash2(ix, iy + 1, seed);
    const d = hash2(ix + 1, iy + 1, seed);
    return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
  };
  const blendHex = (h1, h2, t) => {
    const k = Math.max(0, Math.min(1, t));
    const r = Math.round(((h1 >> 16) & 255) * (1 - k) + ((h2 >> 16) & 255) * k);
    const g = Math.round(((h1 >> 8) & 255) * (1 - k) + ((h2 >> 8) & 255) * k);
    const b = Math.round((h1 & 255) * (1 - k) + (h2 & 255) * k);
    return (r << 16) | (g << 8) | b;
  };

  // 1a. Smooth Warm-Beige Sandstone Courtyard Paving Slabs (128x128 — clean like reference!)
  {
    const c = new PixelCanvas(128, 128);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        // Large subtle sandstone slabs (32x32 staggered)
        const row = Math.floor(y / 32);
        const sx = (x + (row % 2) * 16) % 128;
        const col = Math.floor(sx / 32);
        const slabShade = (hash2(col, row, 11) - 0.5) * 0.16;

        const n1 = smoothNoise(x, y, 18, 12);
        const n2 = smoothNoise(x, y, 6, 13);
        let hex = blendHex(0xbdae95, 0xcfc2aa, n1 * 0.7 + n2 * 0.3 + slabShade);

        // Very faint soft slab seam (not harsh black grid!)
        const lx = sx % 32;
        const ly = y % 32;
        if (lx === 0 || ly === 0) {
          hex = blendHex(hex, 0x9b8d77, 0.35);
        } else if (lx === 1 || ly === 1) {
          hex = blendHex(hex, 0xded3be, 0.25);
        }

        // Subtle organic frost-snow sheen in tiny low spots
        const snowN = smoothNoise(x + 40, y + 20, 26, 14);
        if (snowN > 0.74) {
          const st = Math.min(1, (snowN - 0.74) * 3.2);
          hex = blendHex(hex, 0xdfe4f0, st * 0.42);
        }
        c.set(x, y, hex);
      }
    }
    c.save('tile-floor.png');
  }

  // 1b. Smooth Warm Apricot-Terracotta Venetian Wall + Cream Half-Timbered Upper Frieze (128x128)
  //     Exact match to the houses in the top-down reference screenshot!
  {
    const c = new PixelCanvas(128, 128);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const n = smoothNoise(x, y, 14, 21) * 0.7 + smoothNoise(x, y, 5, 22) * 0.3;

        if (y < 34) {
          // Upper cream-white Tudor half-timbered plaster section under the roof eaves!
          let hex = blendHex(0xd8c7ad, 0xebe0cc, n);
          // Dark timber beam frame (top beam, bottom beam, vertical studs, subtle diagonal brace)
          if (y < 5 || y >= 29 || x % 32 < 4 || x >= 124) {
            hex = blendHex(0x47352b, 0x5c463a, n);
          } else if (x >= 42 && x <= 58 && y >= 10 && y <= 24) {
            // Cozy recessed dark wooden window
            hex = x === 42 || x === 58 || y === 10 || y === 24 || x === 50 || y === 17
              ? 0x3b2c24
              : 0x2a2d38;
          } else if (x >= 106 && x <= 120 && y >= 10 && y <= 24) {
            hex = x === 106 || x === 120 || y === 10 || y === 24 || x === 113 || y === 17
              ? 0x3b2c24
              : 0x2a2d38;
          }
          c.set(x, y, hex);
        } else if (y < 114) {
          // Smooth sunlit apricot / warm salmon-terracotta Venetian stucco wall!
          let hex = blendHex(0xc26e48, 0xd98a5f, n);
          // Subtle sunlit warm gradient brighter near bottom-middle
          const grad = Math.sin(((y - 34) / 80) * Math.PI);
          hex = blendHex(hex, 0xe39b6f, grad * 0.18);
          // Soft horizontal architectural trim band
          if (y === 34 || y === 35) hex = 0x824c34;
          else if (y === 74) hex = blendHex(hex, 0x995234, 0.35);
          // Subtle shuttered door/window accent
          if (x >= 20 && x <= 38 && y >= 82 && y < 114) {
            hex = x <= 22 || x >= 36 || y <= 84 ? 0x6b4b3a : 0x876754;
          }
          c.set(x, y, hex);
        } else {
          // Cool grey stone base plinth + soft lavender snow drift hugging wall base
          let hex = blendHex(0x7c7a86, 0x918f9c, n);
          if (y < 116) hex = 0xa3a1ad;
          if (y >= 122) {
            hex = blendHex(hex, 0xdde3f2, (y - 121) / 6);
          }
          c.set(x, y, hex);
        }
      }
    }
    c.save('tile-wall.png');
  }

  // 1c. Teal-Slate Blue Shingle Roof with Smooth Organic Snow Drift (128x128)
  //     Matches the main teal-blue snow-dusted roofs in the reference screenshot (ZERO round dots!)
  {
    const c = new PixelCanvas(128, 128);
    for (let y = 0; y < 128; y++) {
      const row = Math.floor(y / 10);
      const ly = y % 10;
      const off = (row % 2) * 8;
      for (let x = 0; x < 128; x++) {
        const sx = (x + off) % 16;
        const col = Math.floor((x + off) / 16);
        const tileVar = hash2(col, row, 31);
        const n = smoothNoise(x, y, 16, 32);

        // Teal-slate blue weathered shingle palette (#4e7585 -> #6894a1)
        let hex = blendHex(0x4a707e, 0x6b96a3, tileVar * 0.55 + n * 0.45);
        if (ly === 0) hex = blendHex(hex, 0x88b1bd, 0.35);
        if (ly === 9) hex = blendHex(hex, 0x2f4954, 0.55);
        if (sx === 0) hex = blendHex(hex, 0x35525e, 0.35);

        // Organic painterly lavender-white snow concentrated naturally along ridge & frost bands!
        const snowNoise = smoothNoise(x, y, 22, 33) * 0.65 + smoothNoise(x, y, 9, 34) * 0.35;
        const ridgeBias = Math.max(0, 1 - y / 52) * 0.48;
        const snowAmt = snowNoise + ridgeBias;
        if (snowAmt > 0.64) {
          const blend = Math.min(1, (snowAmt - 0.64) * 3.1);
          const snowCol = blendHex(0xc8d2e8, 0xe8edf8, smoothNoise(x, y, 12, 35));
          hex = blendHex(hex, snowCol, blend * 0.88);
        }
        c.set(x, y, hex);
      }
    }
    c.save('tile-wall-top.png');
  }

  // 1d. Secondary Deep Terracotta-Red Tile Roof with Soft Snow (128x128)
  //     Matches the warm red-brown roofs in the bottom-right & far-left of the screenshot!
  {
    const c = new PixelCanvas(128, 128);
    for (let y = 0; y < 128; y++) {
      const row = Math.floor(y / 12);
      const ly = y % 12;
      for (let x = 0; x < 128; x++) {
        const sx = x % 14;
        const col = Math.floor(x / 14);
        const tileVar = hash2(col, row, 41);
        const n = smoothNoise(x, y, 16, 42);

        let hex = blendHex(0x783833, 0x994c44, tileVar * 0.5 + n * 0.5);
        if (ly === 11) hex = blendHex(hex, 0x4d221f, 0.55);
        if (sx === 0) hex = blendHex(hex, 0x572724, 0.38);
        if (sx === 2) hex = blendHex(hex, 0xb5655b, 0.28);

        // Subtle cool snow patches along ridge
        const snowNoise = smoothNoise(x, y, 24, 43) * 0.65 + smoothNoise(x, y, 10, 44) * 0.35;
        const ridgeBias = Math.max(0, 1 - y / 44) * 0.42;
        const snowAmt = snowNoise + ridgeBias;
        if (snowAmt > 0.68) {
          const blend = Math.min(1, (snowAmt - 0.68) * 3.0);
          hex = blendHex(hex, 0xdbe0ef, blend * 0.82);
        }
        c.set(x, y, hex);
      }
    }
    c.save('tile-roof-red.png');
  }

  // 1e. Pale Weathered Sand-Wood Slatted Crate (64x64 — matches crates against the terracotta wall!)
  {
    const c = new PixelCanvas(64, 64);
    const rng = seededRand(804);
    const planks = [0xc2ae94, 0xb9a48a, 0xcbb89e, 0xb09b82];
    for (let x = 0; x < 64; x++) {
      const slat = Math.floor(x / 8);
      const base = planks[slat % planks.length];
      for (let y = 0; y < 64; y++) {
        c.set(x, y, rng() > 0.85 ? 0xa38e75 : base);
      }
      if (x % 8 === 0) c.rect(x, 0, 1, 64, 0x8c7760, 160);
    }
    const frameCol = 0xa89278;
    const hiCol = 0xd9c8b2;
    const shCol = 0x7d6954;
    c.rect(0, 0, 64, 7, frameCol);
    c.rect(0, 57, 64, 7, frameCol);
    c.rect(0, 0, 7, 64, frameCol);
    c.rect(57, 0, 7, 64, frameCol);
    c.rect(0, 29, 64, 6, frameCol);
    c.rect(1, 1, 62, 2, hiCol);
    c.rect(1, 29, 62, 1, hiCol);
    c.rect(0, 6, 64, 1, shCol);
    c.rect(0, 35, 64, 1, shCol);
    c.rectOutline(0, 0, 64, 64, 0x6e5b47);
    c.rect(2, 1, 60, 3, 0xe4e8f4, 145);
    c.save('tile-crate.png');
  }

  // 1f. Crate Top Texture (64x64)
  {
    const c = new PixelCanvas(64, 64);
    const rng = seededRand(805);
    for (let y = 0; y < 64; y++) {
      const slat = Math.floor(y / 8);
      const base = slat % 2 === 0 ? 0xcab79e : 0xc0ac92;
      for (let x = 0; x < 64; x++) {
        c.set(x, y, rng() > 0.85 ? 0xb39f86 : base);
      }
      if (y % 8 === 0) c.rect(0, y, 64, 1, 0x917d66, 150);
    }
    c.rectOutline(0, 0, 64, 64, 0x786550);
    c.rectOutline(2, 2, 60, 60, 0xdccbb5);
    c.save('tile-crate-top.png');
  }

  // 1g. Oxidized Patina Teal-Green Site Skylight Roof Texture (64x64)
  {
    const c = new PixelCanvas(64, 64);
    const rng = seededRand(806);
    const teals = [0x5f8a82, 0x547d76, 0x6b968e, 0x4a7069];
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 4; col++) {
        const x0 = col * 16;
        const y0 = row * 32;
        const tone = teals[Math.floor(rng() * teals.length)];
        c.rect(x0 + 1, y0 + 1, 14, 30, tone);
        c.rect(x0 + 2, y0 + 2, 12, 2, 0x8cb8af, 160);
        c.rectOutline(x0, y0, 16, 32, 0x354f4a);
      }
    }
    c.rect(0, 0, 64, 3, 0xdce4f2, 150);
    c.save('tile-crate-patina.png');
  }

  // 1h. Crisp Cyan-White Glowing Site Decals A & B (64x64)
  const makeSiteDecal = (letter, mainHex, glowHex) => {
    const c = new PixelCanvas(64, 64);
    c.rect(3, 3, 58, 58, glowHex, 34);
    c.rectOutline(2, 2, 60, 60, 0xb8f3ff, 245);
    c.rectOutline(3, 3, 58, 58, 0x7ee8fa, 180);

    const bitmapA = [
      '..XXXX..',
      '.XXXXXX.',
      'XX....XX',
      'XX....XX',
      'XXXXXXXX',
      'XXXXXXXX',
      'XX....XX',
      'XX....XX',
      'XX....XX'
    ];
    const bitmapB = [
      'XXXXXXX.',
      'XXXXXXXX',
      'XX....XX',
      'XXXXXXX.',
      'XXXXXXX.',
      'XX....XX',
      'XX....XX',
      'XXXXXXXX',
      'XXXXXXX.'
    ];
    const bmp = letter === 'A' ? bitmapA : bitmapB;
    const scale = 3;
    const ox = Math.floor((64 - 8 * scale) / 2);
    const oy = Math.floor((64 - 9 * scale) / 2);
    for (let r = 0; r < bmp.length; r++) {
      for (let col = 0; col < bmp[r].length; col++) {
        if (bmp[r][col] === 'X') {
          c.rect(ox + col * scale + 2, oy + r * scale + 2, scale, scale, 0x1e2533, 180);
          c.rect(ox + col * scale, oy + r * scale, scale, scale, mainHex, 245);
        }
      }
    }
    c.save(`decal-site-${letter.toLowerCase()}.png`);
  };

  makeSiteDecal('A', 0xb8f3ff, 0x67d8f0);
  makeSiteDecal('B', 0xb8f3ff, 0x67d8f0);
}

// ============================================================================
// 2. ANIMATED TOP-DOWN CHARACTER SPRITESHEETS (4 ROLES x CT/T, 6x 48x48 FRAMES)
//    Frames: 0=Idle, 1=StepL, 2=Mid, 3=StepR, 4=Dash, 5=Fallen
// ============================================================================

function generateCharacterSprites() {
  const roles = [
    { id: 'duelist', accent: 0xff4655, accentHi: 0xff9aa2, visor: 0xffe4e6, style: 'duelist' },
    { id: 'controller', accent: 0x8b5cf6, accentHi: 0xc4b5fd, visor: 0xf3e8ff, style: 'controller' },
    { id: 'initiator', accent: 0x06b6d4, accentHi: 0x67e8f9, visor: 0xe0faff, style: 'initiator' },
    { id: 'sentinel', accent: 0x10b981, accentHi: 0x6ee7b7, visor: 0xd1fae5, style: 'sentinel' }
  ];

  const teams = [
    { id: 'ct', body: 0x264266, dark: 0x16253b, helm: 0x345a8a, light: 0x5282bd, skin: 0xd9a882 },
    { id: 't', body: 0x6b3e26, dark: 0x3f2213, helm: 0x8f5434, light: 0xbd734b, skin: 0xd19f78 }
  ];

  const FW = 48;
  const FH = 48;
  const FRAME_COUNT = 6;

  for (const role of roles) {
    for (const team of teams) {
      const sheet = new PixelCanvas(FW * FRAME_COUNT, FH);
      const framesMeta = {};

      for (let f = 0; f < FRAME_COUNT; f++) {
        const ox = f * FW;
        const cx = ox + 22;
        const cy = 24;

        // Frame-specific kinematics
        const isDash = f === 4;
        const isFallen = f === 5;
        // Big unmistakable leg stride sticking out past shoulders on frames 1 & 3!
        const leftFootX = f === 1 ? 8 : f === 3 ? -7 : isDash ? -10 : 0;
        const rightFootX = f === 3 ? 8 : f === 1 ? -7 : isDash ? -5 : 0;
        const shoulderTwist = f === 1 ? 1.5 : f === 3 ? -1.5 : 0;
        const bodyLeanX = isDash ? 4 : f === 1 || f === 3 ? 1 : 0;

        if (isFallen) {
          // Frame 5: Clean top-down fallen operator pose
          sheet.circle(cx, cy, 13, 0x080b10, 95);
          sheet.rect(cx - 12, cy - 5, 10, 4, 0x151922);
          sheet.rect(cx - 12, cy + 2, 10, 4, 0x151922);
          sheet.rect(cx - 5, cy - 8, 12, 16, team.dark);
          sheet.rectOutline(cx - 5, cy - 8, 12, 16, 0x0a0d12);
          sheet.circle(cx + 9, cy + 1, 6, 0x0b0e14);
          sheet.circle(cx + 9, cy + 1, 5, team.body);
          sheet.rect(cx + 12, cy - 2, 3, 5, role.accent, 140);
        } else {
          // Dash wind-streak energy lines trailing behind (-X)
          if (isDash) {
            sheet.line(ox + 2, cy - 11, ox + 17, cy - 9, role.accentHi, 2, 210);
            sheet.line(ox + 1, cy - 4, ox + 15, cy - 4, 0xffffff, 2, 230);
            sheet.line(ox + 3, cy + 4, ox + 16, cy + 4, role.accent, 2, 220);
            sheet.line(ox + 2, cy + 11, ox + 17, cy + 9, role.accentHi, 2, 210);
            sheet.circle(cx + bodyLeanX, cy, 15, role.accent, 55);
          }

          // Ground ambient contact shadow
          sheet.circle(cx + bodyLeanX - 1, cy, 12.5, 0x080b10, 80);

          // 1. TACTICAL BOOTS (Top-down visible stride stepping forward & back!)
          const drawBoot = (bx, by) => {
            sheet.rect(bx - 1, by - 1, 10, 7, 0x0a0d12);
            sheet.rect(bx, by, 8, 5, 0x1d232e);
            sheet.rect(bx + 5, by + 1, 3, 3, 0x333e4f); // boot toe cap highlight
            sheet.rect(bx + 1, by + 1, 3, 3, 0x11151c); // heel
          };
          drawBoot(cx - 3 + leftFootX, cy - 12);  // Left foot (-Z)
          drawBoot(cx - 3 + rightFootX, cy + 7);  // Right foot (+Z)

          // 2. ROLE BACKPACK / SCARF / CANISTERS (-X back side)
          const bx = cx + bodyLeanX;
          if (role.style === 'duelist') {
            // Swept tactical speed-scarf tails fluttering behind!
            const flutter = f === 1 ? -2 : f === 3 ? 2 : 0;
            const tailLen = isDash ? 12 : 7;
            sheet.line(bx - 6, cy - 3, bx - 6 - tailLen, cy - 6 + flutter, role.accent, 3);
            sheet.line(bx - 6, cy + 3, bx - 6 - tailLen + 1, cy + 6 - flutter, role.accentHi, 2);
          } else if (role.style === 'controller') {
            // Twin violet smoke canisters + dark hood tail
            sheet.rect(bx - 12, cy - 8, 6, 6, 0x261745);
            sheet.rect(bx - 12, cy + 2, 6, 6, 0x261745);
            sheet.rect(bx - 11, cy - 7, 4, 4, role.accent);
            sheet.rect(bx - 11, cy + 3, 4, 4, role.accent);
          } else if (role.style === 'initiator') {
            // Recon radio pack + glowing cyan antenna
            sheet.rect(bx - 12, cy - 7, 6, 14, 0x122633);
            sheet.rectOutline(bx - 12, cy - 7, 6, 14, 0x08131a);
            sheet.line(bx - 10, cy - 7, bx - 15, cy - 13, 0x67e8f9, 2);
            sheet.circle(bx - 15, cy - 13, 1.5, 0xffffff);
          } else {
            // Sentinel heavy shield-cell pack
            sheet.rect(bx - 13, cy - 8, 7, 16, 0x102920);
            sheet.rectOutline(bx - 13, cy - 8, 7, 16, 0x07140f);
            sheet.rect(bx - 11, cy - 5, 3, 10, role.accent);
          }

          // 3. BROAD TAPERED TOP-DOWN SHOULDERS & TACTICAL ARMS
          // Left shoulder & arm reaching forward to support weapon foregrip
          sheet.circle(bx - 1 + shoulderTwist, cy - 11, 5.5, 0x0a0d12);
          sheet.circle(bx - 1 + shoulderTwist, cy - 11, 4.4, team.body);
          // Right shoulder & arm reaching forward to weapon stock/grip
          sheet.circle(bx - 1 - shoulderTwist, cy + 11, 5.5, 0x0a0d12);
          sheet.circle(bx - 1 - shoulderTwist, cy + 11, 4.4, team.body);

          // Upper torso / plate carrier (rounded oval silhouette from top-down)
          sheet.rect(bx - 7, cy - 11, 13, 22, 0x0a0d12);
          sheet.rect(bx - 6, cy - 10, 11, 20, team.body);
          sheet.rect(bx - 4, cy - 8, 8, 16, team.dark);
          // Shoulder harness straps
          sheet.rect(bx - 4, cy - 8, 8, 2, team.light);
          sheet.rect(bx - 4, cy + 6, 8, 2, team.light);

          // Role shoulder pauldrons / stripes
          const padR = role.style === 'sentinel' ? 4.2 : 3.2;
          sheet.circle(bx - 1 + shoulderTwist, cy - 11, padR, role.accent);
          sheet.circle(bx - 1 - shoulderTwist, cy + 11, padR, role.accent);
          sheet.circle(bx + shoulderTwist, cy - 11, 1.5, role.accentHi);
          sheet.circle(bx - shoulderTwist, cy + 11, 1.5, role.accentHi);

          // Forward Arms in 2-handed tactical stance (+X forward)
          // Left arm angled inward from (-Z) toward weapon foregrip (+Z)
          sheet.line(bx + 1 + shoulderTwist, cy - 10, bx + 11, cy - 2, 0x0a0d12, 6);
          sheet.line(bx + 1 + shoulderTwist, cy - 10, bx + 11, cy - 2, team.body, 4);
          sheet.circle(bx + 12, cy - 1, 2.3, 0x161b24); // Left tactical glove

          // Right arm extending forward on right side (+Z)
          sheet.line(bx + 1 - shoulderTwist, cy + 10, bx + 12, cy + 7, 0x0a0d12, 6);
          sheet.line(bx + 1 - shoulderTwist, cy + 10, bx + 12, cy + 7, team.body, 4);
          sheet.circle(bx + 13, cy + 7, 2.3, 0x161b24); // Right tactical glove

          // 4. TOP-DOWN HELMET / HEAD + HEADSET EARCUPS + CURVED FORWARD VISOR
          const hx = bx + 2;
          // Comms headset earcups on top/bottom (-Z / +Z)
          sheet.rect(hx - 3, cy - 10, 6, 3, 0x141820);
          sheet.rect(hx - 3, cy + 7, 6, 3, 0x141820);
          sheet.rect(hx - 1, cy - 10, 2, 2, role.accent);
          sheet.rect(hx - 1, cy + 8, 2, 2, role.accent);

          // Round tactical helmet / hood dome from directly overhead
          sheet.circle(hx, cy, 8.6, 0x090c12);
          sheet.circle(hx, cy, 7.5, role.style === 'controller' ? 0x2c1b4d : team.helm);
          // Top-left crown specular highlight (gives strong 3D spherical top-down depth!)
          sheet.circle(hx - 2, cy - 2, 3.6, role.style === 'controller' ? 0x4c2f85 : team.light);
          sheet.circle(hx - 3, cy - 3, 1.6, 0xffffff, 90);

          // Center role crest stripe along crown
          sheet.rect(hx - 6, cy - 1, 8, 2, role.accent);

          // Crisp forward-facing tactical goggles / visor (+X side of helmet)
          sheet.rect(hx + 4, cy - 5, 4, 10, 0x090c12);
          sheet.rect(hx + 5, cy - 4, 3, 8, role.accent);
          sheet.rect(hx + 6, cy - 3, 2, 6, role.visor);
        }

        const frameKey = `char-${role.id}-${team.id} ${f}.aseprite`;
        framesMeta[frameKey] = {
          frame: { x: ox, y: 0, w: FW, h: FH },
          rotated: false,
          trimmed: false,
          spriteSourceSize: { x: 0, y: 0, w: FW, h: FH },
          sourceSize: { w: FW, h: FH },
          duration: isDash ? 80 : 100
        };
      }

      const baseName = `char-${role.id}-${team.id}`;
      sheet.save(`${baseName}.png`);
      fs.writeFileSync(
        path.join(OUT_DIR, `${baseName}.json`),
        JSON.stringify(
          {
            frames: framesMeta,
            meta: {
              app: 'https://www.aseprite.org/',
              version: '1.3-compatible',
              image: `${baseName}.png`,
              format: 'RGBA8888',
              size: { w: FW * FRAME_COUNT, h: FH },
              scale: '1',
              frameTags: [
                { name: 'idle', from: 0, to: 0, direction: 'forward' },
                { name: 'walk', from: 0, to: 3, direction: 'forward' },
                { name: 'dash', from: 4, to: 4, direction: 'forward' },
                { name: 'fallen', from: 5, to: 5, direction: 'forward' }
              ]
            }
          },
          null,
          2
        )
      );
    }
  }
}

// ============================================================================
// 3. VALORANT SKILL PIXEL ICONS (24x24) + 3D SKILL VFX TEXTURES (32x32)
// ============================================================================

function generateSkillAssets() {
  const frameIcon = (bg, border) => {
    const c = new PixelCanvas(24, 24);
    c.rect(1, 1, 22, 22, bg);
    c.rectOutline(0, 0, 24, 24, 0x090d14);
    c.rectOutline(1, 1, 22, 22, border);
    return c;
  };

  // 1. DUELIST Q — Tailwind Dash (crimson wind slash arrows)
  {
    const c = frameIcon(0x241017, 0xff4655);
    c.line(4, 17, 18, 7, 0xff4655, 2);
    c.line(5, 11, 15, 5, 0xff9aa2, 1);
    c.line(8, 19, 19, 12, 0xff9aa2, 1);
    c.rect(14, 5, 6, 2, 0xffffff);
    c.rect(18, 5, 2, 6, 0xffffff);
    c.save('skill-dash.png');
  }

  // 2. DUELIST SPACE — Stim Overdrive (fiery lightning + plus burst)
  {
    const c = frameIcon(0x241017, 0xff4655);
    c.line(14, 3, 8, 12, 0xffd166, 2);
    c.line(8, 12, 15, 12, 0xffd166, 2);
    c.line(15, 12, 9, 20, 0xff4655, 2);
    c.rect(16, 4, 4, 2, 0x2ee68a);
    c.rect(17, 3, 2, 4, 0x2ee68a);
    c.save('skill-stim.png');
  }

  // 3. CONTROLLER Q — Dark Smoke Orb (swirling violet sphere)
  {
    const c = frameIcon(0x18112b, 0x8b5cf6);
    c.circle(12, 12, 7.5, 0x4c1d95);
    c.circle(12, 12, 6, 0x7c3aed);
    c.circle(10, 10, 3, 0xc4b5fd);
    c.ring(12, 12, 6.2, 8.2, 0xa78bfa, 220);
    c.save('skill-smoke.png');
  }

  // 4. CONTROLLER SPACE — Toxic Molly (fiery flask / flame pool)
  {
    const c = frameIcon(0x26140c, 0xf97316);
    c.circle(12, 15, 6, 0xea580c);
    c.circle(12, 14, 4, 0xfacc15);
    c.line(12, 4, 9, 13, 0xff6b24, 2);
    c.line(12, 4, 15, 13, 0xff6b24, 2);
    c.rect(11, 9, 2, 5, 0xfffbeb);
    c.save('skill-molly.png');
  }

  // 5. INITIATOR Q — Recon Sonar Dart (cyan radar waves)
  {
    const c = frameIcon(0x0c1e26, 0x06b6d4);
    c.ring(12, 12, 7, 8.5, 0x0891b2);
    c.ring(12, 12, 4, 5.2, 0x22d3ee);
    c.circle(12, 12, 2.2, 0xe0faff);
    c.line(12, 12, 19, 5, 0x67e8f9, 1);
    c.save('skill-recon.png');
  }

  // 6. INITIATOR SPACE — Flash Orb (radiant starburst)
  {
    const c = frameIcon(0x0d1f2d, 0x38bdf8);
    c.line(12, 3, 12, 20, 0x7dd3fc, 2);
    c.line(3, 12, 20, 12, 0x7dd3fc, 2);
    c.line(5, 5, 18, 18, 0x38bdf8, 1);
    c.line(18, 5, 5, 18, 0x38bdf8, 1);
    c.circle(12, 12, 3.6, 0xffffff);
    c.save('skill-flash.png');
  }

  // 7. SENTINEL Q — Auto-Turret (emerald twin-barrel sentry)
  {
    const c = frameIcon(0x0c2119, 0x10b981);
    c.rect(5, 16, 14, 4, 0x334155);
    c.rect(8, 9, 8, 7, 0x475569);
    c.rect(15, 10, 6, 2, 0x94a3b8);
    c.rect(15, 13, 6, 2, 0x94a3b8);
    c.rect(10, 11, 3, 3, 0x34d399);
    c.save('skill-turret.png');
  }

  // 8. SENTINEL SPACE — Nano-Mend Heal (glowing emerald cross + shield)
  {
    const c = frameIcon(0x0c2119, 0x10b981);
    c.ring(12, 12, 7.2, 8.6, 0x10b981);
    c.rect(10, 5, 4, 14, 0x34d399);
    c.rect(5, 10, 14, 4, 0x34d399);
    c.rect(11, 7, 2, 10, 0xd1fae5);
    c.rect(7, 11, 10, 2, 0xd1fae5);
    c.save('skill-heal.png');
  }

  // 32x32 Pixel VFX Textures for 3D Skill Zones
  {
    // Pixel Smoke Cloud Texture
    const c = new PixelCanvas(32, 32);
    const rng = seededRand(505);
    const cols = [0x3b2c63, 0x4c3580, 0x2a1d4a, 0x61449e];
    for (let y = 0; y < 32; y += 2) {
      for (let x = 0; x < 32; x += 2) {
        c.rect(x, y, 2, 2, cols[Math.floor(rng() * cols.length)], 240);
      }
    }
    c.save('fx-smoke.png');
  }

  {
    // Pixel Molotov Fire Pool Texture
    const c = new PixelCanvas(32, 32);
    const rng = seededRand(606);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const d = Math.hypot(x - 15.5, y - 15.5);
        if (d > 15) continue;
        const n = rng();
        const hex = d < 6 ? 0xfef08a : d < 11 ? (n > 0.4 ? 0xf97316 : 0xfacc15) : 0xdc2626;
        const alpha = d > 13 ? 130 : 230;
        c.set(x, y, hex, alpha);
      }
    }
    c.save('fx-molly.png');
  }

  {
    // Pixel Emerald Heal Field Texture
    const c = new PixelCanvas(32, 32);
    c.ring(15.5, 15.5, 12.5, 15, 0x34d399, 235);
    c.ring(15.5, 15.5, 7, 8.5, 0x10b981, 150);
    c.rect(14, 10, 4, 12, 0x6ee7b7, 190);
    c.rect(10, 14, 12, 4, 0x6ee7b7, 190);
    c.save('fx-heal.png');
  }
}

generateMapAssets();
generateCharacterSprites();
generateSkillAssets();

const files = fs.readdirSync(OUT_DIR).sort();
console.log(`Generated ${files.length} Aseprite-compatible pixel assets in ${OUT_DIR}:`);
console.log(files.join(', '));
