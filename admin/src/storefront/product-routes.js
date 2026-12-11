"use strict";

const { ApplicationError } = require("@strapi/utils").errors;
const { busyError } = require("../api/product/utils/stock");

const PRODUCT_UID = "api::product.product";
const ROUTES = "storefront_product_routes";
const STATE = "storefront_product_route_state";
const QUEUE = "storefront_product_route_queue";
const SYNC = "storefront_product_route_sync";
const FLUSH = "storefront_product_route_flush";
const MARK = "storefront_product_route_mark";
const VERSION = 2;
const LOCK_KEY = 815_200_404;
const ROUTE_LOCK_TIMEOUT = "2s";
// lock_not_available, serialization_failure, deadlock_detected
const RETRYABLE_CODES = new Set(["55P03", "40001", "40P01"]);
const ROUTE_LOCK_SLOTS = 5;
const SLOT_TRIES = 20;
const PATH_LOCALE = "uk";
const MAX_NUMBER = 2 ** 31 - 1;
const MAX_SEGMENT_LENGTH = 200;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];
const READ_SCOPES = [
  "api::product.product.find",
  "api::category.category.find",
  "api::brand.brand.find",
  "api::type.type.find",
];
const TYPED_CATEGORIES = ["accessory", "coal", "bong", "pod"];
const BRAND_CATEGORIES = ["hookah", "tobacco"];
const PATH_RELATIONS = [
  ["category", "name"],
  ["brand", "slug"],
  ["type", "slugType"],
];
// Queue entries: one marker per transaction, then changed composite IDs, taxonomy rows and
// relinked product rows.
const MARKER = 0;
const COMPOSITE = 1;
const targetKind = (index) => 2 + index;
const RELINKED = targetKind(PATH_RELATIONS.length);

const isPostgres = (strapi) => strapi.db.dialect.client === "postgres";

const productNumber = (compositeId) => {
  if (typeof compositeId !== "string" || compositeId.length > MAX_SEGMENT_LENGTH) return;
  const digits = /^(\d{1,10})(?:-|$)/.exec(compositeId)?.[1];
  const number = Number(digits);
  return digits && number > 0 && number <= MAX_NUMBER ? number : undefined;
};

const q = (name) => `"${String(name).replace(/"/g, '""')}"`;
const literal = (value) => `'${String(value).replace(/'/g, "''")}'`;

const metadataOf = (strapi) => {
  const product = strapi.db.metadata.get(PRODUCT_UID);
  const column = (name) => product.attributes[name].columnName;
  return {
    products: product.tableName,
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
        linkProduct: joinTable.joinColumn.name,
        linkTarget: joinTable.inverseJoinColumn.name,
        target: meta.tableName,
        value: meta.attributes[field].columnName,
        published: meta.attributes.publishedAt.columnName,
      };
    }),
  };
};

const sourceOf = (strapi, collation = "") => {
  const m = metadataOf(strapi);
  const schema = strapi.db.getSchemaName() || "public";
  return {
    schema,
    collation,
    table: (name) => `${q(schema)}.${q(name)}`,
    products: m.products,
    compositeId: q(m.compositeId),
    odId: q(m.odId),
    locale: q(m.locale),
    publishedAt: q(m.publishedAt),
    relations: m.relations.map((r) => ({
      ...r,
      linkProduct: q(r.linkProduct),
      linkTarget: q(r.linkTarget),
      value: q(r.value),
      published: q(r.published),
    })),
  };
};

