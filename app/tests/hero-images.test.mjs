import assert from "node:assert/strict";
import { statSync } from "node:fs";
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
  for (const name of ["slide-1.webp", "slide-2.webp", "slide-3.webp"]) {
    assert.ok(size(name) <= 200 * KB, `${name} is ${size(name)} bytes`);
  }
});

test("mobile hero slides exist and stay under 60 KB", () => {
  for (const name of [
    "slide-1-mobile.webp",
    "slide-2-mobile.webp",
    "slide-3-mobile.webp"
  ]) {
    assert.ok(size(name) <= 60 * KB, `${name} is ${size(name)} bytes`);
  }
});

test("header decorations are sized for their 80 px slot", () => {
  for (const name of ["winter/tree-left.webp", "winter/tree-right.webp"]) {
    assert.ok(size(name) <= 20 * KB, `${name} is ${size(name)} bytes`);
  }
});
