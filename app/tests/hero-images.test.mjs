import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const images = join(
  fileURLToPath(new URL("..", import.meta.url)),
  "public/images"
);
const KB = 1024;
const size = (name) => statSync(join(images, name)).size;

test("desktop hero slides stay under 200 KB", () => {
  for (const name of [
    "slide-1.webp",
    "slide-7.webp",
    "slide-8.webp",
    "slide-4.webp",
    "slide-5.webp"
  ]) {
    assert.ok(size(name) <= 200 * KB, `${name} is ${size(name)} bytes`);
  }
});

test("mobile hero slides exist and stay under 60 KB", () => {
  for (const name of [
    "slide-1-mobile.webp",
    "slide-7-mobile.webp",
    "slide-8-mobile.webp",
    "slide-4-mobile.webp",
    "slide-5-mobile.webp"
  ]) {
    assert.ok(size(name) <= 60 * KB, `${name} is ${size(name)} bytes`);
  }
});

test("header decorations are sized for their 80 px slot", () => {
  for (const name of ["winter/tree-left.webp", "winter/tree-right.webp"]) {
    assert.ok(size(name) <= 20 * KB, `${name} is ${size(name)} bytes`);
    const file = readFileSync(join(images, name));
    assert.equal(file.toString("ascii", 12, 16), "VP8X");
    assert.equal(file.readUIntLE(24, 3) + 1, 160, `${name} width`);
    assert.equal(file.readUIntLE(27, 3) + 1, 160, `${name} height`);
  }
});
