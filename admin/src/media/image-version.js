"use strict";

/** Replace keeps a file's URL, so the URL carries the file's updatedAt to bypass cached copies. */
const versionImageUrl = (url, updatedAt) => {
  if (!url || !updatedAt) return url ?? null;
  const time = Date.parse(updatedAt instanceof Date ? updatedAt.toISOString() : String(updatedAt));
  if (!Number.isFinite(time)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}v=${time.toString(36)}`;
};

/** The thumbnail of a product image (WebP first, for older uploads), else the original, versioned. */
const thumbnailUrl = (image) =>
  versionImageUrl(image?.formats?.thumbnail?.webp?.url || image?.formats?.thumbnail?.url || image?.url, image?.updatedAt);

module.exports = { thumbnailUrl, versionImageUrl };
