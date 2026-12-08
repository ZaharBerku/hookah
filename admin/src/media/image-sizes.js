"use strict";

// Device widths the storefront layout needs: thumbnails up to 64px at 3x, gallery thumbnails and
// list cards (~120-180px) at 2-3x, grid cards (172-287px) at 2-3x, the gallery, large cards and blog
// cards (~380px) at 2-3x, and the 768px blog cover at 2x.
const WIDTHS = [200, 400, 600, 800, 1200, 1600];

/** Strapi breakpoints: one WebP variant per width, never wider than the original. */
const BREAKPOINTS = Object.fromEntries(WIDTHS.map((width) => [`w${width}`, width]));

const AVIF_SUFFIX = "_avif";
const avifKey = (key) => `${key}${AVIF_SUFFIX}`;

// Chosen on product photos: smaller than WebP q80 at about the same PSNR, under a second per
// 2000px upload on one thread.
const AVIF_OPTIONS = { quality: 65, effort: 3 };
const WEBP_QUALITY = 80;

module.exports = { AVIF_OPTIONS, AVIF_SUFFIX, BREAKPOINTS, WEBP_QUALITY, WIDTHS, avifKey };
