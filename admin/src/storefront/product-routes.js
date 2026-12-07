"use strict";

const PRODUCT_UID = "api::product.product";
const ROUTES = "storefront_product_routes";
const STATE = "storefront_product_route_state";
const SYNC = "storefront_product_route_sync";
const REFRESH = "storefront_product_route_refresh";
const VERSION = 1;
const LOCK_KEY = 815_200_402;
const PATH_LOCALE = "uk";
const MAX_NUMBER = 2 ** 31 - 1;
const MAX_SEGMENT_LENGTH = 200;
const PATH_RELATIONS = [
  ["category", "name"],
  ["brand", "slug"],
  ["type", "slugType"],
];

const isPostgres = (strapi) => strapi.db.dialect.client === "postgres";

const productNumber = (compositeId) => {
  if (typeof compositeId !== "string" || compositeId.length > MAX_SEGMENT_LENGTH) return;
  const digits = /^(\d{1,10})(?:-|$)/.exec(compositeId)?.[1];
  const number = Number(digits);
  return digits && number > 0 && number <= MAX_NUMBER ? number : undefined;
};

const q = (name) => `"${String(name).replace(/"/g, '""')}"`;

const sourceOf = (strapi) => {
  const product = strapi.db.metadata.get(PRODUCT_UID);
  const schema = strapi.db.getSchemaName() || "public";
  const column = (name) => q(product.attributes[name].columnName);
  return {
    schema,
    table: (name) => `${q(schema)}.${q(name)}`,
    products: product.tableName,
    compositeColumn: product.attributes.compositeId.columnName,
    compositeId: column("compositeId"),
    odId: column("odId"),
    locale: column("locale"),
    publishedAt: column("publishedAt"),
    relations: PATH_RELATIONS.map(([attribute, field]) => {
      const { joinTable, target } = product.attributes[attribute];
      const meta = strapi.db.metadata.get(target);
      return {
        name: attribute,
        link: joinTable.name,
        linkProduct: q(joinTable.joinColumn.name),
        linkTarget: q(joinTable.inverseJoinColumn.name),
        target: meta.tableName,
        value: q(meta.attributes[field].columnName),
        published: q(meta.attributes.publishedAt.columnName),
      };
    }),
  };
};

// The rules of the storefront's getProductPath, applied to published UK rows.
const candidates = (s, where) => `
  SELECT p.id, p.${s.compositeId} AS composite_id, p.${s.odId} AS od_id,
    CASE
      WHEN nullif(p.${s.compositeId}, '') IS NULL OR nullif(brand.value, '') IS NULL THEN NULL
      WHEN category.value IN ('accessory', 'coal') AND nullif(type.value, '') IS NOT NULL
        THEN ARRAY[category.value, type.value, brand.value, p.${s.compositeId}]::text[]
      WHEN category.value IN ('hookah', 'tobacco')
        THEN ARRAY[category.value, brand.value, p.${s.compositeId}]::text[]
    END AS path
  FROM ${s.table(s.products)} p
  ${s.relations
    .map(
      (r) => `LEFT JOIN LATERAL (
    SELECT t.${r.value} AS value
    FROM ${s.table(r.link)} l JOIN ${s.table(r.target)} t ON t.id = l.${r.linkTarget}
    WHERE l.${r.linkProduct} = p.id AND t.${r.published} IS NOT NULL
    ORDER BY l.id LIMIT 1
  ) ${r.name} ON true`,
    )
    .join("\n  ")}
  WHERE p.${s.locale} = '${PATH_LOCALE}' AND p.${s.publishedAt} IS NOT NULL AND ${where}`;

// Each locale that publishes a composite ID gets the path and number of its latest complete UK row.
const insertRoutes = (s, winners) => `
  INSERT INTO ${s.table(ROUTES)} (locale, composite_id, od_id, path)
  SELECT member.locale, winner.composite_id, winner.od_id, winner.path
  FROM (${winners}) winner
  CROSS JOIN LATERAL (
    SELECT DISTINCT r.${s.locale} AS locale FROM ${s.table(s.products)} r
    WHERE r.${s.compositeId} = winner.composite_id
      AND r.${s.publishedAt} IS NOT NULL AND r.${s.locale} IS NOT NULL
  ) member`;

