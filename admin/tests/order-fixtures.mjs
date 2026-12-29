import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const ORDER_UID = "api::order.order";
export const PRODUCT_UID = "api::product.product";
export const CATEGORY_UID = "api::category.category";
export const PROMOCODE_UID = "api::promocode.promocode";

export const CANCELLED = "Скасовано";
export const PROCESSING = "В обробці";
export const CONFIRMED = "Підтверджено";
export const DONE = "Виконано";
export const SHIPPED = "Відправлено";

let sequence = 0;
const nextSlug = (name) =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${
    process.pid
  }-${++sequence}`;

export const createOrderFixtures = (strapi) => {
  const db = strapi.db.connection;
  const products = () => db(strapi.db.metadata.get(PRODUCT_UID).tableName);
  const orders = () => db(strapi.db.metadata.get(ORDER_UID).tableName);
  let shared;

  const sharedRecords = async () => {
    if (shared) return shared;
    const category = async (name) =>
      strapi
        .documents(CATEGORY_UID)
        .create({ data: { name }, status: "published" });
    const image = await strapi.db.query("plugin::upload.file").create({
      data: {
        name: "test.png",
        hash: `test_${randomUUID()}`,
        ext: ".png",
        mime: "image/png",
        size: 0.1,
        url: "/uploads/test.png",
        provider: "local",
      },
    });
    shared = {
      tobacco: await category("tobacco"),
      coal: await category("coal"),
      pod: await category("pod"),
      image,
    };
    return shared;
  };

  const rowsOf = (documentId) =>
    products()
      .where("document_id", documentId)
      .orderBy("id")
      .select(
        "id",
        "locale",
        "published_at",
        "name",
        "price",
        "number_of",
        "composite_id",
        "od_id"
      );

  const createProduct = async ({
    name,
    ruName,
    price = 100,
    purchasePrice,
    discount = 0,
    stock = 2,
    category = "coal",
    publish = true,
  }) => {
    const { image, ...categories } = await sharedRecords();
    const data = (localName) => ({
      name: localName,
      slug: nextSlug(name),
      price,
      purchasePrice,
      discount: String(discount),
      numberOf: stock,
      likes: 0,
      category: category === null ? null : categories[category].documentId,
      previewImage: image.id,
      product: [{ __component: "products.coal" }],
    });
    const status = publish ? "published" : "draft";
    const created = await strapi
      .documents(PRODUCT_UID)
      .create({ locale: "uk", data: data(name), status });
    if (ruName) {
      await strapi.documents(PRODUCT_UID).update({
        documentId: created.documentId,
        locale: "ru",
        data: data(ruName),
        status,
      });
    }
    const [row] = await rowsOf(created.documentId);
    return {
      documentId: created.documentId,
      compositeId: row.composite_id,
      odId: row.od_id,
      name,
    };
  };

  const linkSupplier = async (product, adapter = "kalyanchik-opt", priority = 100) => {
    const supplier = await strapi.documents("api::supplier.supplier").create({
      data: { name: nextSlug(adapter), baseUrl: `https://${adapter}.example`, adapter, priority },
    });
    const item = await strapi.documents("api::supplier-item.supplier-item").create({
      data: { supplier: supplier.documentId, externalId: randomUUID(), name: product.name },
    });
    await strapi.documents("api::supplier-link.supplier-link").create({
      data: { product: product.documentId, supplierItem: item.documentId },
    });
  };

  const catalog = {
    bamboo: () =>
      createProduct({
        name: "Bamboo",
        ruName: "Бамбук",
        price: 300,
        discount: 10,
        stock: 5,
        category: "tobacco",
      }),
    coal: (stock) => createProduct({ name: "Coal", ruName: "Уголь", stock }),
    ukOnly: (stock = 4) => createProduct({ name: "Uk only", stock }),
  };

  const stock = async (product) =>
    (typeof product === "string"
      ? await products().where("composite_id", product).orderBy("id")
      : await rowsOf(product.documentId)
    ).map((row) => Number(row.number_of));

  const setStock = (product, value) =>
    products()
      .where("document_id", product.documentId)
      .update({ number_of: value });

  const createOrder = async (items, extra = {}) => {
    const result = await strapi
      .documents(ORDER_UID)
      .create({ data: { name: "Client", order: items, ...extra } });
    return { id: result.id, documentId: result.documentId, data: result };
  };

  const updateOrder = (order, data) =>
    strapi.documents(ORDER_UID).update({ documentId: order.documentId, data });

  const createCostOrder = async (moreItems = [], extra = {}) => {
    const { quotePromocode } = await import("../src/api/order/utils/order-pricing.js");
    const { coal } = await sharedRecords();
    const cost = await createProduct({ name: "Coal", price: 200, purchasePrice: 123.45, stock: 8 });
    const fallback = await createProduct({ name: "Bowl", price: 100, discount: 10 });
    const regular = await createProduct({ name: "Hose", category: "tobacco", price: 50, purchasePrice: 30 });
    await linkSupplier(cost);
    const { name } = await createPromocode({ categories: [coal.documentId], usePurchasePrice: true });
    const items = [cost, fallback, regular].map(({ compositeId }, index) => ({ compositeId, quantity: index ? 1 : 2 }));
    items.push(...moreItems);
    const { quoteId } = await quotePromocode(strapi, { name, items });
    const order = await createOrder([{ ...items[0], promoQuoteId: quoteId }, ...items.slice(1)], {
      department: "Branch 1", ...extra, promocode: name,
    });
    const lines = await storedItems(order);
    const positionOf = (product) => lines.findIndex((line) => line.compositeId === product.compositeId) + 1;
    return { order, cost, fallback, regular, positionOf };
  };

  const insertOrder = async (row) => {
    const documentId = randomUUID().replace(/-/g, "").slice(0, 24);
    const [inserted] = await orders()
      .insert({
        document_id: documentId,
        published_at: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
        ...row,
        order: row.order === undefined ? undefined : JSON.stringify(row.order),
      })
      .returning("id");
    return { id: inserted.id ?? inserted, documentId };
  };

  const orderRow = (order) => orders().where("id", order.id).first();

  const storedItems = async (order) => {
    const { order: items } = await orderRow(order);
    return typeof items === "string" ? JSON.parse(items) : items;
  };

  const statusOf = async (order) => (await orderRow(order)).status;

  const isReserved = async (order) =>
    Boolean((await orderRow(order)).stock_reserved);

  const orderCount = async () =>
    Number((await orders().count({ count: "*" }))[0].count);

  const createPromocode = (data) =>
    strapi.documents(PROMOCODE_UID).create({
      data: {
        name: `CODE-${randomUUID()}`,
        discount: 20,
        dateStart: "2020-01-01T00:00:00.000Z",
        dateEnd: "2999-01-01T00:00:00.000Z",
        minAmount: 100,
        numberOfUses: 5,
        ...data,
      },
      status: "published",
    });

  return {
    db,
    products,
    orders,
    sharedRecords,
    rowsOf,
    createProduct,
    linkSupplier,
    catalog,
    stock,
    setStock,
    createOrder,
    createCostOrder,
    updateOrder,
    insertOrder,
    orderRow,
    storedItems,
    statusOf,
    isReserved,
    orderCount,
    createPromocode,
  };
};

export const assertRejected = async (promise, code) => {
  const error = await promise.then(
    () => assert.fail("expected a rejection"),
    (reason) => reason
  );
  assert.equal(error.details?.code, code, error.message);
  return error;
};

export const captureErrorLogs = (strapi) => {
  const logged = [];
  const original = strapi.log.error;
  strapi.log.error = (...args) => {
    logged.push(args);
  };
  return { logged, restore: () => (strapi.log.error = original) };
};
