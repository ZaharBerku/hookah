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
    this.initialised = false;
    instances.push(this);
  }
  addFilter(name, filter) {
    this.filters[name] = filter;
  }
  on(name, listener) {
    this.listeners[name] = listener;
  }
  init() {
    this.initialised = true;
  }
  close() {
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
  const close = openLightbox(items, 1);
  assert.equal(instances.length, 1);
  const [lightbox] = instances;
  assert.equal(lightbox.initialised, true);
  assert.equal(lightbox.options.index, 1);
  assert.deepEqual(lightbox.options.dataSource, [
    { src: "/a.webp", alt: "a", width: 800, height: 600 },
    { src: "/b.webp", alt: "b", width: 500, height: 500 }
  ]);
  assert.equal(lightbox.filters.thumbEl(null, {}, 0), element);
  assert.equal(lightbox.filters.placeholderSrc("", { index: 1 }), "/b.webp");
  close();
});

test("a second open is ignored until the first lightbox is closed", () => {
  instances.length = 0;
  const close = openLightbox(items, 0);
  openLightbox(items, 1);
  assert.equal(instances.length, 1);
  close();
  openLightbox(items, 1);
  assert.equal(instances.length, 2);
  instances[1].close();
});
