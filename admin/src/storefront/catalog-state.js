"use strict";

const { randomBytes } = require("node:crypto");

const TABLE = "storefront_catalog_state";
const VISIBILITY_TABLE = "storefront_catalog_visibility";
const PRODUCT_UID = "api::product.product";
const CATEGORY_UID = "api::category.category";
const BRAND_UID = "api::brand.brand";
const ROW_ID = 1;
const FORMAT = 2;
const MAX_PRODUCTS = 200;
const MAX_GROUPS = 50;
const MAX_LISTS = 150;
const MAX_OD_ID = 2 ** 31 - 1;
// Room for two scope keys per product and both locales of every identity.
const MAX_SCOPES = 8000;
const MAX_VISIBILITY = 8000;
const BATCH = 500;
const INSTALL_LOCK = 815_200_403;
const GROUP = /^tobacco:[a-z0-9][a-z0-9-]{0,99}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;
const LIST_PART = /^[a-z0-9][a-z0-9-]{0,59}$/;
const LIST = /^[a-z0-9][a-z0-9-]{0,59}(?::[tb]:[a-z0-9][a-z0-9-]{0,59})?$/;

const newEpoch = () => randomBytes(9).toString("base64url");

const isPostgres = (strapi) => strapi.db.dialect.client === "postgres";

const parseProductNumber = (value) => {
  if (Number.isInteger(value)) return value > 0 && value <= MAX_OD_ID ? value : undefined;
  if (typeof value !== "string" || value.length > 200) return undefined;
  const digits = /^(\d{1,10})(?:-|$)/.exec(value)?.[1];
  const number = Number(digits);
  return digits && number > 0 && number <= MAX_OD_ID ? number : undefined;
};

const validCompositeId = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 200 ? value : undefined;

/** Distinct product numbers a change touches: stored odIds and the number each compositeId starts with. */
const productNumbers = (products) => {
  const numbers = new Set();
  for (const product of products ?? []) {
    for (const value of [product?.odId, product?.compositeId]) {
      const number = parseProductNumber(typeof value === "string" ? value : Number(value));
      if (number !== undefined) numbers.add(number);
    }
  }
  return [...numbers].sort((a, b) => a - b);
};

const scopeKeys = (products) => {
  const keys = new Set(productNumbers(products).map((number) => `n:${number}`));
  for (const product of products ?? []) {
    const compositeId = validCompositeId(product?.compositeId);
    if (compositeId) keys.add(`c:${compositeId}`);
  }
  return [...keys].sort();
};

const normalizeGroups = (groups) =>
  Array.isArray(groups)
    ? [...new Set(groups.filter((group) => typeof group === "string" && GROUP.test(group)))].sort()
    : [];

/** Listings a change of price or stock is limited to; `undefined` leaves every listing in scope. */
const normalizeLists = (lists) => {
  if (!Array.isArray(lists) || !lists.every((key) => typeof key === "string" && LIST.test(key))) return undefined;
  const keys = [...new Set(lists)].sort();
  return keys.length <= MAX_LISTS ? keys : undefined;
};

/** Numbers of the products whose stock moved; `undefined` leaves every listing in scope. */
const normalizeNumbers = (numbers) => {
  if (numbers === undefined) return [];
  if (!Array.isArray(numbers) || numbers.length > MAX_PRODUCTS) return undefined;
  if (!numbers.every((number) => parseProductNumber(number) === number)) return undefined;
  return [...new Set(numbers)].sort((a, b) => a - b);
};

