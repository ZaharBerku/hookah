"use strict";

// Sized for one encode at a time next to the live CMS in 2 GB: a 50 MP still decodes to about
// 200 MB, and an animation is decoded with every frame at once.
const MAX_INPUT_PIXELS = 50_000_000;
const MAX_ANIMATED_PIXELS = 25_000_000;
const MAX_FRAMES = 100;

class ImageLimitError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "ImageLimitError";
  }
}

const megapixels = (pixels) => Math.round(pixels / 100_000) / 10;

/** Why an image is too large to re-encode, from its header metadata; null when it is within the limits. */
const limitReason = (metadata) => {
  if (!metadata?.width) return null;
  const frames = metadata.pages ?? 1;
  const framePixels = metadata.width * (metadata.pageHeight ?? metadata.height ?? 0);
  if (frames > MAX_FRAMES) return `${frames} frames, over the ${MAX_FRAMES}-frame limit`;
  if (frames > 1 && framePixels * frames > MAX_ANIMATED_PIXELS) {
    return `${megapixels(framePixels * frames)} MP in ${frames} frames, over the ${megapixels(MAX_ANIMATED_PIXELS)} MP limit for animations`;
  }
  if (framePixels > MAX_INPUT_PIXELS) return `${megapixels(framePixels)} MP, over the ${megapixels(MAX_INPUT_PIXELS)} MP limit`;
  return null;
};

/** sharp's input limit for one pipeline; with `animated` sharp counts every frame. */
const pixelLimit = (animated, configured) => {
  const own = animated ? MAX_ANIMATED_PIXELS : MAX_INPUT_PIXELS;
  return Number.isInteger(configured) && configured > 0 ? Math.min(own, configured) : own;
};

module.exports = { ImageLimitError, MAX_ANIMATED_PIXELS, MAX_FRAMES, MAX_INPUT_PIXELS, limitReason, pixelLimit };
