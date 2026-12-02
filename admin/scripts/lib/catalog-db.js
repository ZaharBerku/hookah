"use strict";

const { env } = require("@strapi/utils");
const knex = require("knex");
const databaseConfig = require("../../config/database");
const { TOBACCO_COMPONENT, UsageError, safeErrorMessage } = require("./tobacco-weights");

const TABLES = {
  products: [
    "id",
    "document_id",
    "locale",
    "published_at",
    "updated_at",
    "name",
    "od_id",
    "composite_id",
    "slug",
    "number_of",
    "stock_base",
    "likes",
    "product_od_id",
  ],
  products_cmps: ["entity_id", "cmp_id", "component_type", "field"],
  products_brand_lnk: ["product_id", "brand_id"],
  brands: ["id", "document_id", "name"],
  components_products_tobaccos: ["id"],
  components_products_tobaccos_tobacco_lnk: ["id", "tobacco_id", "inv_tobacco_id"],
  components_products_tobaccos_weight_lnk: ["id", "tobacco_id", "weight_id"],
  components_products_hookahs_tobacco_lnk: ["id", "hookah_id", "tobacco_id"],
  tobaccos: ["id", "document_id", "locale", "published_at", "name", "taste_chart", "strength"],
  tobaccos_weights_lnk: ["id", "tobacco_id", "weight_id"],
  tobaccos_tastes_lnk: ["id", "tobacco_id", "taste_id"],
  weights: ["id", "document_id", "published_at", "size"],
  tastes: ["id", "document_id", "name"],
  strapi_core_store_settings: ["key", "value", "type"],
};

const PRODUCT_LOCK_KEY = 815_200_401;

const connect = () => {
  const { connection } = databaseConfig({ env });
  if (connection.client !== "postgres") {
    throw new Error(`Only Postgres is supported, got ${connection.client}`);
  }
  const schema = connection.connection?.schema || "public";
  const url = connection.connection?.connectionString;
  const database =
    (url && URL.canParse(url) && decodeURIComponent(new URL(url).pathname.slice(1))) || connection.connection?.database;
  console.log(`database: ${database} (schema ${schema})`);
  const quiet = (write) => (message) =>
    write(`knex: ${safeErrorMessage({ message: String(message?.message ?? message).split("\n")[0] })}`);
  const log = { warn: quiet(console.warn), error: quiet(console.error), deprecate: () => {}, debug: () => {} };
  return { db: knex({ ...connection, log }), schema };
};

const tablesOf = (schema) =>
  Object.fromEntries(Object.keys(TABLES).map((name) => [name, schema ? `${schema}.${name}` : name]));

