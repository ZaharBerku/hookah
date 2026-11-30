import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const instances = [];
class PhotoSwipe {
  constructor(options) {
    this.options = options;
    this.filters = {};
    this.listeners = {};
    this.opening = false;
    this.destroyed = false;
    instances.push(this);
  }
  addFilter(name, filter) {
    this.filters[name] = filter;
  }
  on(name, listener) {
    this.listeners[name] = listener;
  }
  init() {
    this.opening = true;
  }
  close() {
    if (this.opening) return;
    this.destroy();
  }
  destroy() {
    this.destroyed = true;
    this.listeners.destroy?.();
  }
}

const { openLightbox } = createLoader({
  photoswipe: { __esModule: true, default: PhotoSwipe },
  "photoswipe/dist/photoswipe.css": {}
})(resolve(src, "lib/lightbox.ts"));

const element = { tagName: "DIV" };
const items = [
  { src: "/a.webp", alt: "a", width: 800, height: 600, element },
  { src: "/b.webp", alt: "b", width: 500, height: 500, element: null }
];

test("the lightbox opens at the clicked image with sizes and thumbnail elements", () => {
  instances.length = 0;
  const dispose = openLightbox(items, 1);
  const [lightbox] = instances;
  assert.equal(lightbox.opening, true);
  assert.equal(lightbox.options.index, 1);
  assert.deepEqual(lightbox.options.dataSource, [
    { src: "/a.webp", alt: "a", width: 800, height: 600 },
    { src: "/b.webp", alt: "b", width: 500, height: 500 }
  ]);
  assert.equal(lightbox.filters.thumbEl(null, {}, 0), element);
  assert.equal(lightbox.filters.placeholderSrc("", { index: 1 }), "/b.webp");
  dispose();
});

test("a second open is ignored while a lightbox is open", () => {
  instances.length = 0;
  const dispose = openLightbox(items, 0);
  openLightbox(items, 1);
  assert.equal(instances.length, 1);
  dispose();
  openLightbox(items, 1)();
  assert.equal(instances.length, 2);
});

test("disposing removes the lightbox even during its opening animation", () => {
  instances.length = 0;
  const dispose = openLightbox(items, 0);
  dispose();
  assert.equal(instances[0].destroyed, true);
});

test("disposing an old lightbox leaves a newer one open", () => {
  instances.length = 0;
  const disposeOld = openLightbox(items, 0);
  disposeOld();
  const disposeNew = openLightbox(items, 1);
  disposeOld();
  assert.equal(instances[1].destroyed, false);
  disposeNew();
});