const rebuildSql = (s) => `
  DELETE FROM ${s.table(ROUTES)};
  ${insertRoutes(
    s,
    `SELECT DISTINCT ON (c.composite_id) c.composite_id, c.od_id, c.path
     FROM (${candidates(s, "true")}) c
     WHERE c.path IS NOT NULL
     ORDER BY c.composite_id, c.id DESC`,
  )};`;

const syncFunction = (s, table, body, declare = "") => `
  CREATE OR REPLACE FUNCTION ${s.table(`${SYNC}_${table}`)}() RETURNS trigger LANGUAGE plpgsql AS $fn$
  ${declare}
  BEGIN
    ${body}
    RETURN NULL;
  END
  $fn$;`;

const functionsSql = (s) => {
  const refresh = s.table(REFRESH);
  const ukPublished = `p.${s.locale} = '${PATH_LOCALE}' AND p.${s.publishedAt} IS NOT NULL`;
  const refreshFunction = `
  CREATE OR REPLACE FUNCTION ${refresh}(wanted text) RETURNS void LANGUAGE plpgsql AS $fn$
  BEGIN
    -- Without the table, lookups fail closed and catalog writes go on until the next boot rebuilds it.
    IF wanted IS NULL OR wanted = '' OR to_regclass('${s.table(ROUTES).replace(/'/g, "''")}') IS NULL THEN
      RETURN;
    END IF;
    -- Writers of one composite ID take turns; 256 buckets bound the locks one bulk change holds.
    PERFORM pg_advisory_xact_lock(${LOCK_KEY}, hashtext(wanted) & 255);
    DELETE FROM ${s.table(ROUTES)} WHERE composite_id = wanted;
    ${insertRoutes(
      s,
      `SELECT c.composite_id, c.od_id, c.path
       FROM (${candidates(s, `p.${s.compositeId} = wanted`)}) c
       WHERE c.path IS NOT NULL
       ORDER BY c.id DESC LIMIT 1`,
    )};
  END
  $fn$;`;
  const products = syncFunction(
    s,
    s.products,
    `IF TG_OP = 'UPDATE' THEN
      IF OLD.${s.compositeId} IS NOT DISTINCT FROM NEW.${s.compositeId}
        AND OLD.${s.odId} IS NOT DISTINCT FROM NEW.${s.odId}
        AND OLD.${s.locale} IS NOT DISTINCT FROM NEW.${s.locale}
        AND (OLD.${s.publishedAt} IS NULL) = (NEW.${s.publishedAt} IS NULL) THEN
        RETURN NULL;
      END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      IF OLD.${s.publishedAt} IS NOT NULL THEN
        PERFORM ${refresh}(OLD.${s.compositeId});
      END IF;
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.${s.publishedAt} IS NOT NULL THEN
        PERFORM ${refresh}(NEW.${s.compositeId});
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.${s.publishedAt} IS NOT NULL
        AND (OLD.${s.publishedAt} IS NULL OR OLD.${s.compositeId} IS DISTINCT FROM NEW.${s.compositeId}) THEN
        PERFORM ${refresh}(NEW.${s.compositeId});
      END IF;
    END IF;`,
  );
  const links = s.relations.map((r) =>
    syncFunction(
      s,
      r.link,
      `IF TG_OP = 'UPDATE' THEN
        IF OLD.${r.linkProduct} IS NOT DISTINCT FROM NEW.${r.linkProduct}
          AND OLD.${r.linkTarget} IS NOT DISTINCT FROM NEW.${r.linkTarget} THEN
          RETURN NULL;
        END IF;
      END IF;
      IF TG_OP <> 'INSERT' THEN
        PERFORM ${refresh}(p.${s.compositeId}) FROM ${s.table(s.products)} p
        WHERE p.id = OLD.${r.linkProduct} AND ${ukPublished};
      END IF;
      IF TG_OP <> 'DELETE' THEN
        PERFORM ${refresh}(p.${s.compositeId}) FROM ${s.table(s.products)} p
        WHERE p.id = NEW.${r.linkProduct} AND ${ukPublished};
      END IF;`,
    ),
  );
  // Deleted targets drop their links by cascade, which the link triggers handle.
  const targets = s.relations.map((r) =>
    syncFunction(
      s,
      r.target,
      `IF OLD.${r.value} IS NOT DISTINCT FROM NEW.${r.value}
        AND (OLD.${r.published} IS NULL) = (NEW.${r.published} IS NULL) THEN
        RETURN NULL;
      END IF;
      FOR wanted IN
        SELECT DISTINCT p.${s.compositeId} FROM ${s.table(r.link)} l
        JOIN ${s.table(s.products)} p ON p.id = l.${r.linkProduct}
        WHERE l.${r.linkTarget} = OLD.id AND ${ukPublished}
        ORDER BY 1
      LOOP
        PERFORM ${refresh}(wanted);
      END LOOP;`,
      "DECLARE wanted text;",
    ),
  );
  return [refreshFunction, products, ...links, ...targets].join("\n");
};

