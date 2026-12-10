// Draws public/favicon.ico: the mark (public/icon.svg) at 16, 32 and 48 pixels, each a PNG
// inside one .ico. Browsers ask for /favicon.ico whatever the page says, and some never
// use an SVG icon, so the mark is kept in both forms.
//
//   pnpm --filter @autorouter/site run favicon
//
// No image library: the mark is ten rectangles. Each size has its own whole-pixel grid, so
// the squares stay sharp where a scaled SVG would blur. test/favicon.test.ts fails if the
// committed file's pixels are not the ones this draws.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const STAGE = [0x23, 0x1a, 0x31] as const; // #231a31, the icon's ground
const EMPTY = [0x55, 0x45, 0x6f] as const; // #55456f, the eight squares
const KEPT = [0xff, 0xb4, 0x8a] as const; // #ffb48a, the one in the middle

/** Per size: the corner radius, the squares' side, and where the three columns start. */
export const SIZES = [
  { size: 16, radius: 3, side: 4, at: [1, 6, 11] },
  { size: 32, radius: 6, side: 6, at: [5, 13, 21] },
  { size: 48, radius: 9, side: 10, at: [7, 19, 31] },
] as const;

/** How much of the pixel at (x, y) the rounded square covers, from 16 samples. */
function coverage(x: number, y: number, size: number, radius: number): number {
  let inside = 0;
  for (let sy = 0; sy < 4; sy++) {
    for (let sx = 0; sx < 4; sx++) {
      const px = x + (sx + 0.5) / 4;
      const py = y + (sy + 0.5) / 4;
      // Distance from the nearest corner's centre, where the point is in a corner at all.
      const dx = Math.max(radius - px, px - (size - radius), 0);
      const dy = Math.max(radius - py, py - (size - radius), 0);
      if (dx * dx + dy * dy <= radius * radius) inside++;
    }
  }
  return inside / 16;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

/** The mark's pixels at one size, as a PNG stores them: one filter byte, then RGBA, per row. */
export function markRows({ size, radius, side, at }: (typeof SIZES)[number]): Buffer {
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const column = at.findIndex((start) => x >= start && x < start + side);
      const row = at.findIndex((start) => y >= start && y < start + side);
      const colour = column === -1 || row === -1 ? STAGE : column === 1 && row === 1 ? KEPT : EMPTY;
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      rows.set(colour, offset);
      rows[offset + 3] = Math.round(coverage(x, y, size, radius) * 255);
    }
  }
  return rows;
}

/** The mark at one size, as a PNG. */
function markPng(spec: (typeof SIZES)[number]): Buffer {
  const { size } = spec;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits a channel, RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(markRows(spec), { level: 9 })),
    chunk("IEND", new Uint8Array()),
  ]);
}

/** The .ico: a directory of the three PNGs, then the PNGs. */
export function faviconIco(): Buffer {
  const images = SIZES.map(markPng);
  const directory = Buffer.alloc(6 + 16 * images.length);
  directory.writeUInt16LE(1, 2); // an icon
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach((image, i) => {
    const entry = 6 + 16 * i;
    directory.set([SIZES[i]!.size, SIZES[i]!.size], entry);
    directory.writeUInt16LE(1, entry + 4); // colour planes
    directory.writeUInt16LE(32, entry + 6); // bits a pixel
    directory.writeUInt32LE(image.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  return Buffer.concat([directory, ...images]);
}

// Run as a script, not imported by the test.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = new URL("../public/favicon.ico", import.meta.url);
  writeFileSync(file, faviconIco());
  console.log(`wrote ${file.pathname}`);
}