// The rules of the storefront's getProductPath, applied to published UK rows.
const candidates = (s, where) => `
  SELECT p.id, p.${s.compositeId} AS composite_id, p.${s.odId} AS od_id,
    CASE
      WHEN nullif(p.${s.compositeId}, '') IS NULL OR nullif(brand.value, '') IS NULL THEN NULL
      WHEN category.value IN (${TYPED_CATEGORIES.map(literal).join(", ")})
        AND nullif(type.value, '') IS NOT NULL
        THEN ARRAY[category.value, type.value, brand.value, p.${s.compositeId}]::text[]
      WHEN category.value IN (${BRAND_CATEGORIES.map(literal).join(", ")})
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
const routesOf = (s, where) => `
  SELECT member.locale, winner.composite_id, winner.od_id, winner.path
  FROM (
    SELECT DISTINCT ON (c.composite_id) c.composite_id, c.od_id, c.path
    FROM (${candidates(s, where)}) c
    WHERE c.path IS NOT NULL
    ORDER BY c.composite_id, c.id DESC
  ) winner
  CROSS JOIN LATERAL (
    SELECT DISTINCT r.${s.locale} AS locale FROM ${s.table(s.products)} r
    WHERE r.${s.compositeId} = winner.composite_id
      AND r.${s.publishedAt} IS NOT NULL AND r.${s.locale} IS NOT NULL
  ) member`;

// Rewrites only the routes that differ from the catalog, all of them or those of the given composite IDs.
const syncSql = (s, composites) => {
  const fresh = routesOf(s, composites ? `p.${s.compositeId} IN (${composites})` : "true");
  return `
  DELETE FROM ${s.table(ROUTES)} r
  WHERE ${composites ? `r.composite_id IN (${composites}) AND` : ""} NOT EXISTS (
    SELECT 1 FROM (${fresh}) f
    WHERE f.composite_id = r.composite_id AND f.locale = r.locale
      AND f.od_id IS NOT DISTINCT FROM r.od_id AND f.path = r.path
  );
  INSERT INTO ${s.table(ROUTES)} (locale, composite_id, od_id, path)
  SELECT f.locale, f.composite_id, f.od_id, f.path FROM (${fresh}) f
  WHERE NOT EXISTS (
    SELECT 1 FROM ${s.table(ROUTES)} r WHERE r.composite_id = f.composite_id AND r.locale = f.locale
  );`;
};

const triggerFunction = (s, name, body, settings = "") => `
  CREATE OR REPLACE FUNCTION ${s.table(name)}() RETURNS trigger LANGUAGE plpgsql ${settings} AS $fn$
  BEGIN
    ${body}
    RETURN NULL;
  END
  $fn$;`;

const functionsSql = (s) => {
  const queue = s.table(QUEUE);
  const mark = s.table(MARK);
  const productTable = s.table(s.products);
  const ukPublished = `p.${s.locale} = '${PATH_LOCALE}' AND p.${s.publishedAt} IS NOT NULL`;
  const dirty = `SELECT d.ref ${s.collation} FROM ${queue} d WHERE d.tx = NEW.tx AND d.kind = ${COMPOSITE}`;
  const relinked = `SELECT d.ref::integer FROM ${queue} d WHERE d.tx = NEW.tx AND d.kind = ${RELINKED}`;
  const catalogTables = [s.products, ...s.relations.flatMap((r) => [r.link, r.target])]
    .map((name) => s.table(name))
    .join(", ");
  // Writers only record what they changed; the routes are recomputed at commit (see flush).
  const markFunction = `
  CREATE OR REPLACE FUNCTION ${mark}(kind integer, ref text) RETURNS void LANGUAGE plpgsql AS $fn$
  BEGIN
    IF ref IS NULL OR to_regclass(${literal(queue)}) IS NULL THEN
      RETURN;
    END IF;
    INSERT INTO ${queue} (tx, kind, ref)
    VALUES (txid_current(), ${MARKER}, ''), (txid_current(), kind, ref)
    ON CONFLICT DO NOTHING;
  END
  $fn$;`;
  const products = triggerFunction(
    s,
    `${SYNC}_${s.products}`,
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
        PERFORM ${mark}(${COMPOSITE}, OLD.${s.compositeId});
      END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      IF NEW.${s.publishedAt} IS NOT NULL THEN
        PERFORM ${mark}(${COMPOSITE}, NEW.${s.compositeId});
      END IF;
    END IF;`,
  );
  // The product row is read at commit: in the writer's snapshot it may not be published yet.
  const links = s.relations.map((r) =>
    triggerFunction(
      s,
      `${SYNC}_${r.link}`,
      `IF TG_OP = 'UPDATE' THEN
        IF OLD.${r.linkProduct} IS NOT DISTINCT FROM NEW.${r.linkProduct}
          AND OLD.${r.linkTarget} IS NOT DISTINCT FROM NEW.${r.linkTarget} THEN
          RETURN NULL;
        END IF;
      END IF;
      IF TG_OP <> 'INSERT' THEN
        PERFORM ${mark}(${RELINKED}, OLD.${r.linkProduct}::text);
      END IF;
      IF TG_OP <> 'DELETE' THEN
        PERFORM ${mark}(${RELINKED}, NEW.${r.linkProduct}::text);
      END IF;`,
    ),
  );
  // Deleted taxonomy rows drop their links by cascade, which the link triggers record.
  const targets = s.relations.map((r, index) =>
    triggerFunction(
      s,
      `${SYNC}_${r.target}`,
      `IF OLD.${r.value} IS NOT DISTINCT FROM NEW.${r.value}
        AND (OLD.${r.published} IS NULL) = (NEW.${r.published} IS NULL) THEN
        RETURN NULL;
      END IF;
      IF OLD.${r.published} IS NOT NULL OR NEW.${r.published} IS NOT NULL THEN
        PERFORM ${mark}(${targetKind(index)}, OLD.id::text);
      END IF;`,
    ),
  );
  // Runs once per writing transaction, at commit. Writers take turns at the route lock, so each one
  // reads what the previous ones committed, its own changes included.
  const flush = triggerFunction(
    s,
    FLUSH,
    `IF NOT EXISTS (
      SELECT 1 FROM ${queue} d WHERE d.tx = NEW.tx AND d.kind NOT IN (${MARKER}, ${RELINKED})
    ) AND NOT EXISTS (
      SELECT 1 FROM ${productTable} p WHERE p.id IN (${relinked}) AND ${ukPublished}
    ) THEN
      -- Rows locked here stay unpublished until this commit is visible, so relinking them changes
      -- no route.
      IF (
        SELECT count(*) FROM (
          SELECT 1 FROM ${productTable} p
          WHERE p.id IN (${relinked})
            AND (p.${s.locale} IS DISTINCT FROM '${PATH_LOCALE}' OR p.${s.publishedAt} IS NULL)
          FOR SHARE SKIP LOCKED
        ) locked
      ) = (SELECT count(*) FROM ${productTable} p WHERE p.id IN (${relinked})) THEN
        DELETE FROM ${queue} WHERE tx = NEW.tx;
        RETURN NULL;
      END IF;
    END IF;
    -- At most ${ROUTE_LOCK_SLOTS} commits wait for or hold the route lock.
    FOR attempt IN 1..${SLOT_TRIES} LOOP
      EXIT WHEN EXISTS (
        SELECT 1 FROM generate_series(1, ${ROUTE_LOCK_SLOTS}) slot
        WHERE pg_try_advisory_xact_lock(${LOCK_KEY}, slot)
      );
      IF attempt = ${SLOT_TRIES} THEN
        RAISE EXCEPTION 'Too many catalog commits are waiting to update product routes'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(0.01);
    END LOOP;
    -- No table lock is awaited while the route lock is held.
    LOCK TABLE ${catalogTables} IN ACCESS SHARE MODE;
    PERFORM pg_advisory_xact_lock(${LOCK_KEY}, 0);
    IF to_regclass(${literal(s.table(ROUTES))}) IS NOT NULL
      AND to_regclass(${literal(s.table(STATE))}) IS NOT NULL THEN
      INSERT INTO ${queue} (tx, kind, ref)
      SELECT NEW.tx, ${COMPOSITE}, p.${s.compositeId}
      FROM ${queue} d JOIN ${productTable} p ON p.id = d.ref::integer
      WHERE d.tx = NEW.tx AND d.kind = ${RELINKED}
        AND ${ukPublished} AND p.${s.compositeId} IS NOT NULL
      ON CONFLICT DO NOTHING;
      ${s.relations
        .map(
          (r, index) => `INSERT INTO ${queue} (tx, kind, ref)
      SELECT NEW.tx, ${COMPOSITE}, p.${s.compositeId}
      FROM ${queue} d
      JOIN ${s.table(r.link)} l ON l.${r.linkTarget} = d.ref::integer
      JOIN ${productTable} p ON p.id = l.${r.linkProduct}
      WHERE d.tx = NEW.tx AND d.kind = ${targetKind(index)}
        AND ${ukPublished} AND p.${s.compositeId} IS NOT NULL
      ON CONFLICT DO NOTHING;`,
        )
        .join("\n      ")}
      ${syncSql(s, dirty)}
      -- A snapshot-isolation writer cannot see later commits; this rejects its COMMIT instead.
      UPDATE ${s.table(STATE)} SET version = version WHERE id = 1;
    END IF;
    DELETE FROM ${queue} WHERE tx = NEW.tx;`,
    `SET lock_timeout = '${ROUTE_LOCK_TIMEOUT}'`,
  );
  return [markFunction, products, ...links, ...targets, flush].join("\n");
};

