"use strict";

const PRODUCT = "api::product.product";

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

/** Published rows of one product document, in every locale. */
const productsOfDocument = async (strapi, documentId) =>
  identities(
    await strapi.db.query(PRODUCT).findMany({
      select: ["odId", "compositeId"],
      where: { documentId, publishedAt: { $notNull: true } },
    })
  );

module.exports = { productsOfDocument, productsUsingFile };
