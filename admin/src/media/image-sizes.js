"use strict";

const WIDTHS = [200, 400, 600, 800, 1200, 1600];

const BREAKPOINTS = Object.fromEntries(WIDTHS.map((width) => [`w${width}`, width]));

const AVIF_SUFFIX = "_avif";
const avifKey = (key) => `${key}${AVIF_SUFFIX}`;

const AVIF_OPTIONS = { quality: 65, effort: 3 };
const WEBP_QUALITY = 80;

module.exports = { AVIF_OPTIONS, AVIF_SUFFIX, BREAKPOINTS, WEBP_QUALITY, WIDTHS, avifKey };