// [table, events, pg_trigger.tgtype]: ROW = 1, INSERT = 4, DELETE = 8, UPDATE = 16.
const syncedTables = (s) => [
  [s.products, "INSERT OR UPDATE OR DELETE", 29],
  ...s.relations.map((r) => [r.link, "INSERT OR UPDATE OR DELETE", 29]),
  ...s.relations.map((r) => [r.target, "UPDATE", 17]),
];

const collationOf = async (db, table, column) => {
  const { rows } = await db.raw(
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

// Tables whose trigger is missing, disabled or calls another function.
const staleTriggers = async (db, s, wanted) => {
  const { rows } = await db.raw(
    `SELECT c.relname AS table, t.tgtype AS type, t.tgenabled AS enabled, t.tgfoid::regproc::text AS fn,
       t.tgconstraint <> 0 AS deferred
     FROM pg_trigger t
     JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE t.tgname IN (?, ?) AND n.nspname = ? AND NOT t.tgisinternal`,
    [SYNC, FLUSH, s.schema],
  );
  const found = new Map(rows.map((row) => [row.table, row]));
  return wanted.filter(([table, , type, fn, deferred = false]) => {
    const row = found.get(table);
    return (
      !row ||
      row.type !== type ||
      !["O", "A"].includes(row.enabled) ||
      row.fn.replace(/"/g, "").split(".").at(-1) !== fn ||
      row.deferred !== deferred
    );
  });
};

const exists = async (db, s, name) =>
  (await db.raw("SELECT to_regclass(?) IS NOT NULL AS found", [s.table(name)])).rows[0].found;

const createRoutes = async (trx, s) => {
  await trx.raw(
    `CREATE TABLE ${s.table(ROUTES)} (
      locale text NOT NULL,
      composite_id text ${s.collation} NOT NULL,
      od_id integer,
      path text[] NOT NULL
    )`,
  );
  // composite_id first: the maintenance and the exact lookup both use it.
  await trx.raw(
    `CREATE UNIQUE INDEX ${q(`${ROUTES}_exact`)} ON ${s.table(ROUTES)} (composite_id, locale)`,
  );
  await trx.raw(
    `CREATE INDEX ${q(`${ROUTES}_number`)}
     ON ${s.table(ROUTES)} (locale, od_id, composite_id DESC) WHERE od_id IS NOT NULL`,
  );
};

// Our tables and functions; no lock on a catalog table.
const installObjects = async (db, s) =>
  db.transaction(async (trx) => {
    await trx.raw("SET LOCAL lock_timeout = '1s'");
    await trx.raw(
      `CREATE TABLE IF NOT EXISTS ${s.table(STATE)} (
        id smallint PRIMARY KEY, version integer NOT NULL, built_at timestamptz NOT NULL
      )`,
    );
    await trx.raw(
      `CREATE UNLOGGED TABLE IF NOT EXISTS ${s.table(QUEUE)} (
        tx bigint NOT NULL, kind smallint NOT NULL, ref text NOT NULL, PRIMARY KEY (tx, kind, ref)
      )`,
    );
    if (!(await exists(trx, s, ROUTES))) await createRoutes(trx, s);
    await trx.raw(functionsSql(s));
    await trx.raw(`DROP FUNCTION IF EXISTS ${s.table("storefront_product_route_refresh")}(text)`);
    const flush = [QUEUE, "", 5, FLUSH, true];
    if ((await staleTriggers(trx, s, [flush])).length) {
      await trx.raw(`LOCK TABLE ${s.table(QUEUE)} IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
      await trx.raw(`DROP TRIGGER IF EXISTS ${q(FLUSH)} ON ${s.table(QUEUE)}`);
      await trx.raw(
        `CREATE CONSTRAINT TRIGGER ${q(FLUSH)} AFTER INSERT ON ${s.table(QUEUE)}
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind = ${MARKER})
         EXECUTE PROCEDURE ${s.table(FLUSH)}()`,
      );
    }
  });

// A trigger needs a brief lock that writers wait behind, so it is only taken when free.
const installTriggers = async (db, s) => {
  const wanted = syncedTables(s).map(([table, events, type]) => [
    table,
    events,
    type,
    `${SYNC}_${table}`,
  ]);
  for (const [table, events] of await staleTriggers(db, s, wanted)) {
    await db.transaction(async (trx) => {
      await trx.raw(`LOCK TABLE ${s.table(table)} IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
      // Unlike DROP TRIGGER, replacing needs no lock that readers wait behind.
      await trx.raw(
        `CREATE OR REPLACE TRIGGER ${q(SYNC)} AFTER ${events} ON ${s.table(table)}
         FOR EACH ROW EXECUTE PROCEDURE ${s.table(`${SYNC}_${table}`)}()`,
      );
    });
  }
};

const builtByThisVersion = async (db, s) => {
  const { rows: states } = await db.raw(`SELECT version FROM ${s.table(STATE)} WHERE id = 1`);
  return (
    states[0]?.version === VERSION &&
    (await collationOf(db, s.table(ROUTES), "composite_id")) === s.collation &&
    (await exists(db, s, `${ROUTES}_exact`)) &&
    (await exists(db, s, `${ROUTES}_number`))
  );
};

// Every commit updates the routes with the catalog, so one snapshot of both shows any drift.
const drifted = async (db, s) =>
  (
    await db.raw(
      `SELECT EXISTS (
        SELECT 1 FROM (${routesOf(s, "true")}) f
        FULL JOIN ${s.table(ROUTES)} r ON r.composite_id = f.composite_id AND r.locale = f.locale
        WHERE f.composite_id IS NULL OR r.composite_id IS NULL
          OR f.od_id IS DISTINCT FROM r.od_id OR f.path IS DISTINCT FROM r.path
      ) AS drifted`,
    )
  ).rows[0].drifted;

// With every trigger in place, rewrites the routes that differ from the catalog. Writers' commits
// wait for a rewrite as for each other, and readers keep the previous routes until it commits.
const installRoutes = async (db, s) => {
  if ((await builtByThisVersion(db, s)) && !(await drifted(db, s))) return;
  await db.transaction(async (trx) => {
    await trx.raw("SET LOCAL lock_timeout = '2s'");
    await trx.raw("SET LOCAL statement_timeout = '30s'");
    await trx.raw("SELECT pg_advisory_xact_lock(?, 0)", [LOCK_KEY]);
    if (!(await builtByThisVersion(trx, s))) {
      await trx.raw(`DROP TABLE IF EXISTS ${s.table(ROUTES)}`);
      await createRoutes(trx, s);
    }
    await trx.raw(syncSql(s));
    // Entries of transactions that ended without a commit-time flush.
    await trx.raw(
      `DELETE FROM ${s.table(QUEUE)} WHERE tx < txid_snapshot_xmin(txid_current_snapshot())`,
    );
    await trx.raw(
      `INSERT INTO ${s.table(STATE)} (id, version, built_at) VALUES (1, ?, now())
       ON CONFLICT (id) DO UPDATE SET version = excluded.version, built_at = excluded.built_at`,
      [VERSION],
    );
  });
};

const install = async (strapi) => {
  const db = strapi.db.connection;
  const m = metadataOf(strapi);
  const s0 = sourceOf(strapi);
  // Routes order composite IDs exactly as the product column does.
  const collation = await collationOf(db, s0.table(m.products), m.compositeId);
  if (collation === undefined) throw new Error("the product table is missing");
  const s = sourceOf(strapi, collation);
  await installObjects(db, s);
  await installTriggers(db, s);
  await installRoutes(db, s);
};

// Query errors start with the SQL text, which adds nothing for an operator.
const reason = (error) =>
  String(error?.message ?? error)
    .split(" - ")
    .at(-1);

// One attempt to create or repair the route table and its triggers, then to correct routes that
// differ from the catalog. A failure keeps the previous routes.
const installProductRoutes = async (strapi) => {
  if (!isPostgres(strapi)) return true;
  try {
    await install(strapi);
    return true;
  } catch (error) {
    strapi.log.error(`Product routes were not rebuilt: ${reason(error)}`);
    return false;
  }
};

const uncheckedCommits = (reason) =>
  new Error(`Failed route updates could be reported as saved: ${reason}`);

// knex resolves commit() when the database rejects COMMIT; rethrow the route update's error.
const rejectFailedRouteCommits = async (strapi) => {
  const { db } = strapi;
  const start = db.startTransaction;
  if (typeof start !== "function") {
    throw uncheckedCommits("Strapi has no db.startTransaction");
  }
  const checked = new WeakSet();
  db.startTransaction = async function startTransaction(...args) {
    const trx = await start.apply(this, args);
    if (typeof trx.executionPromise?.then !== "function") {
      await trx.rollback();
      throw uncheckedCommits("knex transactions have no executionPromise");
    }
    const commit = trx.commit;
    trx.commit = async (...values) => {
      const result = await commit(...values);
      await trx.executionPromise.catch((error) => {
        if (!String(error?.where ?? "").includes(`${FLUSH}()`)) return;
        throw RETRYABLE_CODES.has(error.code)
          ? Object.assign(busyError(), { cause: error })
          : error;
      });
      return result;
    };
    checked.add(trx);
    return trx;
  };
  let started;
  await db.transaction(({ trx }) => {
    started = trx;
  });
  if (!checked.has(started)) {
    throw uncheckedCommits("Strapi transactions do not start through db.startTransaction");
  }
};

const analyzeTablesWithoutStatistics = async (strapi) => {
  const s = sourceOf(strapi);
  const tables = [s.products, ...s.relations.flatMap((r) => [r.link, r.target]), ROUTES];
  const db = strapi.db.connection;
  try {
    const { rows } = await db.raw(
      `SELECT relname AS name FROM pg_stat_user_tables
       WHERE schemaname = ? AND relname = ANY(?)
         AND last_analyze IS NULL AND last_autoanalyze IS NULL
       ORDER BY relname`,
      [s.schema, tables],
    );
    if (!rows.length) return;
    await db.transaction(async (trx) => {
      await trx.raw("SET LOCAL lock_timeout = '2s'");
      await trx.raw(`ANALYZE ${rows.map(({ name }) => s.table(name)).join(", ")}`);
    });
  } catch (error) {
    strapi.log.warn(`Product route tables were not analysed: ${reason(error)}`);
  }
};

const keepers = new WeakMap();

/** Installs at boot and, while that fails (for instance behind a long catalog edit), retries. */
const startProductRoutes = async (strapi) => {
  if (!isPostgres(strapi)) return;
  await rejectFailedRouteCommits(strapi);
  await analyzeTablesWithoutStatistics(strapi);
  const keeper = { stopped: false, timer: undefined, failures: 0 };
  keepers.set(strapi, keeper);
  const attempt = async () => {
    keeper.timer = undefined;
    if (keeper.stopped || (await installProductRoutes(strapi)) || keeper.stopped) return;
    const delay = RETRY_MS[Math.min(keeper.failures++, RETRY_MS.length - 1)];
    keeper.timer = setTimeout(attempt, delay);
    keeper.timer.unref?.();
  };
  await attempt();
};

const stopProductRoutes = (strapi) => {
  const keeper = keepers.get(strapi);
  if (!keeper) return;
  keeper.stopped = true;
  clearTimeout(keeper.timer);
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

// Unlike a failed read, this tells the caller that no complete route table exists yet.
const notReady = () => new ApplicationError("Product routes are not ready");

const routeTable = async (strapi, locale, compositeId, number) => {
  const s = sourceOf(strapi);
  const { rows } = await strapi.db
    .transaction(({ trx }) => trx.raw(lookupSql(s), [locale, compositeId, locale, number]))
    .catch((error) => {
      throw error?.code === "42P01" ? notReady() : error;
    });
  const [row] = rows;
  if (row?.version !== VERSION) throw notReady();
  return {
    exact: route(row.exact_id, row.exact_number, row.exact_path),
    byNumber: route(row.owner_id, row.owner_number, row.owner_path),
  };
};

const pathOf = ({ compositeId, category, brand, type }) => {
  if (!compositeId || !brand) return null;
  if (TYPED_CATEGORIES.includes(category) && type) return [category, type, brand, compositeId];
  if (BRAND_CATEGORIES.includes(category)) return [category, brand, compositeId];
  return null;
};

// Other databases read the catalog itself: the segment's composite ID and every composite ID that
// has a published UK row with its number, in one transaction.
const catalogRoute = async (strapi, locale, compositeId, number) => {
  const m = metadataOf(strapi);
  const published = (query, wanted = PATH_LOCALE) =>
    query.where(`p.${m.locale}`, wanted).whereNotNull(`p.${m.publishedAt}`);
  return strapi.db.transaction(async ({ trx }) => {
    const knex = strapi.db.connection;
    const ids = (
      await published(trx({ p: m.products }))
        .distinct({ id: `p.${m.compositeId}` })
        .where((where) =>
          where.where(`p.${m.compositeId}`, compositeId).orWhere(`p.${m.odId}`, number),
        )
        .orderBy(`p.${m.compositeId}`, "desc")
    ).map((row) => row.id);
    if (!ids.length) return { exact: null, byNumber: null };
    const values = m.relations.map((r) =>
      knex({ l: r.link })
        .join({ t: r.target }, "t.id", `l.${r.linkTarget}`)
        .where(`l.${r.linkProduct}`, knex.ref("p.id"))
        .whereNotNull(`t.${r.published}`)
        .orderBy("l.id")
        .limit(1)
        .select(`t.${r.value}`)
        .as(r.name),
    );
    const rows = await published(trx({ p: m.products }))
      .select("p.id", { compositeId: `p.${m.compositeId}` }, { odId: `p.${m.odId}` }, ...values)
      .whereIn(`p.${m.compositeId}`, ids)
      .orderBy("p.id", "desc");
    const winners = new Map();
    for (const row of rows) {
      const path = winners.has(row.compositeId) ? null : pathOf(row);
      if (path) winners.set(row.compositeId, route(row.compositeId, row.odId ?? null, path));
    }
    const members = new Set(
      (
        await published(trx({ p: m.products }), locale)
          .distinct({ id: `p.${m.compositeId}` })
          .whereIn(`p.${m.compositeId}`, [...winners.keys()])
      ).map((row) => row.id),
    );
    const eligible = (id) => (members.has(id) ? winners.get(id) : undefined);
    return {
      exact: eligible(compositeId) ?? null,
      byNumber: eligible(ids.find((id) => eligible(id)?.number === number)) ?? null,
    };
  });
};

// Both identities of a segment from one snapshot: its exact composite ID and the last composite ID in
// column order with its UK number. `null` is a verified absence; a missing or outdated table throws.
const findProductRoute = async (strapi, { locale, compositeId }) => {
  const number = productNumber(compositeId);
  if (number === undefined || typeof locale !== "string") return { exact: null, byNumber: null };
  return isPostgres(strapi)
    ? routeTable(strapi, locale, compositeId, number)
    : catalogRoute(strapi, locale, compositeId, number);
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
      // A path names the product's category, brand and type, as the product query did.
      resolversConfig: {
        "Query.productRoute": { auth: { scope: READ_SCOPES } },
      },
    }));
};

module.exports = {
  FLUSH,
  LOCK_KEY,
  QUEUE,
  READ_SCOPES,
  ROUTE_LOCK_SLOTS,
  ROUTES,
  STATE,
  SYNC,
  VERSION,
  findProductRoute,
  installProductRoutes,
  productNumber,
  registerProductRouteQuery,
  startProductRoutes,
  stopProductRoutes,
};
