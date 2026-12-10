// The icon browsers ask for by name. scripts/favicon.ts draws it from the same squares as
// public/icon.svg; the built page's links to both are checked in build.test.ts.
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { expect, test } from "vitest";
import { SIZES, markRows } from "../scripts/favicon.ts";

const here = (path: string) => readFile(new URL(path, import.meta.url));

/** The PNGs inside an .ico, with the size its directory gives each. */
function images(ico: Buffer) {
  expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
  return Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + 16 * i;
    const offset = ico.readUInt32LE(entry + 12);
    return { size: ico[entry]!, png: ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)) };
  });
}

/** A PNG's pixel rows: its one IDAT chunk, inflated. */
function rows(png: Buffer): Buffer {
  expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
  const at = png.indexOf("IDAT", 0, "latin1");
  return inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
}

test("favicon.ico holds the mark at 16, 32 and 48 pixels", async () => {
  const ico = await here("../public/favicon.ico");
  const found = images(ico);
  expect(found.map((image) => image.size)).toEqual([16, 32, 48]);
  // Each PNG's own header agrees with the directory.
  for (const { size, png } of found) expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
  expect(ico.length).toBeLessThan(2048);
});

test("its pixels are the ones scripts/favicon.ts draws", async () => {
  // Pixels rather than bytes: another zlib may compress the same rows differently.
  const found = images(await here("../public/favicon.ico"));
  found.forEach(({ png }, i) => expect(rows(png).equals(markRows(SIZES[i]!))).toBe(true));
});

test("the corners are clear and the middle square is the kept one", async () => {
  const pixels = rows(images(await here("../public/favicon.ico"))[1]!.png);
  const at = (x: number, y: number) => [...pixels.subarray(y * 129 + 1 + x * 4, y * 129 + 5 + x * 4)];
  expect(at(0, 0)[3]).toBe(0);
  expect(at(16, 16)).toEqual([0xff, 0xb4, 0x8a, 0xff]);
  expect(at(7, 7)).toEqual([0x55, 0x45, 0x6f, 0xff]);
  expect(at(12, 2)).toEqual([0x23, 0x1a, 0x31, 0xff]);
});

test("the SVG icon has the same three colours", async () => {
  const svg = (await here("../public/icon.svg")).toString();
  for (const colour of ["#231a31", "#55456f", "#ffb48a"]) expect(svg).toContain(colour);
});
