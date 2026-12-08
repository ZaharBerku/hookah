"use strict";

/** The thumbnail of a product image (WebP first, for older uploads), else the original. */
const thumbnailUrl = (image) =>
  image?.formats?.thumbnail?.webp?.url || image?.formats?.thumbnail?.url || image?.url || null;

module.exports = { thumbnailUrl };