const assertTables = async (db, schema) => {
  const missing = [];
  for (const [table, columns] of Object.entries(TABLES)) {
    for (const column of columns) {
      const builder = schema ? db.schema.withSchema(schema) : db.schema;
      if (!(await builder.hasColumn(table, column))) {
        missing.push(`${table}.${column}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`The database lacks the expected Strapi 5 columns (${missing.join(", ")}); deploy the schema first`);
  }
};

const tobaccoProductDocuments = async (trx, schema) => {
  const t = tablesOf(schema);
  return trx(`${t.products} as p`)
    .join(`${t.products_cmps} as z`, "z.entity_id", "p.id")
    .where("z.field", "product")
    .where("z.component_type", TOBACCO_COMPONENT)
    .distinct("p.document_id")
    .pluck("p.document_id");
};

const chunks = (values, size = 5000) => {
  const result = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
};

const selectIn = async (values, query) => {
  const rows = [];
  for (const chunk of chunks([...new Set(values)])) {
    rows.push(...(await query(chunk)));
  }
  return rows;
};

const byKey = (rows, key) => {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) {
      map.set(row[key], []);
    }
    map.get(row[key]).push(row);
  }
  return map;
};

const loadProductRows = async (trx, schema, { documentIds } = {}) => {
  const t = tablesOf(schema);
  const documents = documentIds ?? (await tobaccoProductDocuments(trx, schema));
  const products = await selectIn(documents, (chunk) =>
    trx(`${t.products} as p`)
      .leftJoin(`${t.products_brand_lnk} as bl`, "bl.product_id", "p.id")
      .leftJoin(`${t.brands} as b`, "b.id", "bl.brand_id")
      .whereIn("p.document_id", chunk)
      .select({
        id: "p.id",
        documentId: "p.document_id",
        locale: "p.locale",
        publishedAt: "p.published_at",
        updatedAt: "p.updated_at",
        name: "p.name",
        odId: "p.od_id",
        compositeId: "p.composite_id",
        slug: "p.slug",
        numberOf: "p.number_of",
        stockBase: "p.stock_base",
        likes: "p.likes",
        productOdId: "p.product_od_id",
        brandDocumentId: "b.document_id",
        brandName: "b.name",
      })
  );
  const zone = byKey(
    await selectIn(
      products.map((row) => row.id),
      (chunk) =>
        trx(t.products_cmps)
          .whereIn("entity_id", chunk)
          .where("field", "product")
          .orderBy("order")
          .select({ productRowId: "entity_id", cmpId: "cmp_id", type: "component_type" })
    ),
    "productRowId"
  );
  const tobaccoCmpIds = [...zone.values()].flat().filter((cmp) => cmp.type === TOBACCO_COMPONENT).map((cmp) => cmp.cmpId);
  const tobaccoLinks = byKey(
    await selectIn(tobaccoCmpIds, (chunk) =>
      trx(`${t.components_products_tobaccos_tobacco_lnk} as l`)
        .join(`${t.tobaccos} as t`, "t.id", "l.inv_tobacco_id")
        .whereIn("l.tobacco_id", chunk)
        .select({
          linkId: "l.id",
          cmpId: "l.tobacco_id",
          rowId: "t.id",
          documentId: "t.document_id",
          locale: "t.locale",
          publishedAt: "t.published_at",
        })
    ),
    "cmpId"
  );
  const weightLinks = byKey(
    await selectIn(tobaccoCmpIds, (chunk) =>
      trx(`${t.components_products_tobaccos_weight_lnk} as l`)
        .join(`${t.weights} as w`, "w.id", "l.weight_id")
        .whereIn("l.tobacco_id", chunk)
        .select({
          linkId: "l.id",
          cmpId: "l.tobacco_id",
          weightId: "w.id",
          documentId: "w.document_id",
          size: "w.size",
          publishedAt: "w.published_at",
        })
    ),
    "cmpId"
  );

  return products
    .sort((a, b) => Number(a.odId) - Number(b.odId) || a.locale.localeCompare(b.locale) || a.id - b.id)
    .map((row) => {
      const components = zone.get(row.id) ?? [];
      const tobaccoCmps = components.filter((cmp) => cmp.type === TOBACCO_COMPONENT).map((cmp) => cmp.cmpId);
      const links = tobaccoCmps.flatMap((cmpId) => tobaccoLinks.get(cmpId) ?? []);
      const weights = tobaccoCmps.flatMap((cmpId) => weightLinks.get(cmpId) ?? []);
      return {
        ...row,
        published: Boolean(row.publishedAt),
        components: components.map(({ cmpId, type }) => ({ cmpId, type })),
        cmpId: tobaccoCmps.length === 1 ? tobaccoCmps[0] : null,
        tobaccoLinks: links.map(({ linkId, rowId }) => ({ linkId, rowId })),
        tobacco:
          links.length === 1
            ? {
                rowId: links[0].rowId,
                documentId: links[0].documentId,
                locale: links[0].locale,
                published: Boolean(links[0].publishedAt),
              }
            : null,
        weightLinks: weights.map((weight) => ({
          linkId: weight.linkId,
          weightId: weight.weightId,
          documentId: weight.documentId,
          size: Number(weight.size),
          published: Boolean(weight.publishedAt),
        })),
      };
    });
};

const loadTobaccoLinks = async (trx, schema, { tobaccoDocumentIds } = {}) => {
  const t = tablesOf(schema);
  const scoped = (query) => (tobaccoDocumentIds ? query.whereIn("t.document_id", tobaccoDocumentIds) : query);
  const fromTobacco = await scoped(
    trx(`${t.components_products_tobaccos_tobacco_lnk} as l`)
      .join(`${t.tobaccos} as t`, "t.id", "l.inv_tobacco_id")
      .join(`${t.products_cmps} as z`, function joinZone() {
        this.on("z.cmp_id", "l.tobacco_id").andOnVal("z.component_type", TOBACCO_COMPONENT);
      })
      .join(`${t.products} as p`, "p.id", "z.entity_id")
      .select({ tobaccoDocumentId: "t.document_id", productDocumentId: "p.document_id", cmpId: "l.tobacco_id" })
  );
  const fromHookah = await scoped(
    trx(`${t.components_products_hookahs_tobacco_lnk} as l`)
      .join(`${t.tobaccos} as t`, "t.id", "l.tobacco_id")
      .join(`${t.products_cmps} as z`, function joinZone() {
        this.on("z.cmp_id", "l.hookah_id").andOnVal("z.component_type", "products.hookah");
      })
      .join(`${t.products} as p`, "p.id", "z.entity_id")
      .select({ tobaccoDocumentId: "t.document_id", productDocumentId: "p.document_id", cmpId: "l.hookah_id" })
  );
  return [
    ...fromTobacco.map((link) => ({ ...link, kind: TOBACCO_COMPONENT })),
    ...fromHookah.map((link) => ({ ...link, kind: "products.hookah" })),
  ];
};

// Same order as order stock reservation: documents by compositeId code units, rows by id.
const lockProductDocuments = async (trx, schema, documentIds) => {
  const t = tablesOf(schema);
  const documents = await selectIn(documentIds, (chunk) =>
    trx(t.products).whereIn("document_id", chunk).distinct({ documentId: "document_id", compositeId: "composite_id" })
  );
  const order = [...new Map(documents.map((row) => [row.documentId, row.compositeId ?? ""])).entries()].sort(
    ([a, x], [b, y]) => (x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0)
  );
  for (const [documentId] of order) {
    await trx(t.products).where("document_id", documentId).orderBy("id").forNoKeyUpdate().select("id");
  }
};

const takeProductLock = (trx) => trx.raw("select pg_advisory_xact_lock(?)", [PRODUCT_LOCK_KEY]);

const runCli = (main, usage) => {
  main().catch((error) => {
    if (error instanceof UsageError) {
      console.error(`${error.message}\nusage: ${usage}`);
      process.exitCode = 2;
      return;
    }
    console.error(`error: ${safeErrorMessage(error)}`);
    process.exitCode = 1;
  });
};

module.exports = {
  TABLES,
  PRODUCT_LOCK_KEY,
  connect,
  tablesOf,
  assertTables,
  tobaccoProductDocuments,
  selectIn,
  loadProductRows,
  loadTobaccoLinks,
  lockProductDocuments,
  takeProductLock,
  runCli,
};
