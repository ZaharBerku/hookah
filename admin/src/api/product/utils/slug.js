"use strict";

const PRODUCT_UID = "api::product.product";
const SLUG = "slug";

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the Content Manager puts in an empty uid field before the name is typed: `product`, `product-12`. */
const placeholderPattern = (strapi) => {
  const contentType = strapi.contentType(PRODUCT_UID);
  const base = contentType.attributes[SLUG].default || contentType.modelName;
  return new RegExp(`^${escapeRegExp(String(base))}(-\\d+)?$`);
};

const isPlaceholderSlug = (strapi, slug) =>
  slug === undefined || slug === null || slug === "" || placeholderPattern(strapi).test(String(slug));

/**
 * Replaces a placeholder slug in `data` with the one the Content Manager's "Regenerate" button
 * would give for `data.name` in `locale`. Leaves `data` alone when the name gives no slug.
 */
const fillSlugFromName = async (strapi, data, locale) => {
  if (!data || typeof data.name !== "string" || !isPlaceholderSlug(strapi, data[SLUG])) {
    return;
  }
  const slug = await strapi.plugin("content-manager").service("uid").generateUIDField({
    contentTypeUID: PRODUCT_UID,
    field: SLUG,
    data: { name: data.name },
    locale,
  });
  if (!placeholderPattern(strapi).test(slug)) {
    data[SLUG] = slug;
  }
};

module.exports = { fillSlugFromName };