const syncedTables = (s) => [
  [s.products, "INSERT OR UPDATE OR DELETE"],
  ...s.relations.map((r) => [r.link, "INSERT OR UPDATE OR DELETE"]),
  ...s.relations.map((r) => [r.target, "UPDATE"]),
];

const collationOf = async (trx, table, column) => {
  const { rows } = await trx.raw(
    `SELECT c.collname AS name, n.nspname AS schema
     FROM pg_attribute a
     JOIN pg_collation c ON c.oid = a.attcollation
     JOIN pg_namespace n ON n.oid = c.collnamespace
     WHERE a.attrelid = to_regclass(?) AND a.attname = ? AND NOT a.attisdropped`,
    [table, column],
  );
  if (!rows[0]) return undefined;
  return rows[0].name === "default" ? "" : `COLLATE ${q(rows[0].schema)}.${q(rows[0].name)}`;
};

const install = async (strapi, trx) => {
  const s = sourceOf(strapi);
  await trx.raw("SET LOCAL lock_timeout = '10s'");
  const tables = [s.products, ...s.relations.flatMap((r) => [r.link, r.target])];
  // Writers wait while the triggers are checked and the table rebuilt, so no change is missed.
  await trx.raw(`LOCK TABLE ${tables.map(s.table).join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
  await trx.raw(
    `CREATE TABLE IF NOT EXISTS ${s.table(STATE)} (
      id smallint PRIMARY KEY, version integer NOT NULL, built_at timestamptz NOT NULL
    )`,
  );
  const { rows: states } = await trx.raw(`SELECT version FROM ${s.table(STATE)} WHERE id = 1`);
  const current = states[0]?.version === VERSION;
  // The routes sort composite IDs exactly as the product column does.
  const collation = await collationOf(trx, s.table(s.products), s.compositeColumn);
  if (!current || (await collationOf(trx, s.table(ROUTES), "composite_id")) !== collation) {
    await trx.raw(`DROP TABLE IF EXISTS ${s.table(ROUTES)}`);
  }
  await trx.raw(
    `CREATE TABLE IF NOT EXISTS ${s.table(ROUTES)} (
      locale text NOT NULL,
      composite_id text ${collation} NOT NULL,
      od_id integer,
      path text[] NOT NULL
    )`,
  );
  await trx.raw(
    `CREATE UNIQUE INDEX IF NOT EXISTS ${q(`${ROUTES}_exact`)} ON ${s.table(ROUTES)} (locale, composite_id)`,
  );
  await trx.raw(
    `CREATE INDEX IF NOT EXISTS ${q(`${ROUTES}_number`)}
     ON ${s.table(ROUTES)} (locale, od_id, composite_id DESC) WHERE od_id IS NOT NULL`,
  );
  await trx.raw(functionsSql(s));
  const { rows: present } = await trx.raw(
    `SELECT c.relname FROM pg_trigger t
     JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE t.tgname = ? AND n.nspname = ? AND NOT t.tgisinternal`,
    [SYNC, s.schema],
  );
  const installed = new Set(present.map((row) => row.relname));
  for (const [table, events] of syncedTables(s)) {
    if (current && installed.has(table)) continue;
    await trx.raw(`DROP TRIGGER IF EXISTS ${q(SYNC)} ON ${s.table(table)}`);
    await trx.raw(
      `CREATE TRIGGER ${q(SYNC)} AFTER ${events} ON ${s.table(table)}
       FOR EACH ROW EXECUTE PROCEDURE ${s.table(`${SYNC}_${table}`)}()`,
    );
  }
  await trx.raw(rebuildSql(s));
  await trx.raw(
    `INSERT INTO ${s.table(STATE)} (id, version, built_at) VALUES (1, ?, now())
     ON CONFLICT (id) DO UPDATE SET version = excluded.version, built_at = excluded.built_at`,
    [VERSION],
  );
};

/**
 * Creates or repairs the route table and the triggers that keep it in step with catalog writes, then
 * rebuilds it. Runs at each boot; on failure the previous routes stay in place.
 */
const installProductRoutes = async (strapi) => {
  if (!isPostgres(strapi)) return false;
  try {
    await strapi.db.transaction(({ trx }) => install(strapi, trx));
    return true;
  } catch (error) {
    // Query errors start with the SQL text, which adds nothing for an operator.
    strapi.log.error(
      `Product routes were not rebuilt: ${String(error.message).split(" - ").at(-1)}`,
    );
    return false;
  }
};

// OFFSET 0 keeps each route read once instead of once per selected field.
const lookupSql = (s) => `
  SELECT lookup.version,
    (lookup.exact).composite_id AS exact_id, (lookup.exact).od_id AS exact_number,
    (lookup.exact).path AS exact_path,
    (lookup.owner).composite_id AS owner_id, (lookup.owner).od_id AS owner_number,
    (lookup.owner).path AS owner_path
  FROM (
    SELECT (SELECT st.version FROM ${s.table(STATE)} st WHERE st.id = 1) AS version,
      (SELECT e FROM ${s.table(ROUTES)} e WHERE e.locale = ? AND e.composite_id = ?) AS exact,
      (SELECT n FROM ${s.table(ROUTES)} n WHERE n.locale = ? AND n.od_id = ?
       ORDER BY n.composite_id DESC LIMIT 1) AS owner
    OFFSET 0
  ) lookup`;

const route = (compositeId, number, path) =>
  compositeId === null ? null : { compositeId, number, path };

/**
 * Both identities of a URL segment in one locale, read from one snapshot: the product with exactly
 * that composite ID, and the last composite ID in column order whose UK number is the segment's.
 * `null` is a verified absence; a missing or outdated route table throws.
 */
const findProductRoute = async (strapi, { locale, compositeId }) => {
  const number = productNumber(compositeId);
  if (number === undefined || typeof locale !== "string") return { exact: null, byNumber: null };
  if (!isPostgres(strapi)) throw new Error("Product routes need PostgreSQL");
  const s = sourceOf(strapi);
  const { rows } = await strapi.db.transaction(({ trx }) =>
    trx.raw(lookupSql(s), [locale, compositeId, locale, number]),
  );
  const [row] = rows;
  if (row?.version !== VERSION) throw new Error("Product routes are not ready");
  return {
    exact: route(row.exact_id, row.exact_number, row.exact_path),
    byNumber: route(row.owner_id, row.owner_number, row.owner_path),
  };
};

const registerProductRouteQuery = (strapi) => {
  strapi
    .plugin("graphql")
    .service("extension")
    .use(({ nexus }) => ({
      types: [
        nexus.objectType({
          name: "ProductRoute",
          definition(t) {
            t.nonNull.string("compositeId");
            t.int("number");
            t.nonNull.list.nonNull.string("path");
          },
        }),
        nexus.objectType({
          name: "ProductRouteLookup",
          definition(t) {
            t.field("exact", { type: "ProductRoute" });
            t.field("byNumber", { type: "ProductRoute" });
          },
        }),
        nexus.extendType({
          type: "Query",
          definition(t) {
            t.nonNull.field("productRoute", {
              type: "ProductRouteLookup",
              args: {
                locale: nexus.nonNull(nexus.arg({ type: "I18NLocaleCode" })),
                compositeId: nexus.nonNull(nexus.stringArg()),
              },
              resolve: (_, args) => findProductRoute(strapi, args),
            });
          },
        }),
      ],
      resolversConfig: {
        "Query.productRoute": { auth: { scope: ["api::product.product.find"] } },
      },
    }));
};

module.exports = {
  ROUTES,
  STATE,
  SYNC,
  VERSION,
  findProductRoute,
  installProductRoutes,
  productNumber,
  registerProductRouteQuery,
};
