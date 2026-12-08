"use strict";

const { randomBytes } = require("node:crypto");

const FILE = "plugin::upload.file";
const CACHE_CONTROL = "public, max-age=31536000, immutable";

const freshHash = (hash) => `${String(hash).replace(/_[0-9a-f]{10}$/i, "")}_${randomBytes(5).toString("hex")}`;

/**
 * CloudFront keys its cache by path, so a replaced file is written under a new hash and its URL
 * changes. Strapi keeps the hash of the row it replaces and deletes old formats it pairs, so the
 * row gets the new hash and no formats first; the old objects stay in the bucket.
 */
const withNewKeyOnReplace = (service, getStrapi = () => global.strapi) => ({
  ...service,
  async replace(id, input, opts) {
    const strapi = getStrapi();
    const meta = strapi.db.metadata.get(FILE);
    const hash = meta.attributes.hash.columnName;
    const formats = meta.attributes.formats.columnName;
    const rows = () => strapi.db.connection(meta.tableName).where({ id });
    const before = await rows().first(hash, formats);
    if (!before) return service.replace(id, input, opts);
    await rows().update({ [hash]: freshHash(before[hash]), [formats]: null });
    try {
      return await service.replace(id, input, opts);
    } catch (error) {
      await rows().update({ [hash]: before[hash], [formats]: before[formats] });
      throw error;
    }
  },
});

/** Every object the provider writes is named by a hash that changes with its content, so it is cached for a year. */
const useLongCacheControl = (provider) => {
  if (!provider || provider.longCacheControl) return provider;
  const withHeader = (params = {}) => ({ CacheControl: CACHE_CONTROL, ...params });
  for (const method of ["upload", "uploadStream"]) {
    const original = provider[method];
    if (typeof original === "function") provider[method] = (file, params) => original.call(provider, file, withHeader(params));
  }
  for (const method of ["replace", "replaceStream"]) {
    const original = provider[method];
    if (typeof original === "function") {
      provider[method] = (file, oldFile, params) => original.call(provider, file, oldFile, withHeader(params));
    }
  }
  provider.longCacheControl = true;
  return provider;
};

module.exports = { CACHE_CONTROL, freshHash, useLongCacheControl, withNewKeyOnReplace };
