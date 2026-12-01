const PRODUCT_UID = "api::product.product";

const isNewDocument = async (documentId) =>
  !documentId ||
  (await strapi.db.query(PRODUCT_UID).count({ where: { documentId } })) === 0;

module.exports = {
  async beforeCreate(event) {
    const { data } = event.params;
    if (data.locale !== "uk" || !(await isNewDocument(data.documentId))) {
      return;
    }
    const latestProduct = await strapi.db.query(PRODUCT_UID).findOne({
      orderBy: { odId: "desc" },
    });
    const newOdId = latestProduct ? latestProduct.odId + 1 : 1;
    data.odId = newOdId;
    data.compositeId = `${newOdId}-${data.slug}`;
  },
};
