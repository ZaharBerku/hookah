"use strict";

const PRODUCT = "api::product.product";
// Media the storefront shows outside product pages; no scoped refresh exists for these.
const SITE_MEDIA = [
  ["api::brand.brand", "logo"],
  ["api::type.type", "logo"],
  ["api::subtype.subtype", "logo"],
  ["api::color.color", "imageColor"],
  ["api::article.article", "cover"],
];

const identities = (rows) =>
  rows.map(({ odId, compositeId }) => ({
    ...(odId != null && { odId }),
    ...(compositeId && { compositeId }),
  }));

/** Published product rows, in every locale, that show the file as their preview or in their gallery. */
const productsUsingFile = async (strapi, fileId) =>
  identities(
    await strapi.db.query(PRODUCT).findMany({
      select: ["odId", "compositeId"],
      where: {
        publishedAt: { $notNull: true },
        $or: [{ previewImage: { id: fileId } }, { gallery: { id: fileId } }],
      },
    })
  );

/** Whether a published brand, type, subtype, colour or article shows the file. */
const siteUsesFile = async (strapi, fileId) => {
  for (const [uid, field] of SITE_MEDIA) {
    const entry = await strapi.db.query(uid).findOne({
      select: ["id"],
      where: { publishedAt: { $notNull: true }, [field]: { id: fileId } },
    });
    if (entry) return true;
  }
  return false;
};

/** Published rows of one product document, in every locale. */
const productsOfDocument = async (strapi, documentId) =>
  identities(
    await strapi.db.query(PRODUCT).findMany({
      select: ["odId", "compositeId"],
      where: { documentId, publishedAt: { $notNull: true } },
    })
  );

module.exports = { SITE_MEDIA, productsOfDocument, productsUsingFile, siteUsesFile };
