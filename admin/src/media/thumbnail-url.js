"use strict";

const thumbnailUrl = (image) =>
  image?.formats?.thumbnail?.webp?.url || image?.formats?.thumbnail?.url || image?.url || null;

module.exports = { thumbnailUrl };
