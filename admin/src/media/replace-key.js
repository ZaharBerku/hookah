"use strict";

const { randomBytes } = require("node:crypto");

const FILE = "plugin::upload.file";
const CACHE_CONTROL = "public, max-age=31536000, immutable";
const EXTENSIONS = {
  "image/avif": [".avif"],
  "image/gif": [".gif"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/svg+xml": [".svg"],
  "image/tiff": [".tif", ".tiff"],
  "image/webp": [".webp"],
};

const freshHash = (hash) => `${String(hash).replace(/_[0-9a-f]{10}$/i, "")}_${randomBytes(5).toString("hex")}`;

const isPostgres = (strapi) => strapi.db.dialect?.client === "postgres";

const tableOf = (strapi, trx, table) => {
  const schema = strapi.db.getSchemaName?.();
  return schema ? trx(table).withSchema(schema) : trx(table);
};

// A replaced file gets a new hash (new URLs past CloudFront) and no formats for Strapi to pair and
// delete, in the replace's own transaction: readers never see the row in between.
const withNewKeyOnReplace = (service, getStrapi = () => global.strapi) => ({
  ...service,
  async replace(id, input, opts) {
    if (!/^\d+$/.test(String(id))) return service.replace(id, input, opts);
    const strapi = getStrapi();
    const meta = strapi.db.metadata.get(FILE);
    const hash = meta.attributes.hash.columnName;
    const formats = meta.attributes.formats.columnName;
    return strapi.db.transaction(async ({ trx }) => {
      const query = tableOf(strapi, trx, meta.tableName).where({ id }).first(hash);
      const before = await (isPostgres(strapi) ? query.forUpdate() : query);
      if (before) {
        await tableOf(strapi, trx, meta.tableName).where({ id }).update({ [hash]: freshHash(before[hash]), [formats]: null });
      }
      return service.replace(id, input, opts);
    });
  },
});

// Strapi keeps the old extension on replace; the key and the row take the new file's, under a new key.
const withMimeExtensionOnReplace = (service) => ({
  ...service,
  async replace(newFile, oldFile) {
    const extensions = EXTENSIONS[newFile?.mime];
    if (extensions && !extensions.includes(String(newFile.ext).toLowerCase())) {
      newFile.ext = extensions[0];
      return service.upload(newFile);
    }
    return service.replace(newFile, oldFile);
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

module.exports = {
  CACHE_CONTROL,
  freshHash,
  isPostgres,
  tableOf,
  useLongCacheControl,
  withMimeExtensionOnReplace,
  withNewKeyOnReplace,
};