/** A change list the storefront can scope, or `{ all: true }` when it cannot. */
const normalizeChange = (change = {}) => {
  if (change.all === true || !Array.isArray(change.products)) return { all: true };
  const products = [];
  const seen = new Set();
  for (const product of change.products) {
    const odId = parseProductNumber(Number(product?.odId));
    const compositeId = validCompositeId(product?.compositeId);
    if (odId === undefined && compositeId === undefined) return { all: true };
    const key = `${odId ?? ""}:${compositeId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    products.push({ ...(odId !== undefined && { odId }), ...(compositeId && { compositeId }) });
  }
  if (products.length === 0 || products.length > MAX_PRODUCTS) return { all: true };
  const groups = normalizeGroups(change.groups);
  if (groups.length > MAX_GROUPS) return { all: true };
  const stockLists = change.stockLists === undefined ? [] : normalizeLists(change.stockLists);
  const stockProducts = normalizeNumbers(change.stockProducts);
  const lists = stockLists && stockProducts && normalizeLists(change.lists);
  return {
    products,
    ...(groups.length && { groups }),
    ...(lists && { lists }),
    ...(lists && stockLists.length && { stockLists }),
    ...(lists && stockProducts.length && { stockProducts }),
  };
};

const mergeChanges = (a, b) => {
  if (!a) return b;
  if (!b) return a;
  if (a.all || b.all) return { all: true };
  return normalizeChange({
    products: [...a.products, ...b.products],
    groups: [...(a.groups ?? []), ...(b.groups ?? [])],
    ...(a.lists &&
      b.lists && {
        lists: [...a.lists, ...b.lists],
        stockLists: [...(a.stockLists ?? []), ...(b.stockLists ?? [])],
        stockProducts: [...new Set([...(a.stockProducts ?? []), ...(b.stockProducts ?? [])])],
      }),
  });
};

const productColumns = (strapi) => {
  const meta = strapi.db.metadata.get(PRODUCT_UID);
  const column = (name) => meta.attributes[name].columnName;
  return {
    table: meta.tableName,
    compositeId: column("compositeId"),
    odId: column("odId"),
    locale: column("locale"),
    publishedAt: column("publishedAt"),
  };
};

// Published identities a storefront page can show, read as an ordinary snapshot without row locks.
const publishedIdentities = (trx, columns, narrow) => {
  const query = trx(columns.table)
    .select({ locale: columns.locale, composite_id: columns.compositeId })
    .max({ od_id: columns.odId })
    .whereNotNull(columns.publishedAt)
    .whereNotNull(columns.locale)
    .whereNotNull(columns.compositeId)
    .whereNot(columns.compositeId, "")
    .groupBy(columns.locale, columns.compositeId);
  return narrow ? query.where(narrow) : query;
};

const identityKey = (row) => `${row.locale}:${row.composite_id}`;

const visibleRow = (row) => ({
  locale: row.locale,
  composite_id: row.composite_id,
  od_id: row.od_id ?? null,
  visible: true,
  changed_ms: 0,
});

const insertBatches = async (trx, rows) => {
  for (let index = 0; index < rows.length; index += BATCH) {
    await trx(VISIBILITY_TABLE)
      .insert(rows.slice(index, index + BATCH))
      .onConflict(["locale", "composite_id"])
      .ignore();
  }
};

const setVisibility = async (trx, rows, visible, ms) => {
  for (let index = 0; index < rows.length; index += BATCH) {
    const pairs = rows.slice(index, index + BATCH).map((row) => [row.locale, row.composite_id]);
    await trx(VISIBILITY_TABLE)
      .whereIn(["locale", "composite_id"], pairs)
      .update({ visible, changed_ms: ms });
  }
};

// An identity seen for the first time starts as visible without a change time.
const updateVisibility = async (strapi, trx, scope, ms) => {
  const columns = productColumns(strapi);
  let current;
  let known;
  if (scope.all) {
    current = await publishedIdentities(trx, columns);
    known = await trx(VISIBILITY_TABLE).select("locale", "composite_id", "visible");
  } else {
    const ids = scope.products.map((product) => product.compositeId).filter(Boolean);
    const numbers = scope.products
      .map((product) => product.odId)
      .filter((odId) => odId !== undefined);
    current = await publishedIdentities(trx, columns, (query) =>
      query.whereIn(columns.compositeId, ids).orWhereIn(columns.odId, numbers)
    );
    const related = [...new Set([...ids, ...current.map((row) => row.composite_id)])];
    known = await trx(VISIBILITY_TABLE)
      .select("locale", "composite_id", "visible")
      .where((query) => query.whereIn("composite_id", related).orWhereIn("od_id", numbers));
  }
  const visibleNow = new Set(current.map(identityKey));
  const knownByKey = new Map(known.map((row) => [identityKey(row), row]));
  const added = current.filter((row) => !knownByKey.has(identityKey(row))).map(visibleRow);
  const restored = known.filter((row) => !row.visible && visibleNow.has(identityKey(row)));
  const withdrawn = known.filter((row) => row.visible && !visibleNow.has(identityKey(row)));
  await insertBatches(trx, added);
  await setVisibility(trx, restored, true, ms);
  await setVisibility(trx, withdrawn, false, ms);
};

// A product named only by its number is scoped by every composite ID of that number, so its pages
// refresh.
const withCompositeIds = async (strapi, trx, change) => {
  const numbers = change.products
    .filter((product) => !product.compositeId)
    .map((product) => product.odId);
  if (!numbers.length) return change;
  const columns = productColumns(strapi);
  const rows = await trx(columns.table)
    .distinct({ od_id: columns.odId, composite_id: columns.compositeId })
    .whereIn(columns.odId, numbers)
    .whereNotNull(columns.compositeId)
    .whereNot(columns.compositeId, "");
  const products = change.products.flatMap((product) => {
    if (product.compositeId) return [product];
    const ids = rows
      .filter((row) => Number(row.od_id) === product.odId)
      .map((row) => row.composite_id);
    return ids.length ? ids.map((compositeId) => ({ odId: product.odId, compositeId })) : [product];
  });
  return normalizeChange({ ...change, products });
};

const brandSlugsOfTobacco = (strapi, db, products) => {
  const product = strapi.db.metadata.get(PRODUCT_UID);
  const category = strapi.db.metadata.get(CATEGORY_UID);
  const brand = strapi.db.metadata.get(BRAND_UID);
  const link = (name) => product.attributes[name].joinTable;
  const column = (meta, name) => meta.attributes[name].columnName;
  const ids = products.map(({ compositeId }) => compositeId).filter(Boolean);
  const numbers = products.map(({ odId }) => odId).filter((odId) => odId !== undefined);
  return db(`${product.tableName} as p`)
    .join(`${link("category").name} as pc`, `pc.${link("category").joinColumn.name}`, "p.id")
    .join(`${category.tableName} as c`, "c.id", `pc.${link("category").inverseJoinColumn.name}`)
    .join(`${link("brand").name} as pb`, `pb.${link("brand").joinColumn.name}`, "p.id")
    .join(`${brand.tableName} as b`, "b.id", `pb.${link("brand").inverseJoinColumn.name}`)
    .where(`c.${column(category, "name")}`, "tobacco")
    .where((query) =>
      query
        .whereIn(`p.${column(product, "compositeId")}`, ids)
        .orWhereIn(`p.${column(product, "odId")}`, numbers)
    )
    .distinct({ slug: `b.${column(brand, "slug")}` });
};

const LISTING_RELATIONS = { category: "name", type: "slugType", brand: "slug" };

// Published rows with the category, type and brand their listings are keyed by.
const publishedPlacements = (strapi, db, narrow) => {
  const product = strapi.db.metadata.get(PRODUCT_UID);
  const column = (name) => `p.${product.attributes[name].columnName}`;
  const query = db(`${product.tableName} as p`);
  const columns = {
    document_id: column("documentId"),
    od_id: column("odId"),
    composite_id: column("compositeId"),
  };
  for (const [name, attribute] of Object.entries(LISTING_RELATIONS)) {
    const link = product.attributes[name].joinTable;
    const meta = strapi.db.metadata.get(product.attributes[name].target);
    query
      .leftJoin(`${link.name} as ${name}_link`, `${name}_link.${link.joinColumn.name}`, "p.id")
      .leftJoin(`${meta.tableName} as ${name}_row`, `${name}_row.id`, `${name}_link.${link.inverseJoinColumn.name}`);
    columns[name] = `${name}_row.${meta.attributes[attribute].columnName}`;
  }
  return query
    .where((where) => narrow(where, column))
    .whereNotNull(column("publishedAt"))
    .distinct(columns);
};

/** Listings a placed row appears in; `null` when it cannot be placed. */
const listKeysOf = ({ composite_id: compositeId, category, type, brand }) => {
  const known = [type, brand].every((value) => value == null || LIST_PART.test(value));
  if (!compositeId || !LIST_PART.test(category ?? "") || !known) return null;
  return [
    category,
    ...(type != null ? [`${category}:t:${type}`] : []),
    ...(brand != null ? [`${category}:b:${brand}`] : []),
  ];
};

// A change limited to the rows' listings, and unlimited when a row cannot be placed.
const changeOfPlacements = (products, rows, isStockMoved) => {
  const lists = [];
  const stockLists = [];
  const stockProducts = new Set();
  for (const row of rows) {
    const keys = listKeysOf(row);
    if (!keys) return normalizeChange({ products });
    lists.push(...keys);
    if (!isStockMoved(row)) continue;
    stockLists.push(...keys);
    if (row.od_id != null) stockProducts.add(Number(row.od_id));
  }
  return normalizeChange({ products, lists, stockLists, stockProducts: [...stockProducts] });
};

// The documents' published rows as a change limited to their listings, naming those whose stock
// moved; `null` when none is published, and unlimited when a row cannot be placed.
const priceChangeOfDocuments = async (strapi, documentIds, { stockDocumentIds = [] } = {}) => {
  if (documentIds.length > MAX_PRODUCTS) return { all: true };
  const rows = await publishedPlacements(strapi, strapi.db.connection, (where, column) =>
    where.whereIn(column("documentId"), documentIds)
  );
  if (rows.length === 0) return null;
  const products = rows.map((row) => ({
    ...(row.od_id != null && { odId: Number(row.od_id) }),
    ...(row.composite_id && { compositeId: row.composite_id }),
  }));
  const restocked = new Set(stockDocumentIds);
  return changeOfPlacements(products, rows, (row) => restocked.has(row.document_id));
};

/**
 * A stock move of the named products, limited to the listings of their published rows; with
 * `allPublished`, unlimited when one of them has no published row.
 */
const stockChangeOfProducts = async (strapi, db, products, { allPublished = false } = {}) => {
  const change = normalizeChange({ products });
  if (change.all) return change;
  const ids = change.products.map(({ compositeId }) => compositeId).filter(Boolean);
  const numbers = change.products.map(({ odId }) => odId).filter((odId) => odId !== undefined);
  const rows = await publishedPlacements(strapi, db, (where, column) =>
    where.whereIn(column("compositeId"), ids).orWhereIn(column("odId"), numbers)
  );
  // Products can share a number, so it stands for a product only when its composite ID is not known.
  const isPublished = ({ compositeId, odId }) =>
    rows.some((row) =>
      compositeId !== undefined
        ? row.composite_id === compositeId
        : odId !== undefined && row.od_id != null && Number(row.od_id) === odId
    );
  if (allPublished && !change.products.every(isPublished)) return change;
  return changeOfPlacements(change.products, rows, () => true);
};

// Pages of a tobacco brand show weights derived from all its products. On PostgreSQL the brands are
// read in a savepoint that does not wait for locks; the caller's lock timeout is restored after it.
const variantGroups = async (strapi, trx, products) => {
  const rows = isPostgres(strapi)
    ? await trx.transaction(async (savepoint) => {
        const { rows: settings } = await savepoint.raw(
          "select current_setting('lock_timeout') as previous"
        );
        await savepoint.raw("select set_config('lock_timeout', '100ms', true)");
        const slugs = await brandSlugsOfTobacco(strapi, savepoint, products);
        await savepoint.raw("select set_config('lock_timeout', ?, true)", [settings[0].previous]);
        return slugs;
      })
    : await brandSlugsOfTobacco(strapi, trx, products);
  if (rows.some(({ slug }) => !SLUG.test(slug ?? ""))) {
    throw new Error("A tobacco brand slug cannot name a storefront group");
  }
  return normalizeGroups(rows.map(({ slug }) => `tobacco:${slug}`));
};

const initialStored = (entry) => ({
  v: FORMAT,
  epoch: newEpoch(),
  origin: entry,
  all: entry,
  lists: null,
  scopes: {},
  floor: null,
});

const parseStored = (row) => {
  try {
    const stored = JSON.parse(row.state);
    return stored?.v === FORMAT && Array.isArray(stored.all) && stored.scopes ? stored : null;
  } catch {
    return null;
  }
};

const publishedMs = (row) => new Date(row.published_at).getTime();

// A row written before this format reads as one full publication at its last revision.
const storedOf = (row) =>
  parseStored(row) ?? {
    ...initialStored([Number(row.revision), publishedMs(row)]),
    epoch: "unversioned",
  };

const createTableOnce = async (db, name, build) => {
  if (!(await db.schema.hasTable(name))) await db.schema.createTable(name, build);
};

// Every identity a storefront can have read needs a row, so that its later withdrawal is recorded.
// The row is written after the publishing transaction commits, never while it holds its locks.
const rememberPublished = (strapi, row) => {
  const compositeId = validCompositeId(row?.compositeId);
  if (!row?.publishedAt || typeof row.locale !== "string" || !compositeId) return;
  const insert = () =>
    strapi.db
      .connection(VISIBILITY_TABLE)
      .insert(
        visibleRow({
          locale: row.locale,
          composite_id: compositeId,
          od_id: parseProductNumber(Number(row.odId)),
        })
      )
      .onConflict(["locale", "composite_id"])
      .ignore()
      .catch((error) =>
        strapi.log.warn(
          `A published product was not recorded for the storefront: ${error?.message ?? error}`
        )
      );
  return strapi.db.transaction(({ onCommit }) => onCommit(insert));
};

const subscribed = new WeakSet();

const installState = async (strapi, db) => {
  await createTableOnce(db, TABLE, (table) => {
    table.integer("id").primary();
    table.bigInteger("revision").notNullable();
    table.text("state").notNullable();
    table.timestamp("published_at", { useTz: true }).notNullable();
  });
  await createTableOnce(db, VISIBILITY_TABLE, (table) => {
    table.string("locale", 32).notNullable();
    table.string("composite_id", 255).notNullable();
    table.integer("od_id");
    table.boolean("visible").notNullable();
    table.bigInteger("changed_ms").notNullable();
    table.primary(["locale", "composite_id"]);
    table.index(["changed_ms"]);
    table.index(["od_id"]);
  });
  await insertBatches(db, (await publishedIdentities(db, productColumns(strapi))).map(visibleRow));
  const ms = Date.now();
  await db(TABLE)
    .insert({
      id: ROW_ID,
      revision: 1,
      state: JSON.stringify(initialStored([1, ms])),
      published_at: new Date(ms),
    })
    .onConflict("id")
    .ignore();
};

const ensureCatalogState = async (strapi) => {
  if (!subscribed.has(strapi)) {
    subscribed.add(strapi);
    strapi.db.lifecycles.subscribe({
      models: [PRODUCT_UID],
      afterCreate: ({ result }) => rememberPublished(strapi, result),
    });
  }
  // Processes that start together install one after another.
  await strapi.db.connection.transaction(async (trx) => {
    if (isPostgres(strapi)) await trx.raw("select pg_advisory_xact_lock(?)", [INSTALL_LOCK]);
    await installState(strapi, trx);
  });
};

const readRow = async (query) => {
  const row = await query.first();
  if (!row) throw new Error("The storefront catalog state is missing");
  return row;
};

const readVisibility = async (trx) => {
  const rows = await trx(VISIBILITY_TABLE)
    .select("locale", "composite_id", "visible", "changed_ms")
    .where("changed_ms", ">", 0)
    .orderBy("changed_ms", "desc")
    .limit(MAX_VISIBILITY + 1);
  const visibility = {};
  for (const row of rows.slice(0, MAX_VISIBILITY)) {
    visibility[identityKey(row)] = [Number(row.changed_ms), row.visible ? 1 : 0];
  }
  return {
    visibility,
    visibilityFloor: rows.length > MAX_VISIBILITY ? Number(rows[MAX_VISIBILITY].changed_ms) : 0,
  };
};

const toState = (revision, stored, ms, recorded) => ({
  epoch: stored.epoch,
  revision,
  publishedAt: new Date(ms).toISOString(),
  origin: stored.origin,
  all: stored.all,
  lists: stored.lists,
  scopes: stored.scopes,
  floor: stored.floor,
  ...recorded,
});

/** The validator for conditional reads: it changes with every publication. */
const catalogStateTag = ({ revision, ms }) => `"${revision}-${ms}"`;

const readCatalogStateVersion = async (strapi) => {
  const row = await readRow(
    strapi.db.connection(TABLE).select("revision", "published_at").where({ id: ROW_ID })
  );
  return { revision: Number(row.revision), ms: publishedMs(row) };
};

const readCatalogState = async (strapi) =>
  strapi.db.transaction(async ({ trx }) => {
    if (isPostgres(strapi)) await trx.raw("SET LOCAL statement_timeout = '2s'");
    const row = await readRow(trx(TABLE).where({ id: ROW_ID }));
    return toState(
      Number(row.revision),
      storedOf(row),
      publishedMs(row),
      await readVisibility(trx)
    );
  });

// Keeps the dictionary of exact scopes bounded: the oldest records fold into one floor that stands
// for every product without its own record.
const compact = (stored) => {
  const entries = Object.entries(stored.scopes);
  if (entries.length <= MAX_SCOPES) return;
  entries.sort((a, b) => b[1][1] - a[1][1]);
  const dropped = entries.slice(MAX_SCOPES);
  stored.scopes = Object.fromEntries(entries.slice(0, MAX_SCOPES));
  const newest = dropped[0][1];
  if (!stored.floor || newest[1] > stored.floor[1]) stored.floor = newest;
};

// Joins the caller's transaction when there is one; publications are serialized by the state row's
// lock, and product rows are only read.
const publishCatalog = async (strapi, change) => {
  return strapi.db.transaction(async ({ trx }) => {
    let scope = normalizeChange(change);
    if (!scope.all) scope = await withCompositeIds(strapi, trx, scope);
    if (!scope.all) {
      try {
        const groups = await variantGroups(strapi, trx, scope.products);
        if (groups.length)
          scope = normalizeChange({ ...scope, groups: [...(scope.groups ?? []), ...groups] });
      } catch (error) {
        strapi.log.warn(
          `Storefront variant groups are unavailable, so everything is published: ${
            error?.message ?? error
          }`
        );
        scope = { all: true };
      }
    }
    const query = trx(TABLE).where({ id: ROW_ID });
    const row = await readRow(isPostgres(strapi) ? query.forUpdate() : query);
    const revision = Number(row.revision) + 1;
    // Strictly later than the previous publication, so a restored row still orders after it.
    const ms = Math.max(Date.now(), publishedMs(row) + 1);
    const entry = [revision, ms];
    const stored = parseStored(row) ?? initialStored(entry);
    if (scope.all) {
      Object.assign(stored, { all: entry, lists: entry, scopes: {}, floor: null });
    } else {
      stored.lists = entry;
      for (const key of scopeKeys(scope.products)) stored.scopes[key] = entry;
      compact(stored);
    }
    await updateVisibility(strapi, trx, scope, ms);
    await trx(TABLE)
      .where({ id: ROW_ID })
      .update({ revision, state: JSON.stringify(stored), published_at: new Date(ms) });
    return { scope, state: toState(revision, stored, ms, await readVisibility(trx)) };
  });
};

module.exports = {
  INSTALL_LOCK,
  TABLE,
  VISIBILITY_TABLE,
  MAX_LISTS,
  MAX_PRODUCTS,
  MAX_SCOPES,
  MAX_VISIBILITY,
  catalogStateTag,
  ensureCatalogState,
  mergeChanges,
  normalizeChange,
  parseProductNumber,
  priceChangeOfDocuments,
  productNumbers,
  publishCatalog,
  readCatalogState,
  readCatalogStateVersion,
  scopeKeys,
  stockChangeOfProducts,
};
