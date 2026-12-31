import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, mock, test } from "node:test";

import { CANCELLED, CONFIRMED, ORDER_UID, PROCESSING, PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { READ_ONLY, createMcpClient, createOwner, tokenFor } from "./support/supplier-mcp.mjs";

const require = createRequire(import.meta.url);

// Nothing here may leave this machine: the supplier transport refuses and fetch reaches the local Strapi only.
const outsideRequests = [];
const transport = require("../src/net/https-get.js");
const realHttpsGet = transport.httpsGet;
transport.httpsGet = async (url) => {
  outsideRequests.push(String(url));
  throw new Error("an outside request was refused");
};
const realFetch = globalThis.fetch;
globalThis.fetch = (input, ...rest) => {
  const { hostname } = new URL(input?.url ?? input);
  if (hostname !== "127.0.0.1") {
    outsideRequests.push(hostname);
    throw new Error("an outside request was refused");
  }
  return realFetch(input, ...rest);
};

const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_OWN_STOCK_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_WATCH_UID,
} = require("../src/supplier-watch/content-types.js");
const { TRACKING, SHIPMENTS } = require("../src/order-tracking/store.js");
const { PROPOSAL } = require("../src/customer-account/types.js");

const TOOL = "prepare_supplier_order";
const READ = "plugin::content-manager.explorer.read";
const MODELS = [
  ORDER_UID,
  PRODUCT_UID,
  SUPPLIER_OWN_STOCK_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_ITEM_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
];
const HOSTS = {
  "kalyanchik-opt": "https://opt.kalyanchik.ua/",
  stormhookah: "https://www.stormhookah.com.ua/",
  "kalyanchik-retail": "https://kalyanchik.ua/uk/",
};
const HOUR = 60 * 60 * 1000;
const FULL = new Date(Date.now() - HOUR);
const SEEN = new Date(FULL.getTime() + 1000);
const CHECKED = new Date(FULL.getTime() + 2000).toISOString();
const EARLIER = new Date(FULL.getTime() - 48 * HOUR);
const PRIVATE = {
  name: "PRIVATE-NAME",
  last_name: "PRIVATE-LAST-NAME",
  phone_number: "PRIVATE-PHONE",
  address: "PRIVATE-ADDRESS",
  department: "PRIVATE-DEPARTMENT",
  street: "PRIVATE-STREET",
  promocode: "PRIVATE-PROMOCODE",
};
const PROTECTED =
  /PRIVATE-|dealerEvidence|dealerFullRunId|fullRunId|checkedCostKop|runOwner|runLeaseUntil|choiceBefore|noChoiceBefore|documentId|revision|supplierId|itemId|productKey|purchasePriceKop/;
const CUSTOMER_COLUMNS = /phone_number|last_name|address|department|street|house|apartment|promocode|refund_amount|ttn|carrier/i;
const ITEM_KEYS = ["color", "model", "name", "quantity", "sku", "url"];
const PACKING = { kalyanchik: 20, storm: 15 };
const fixture = (name) => readFileSync(new URL(`./fixtures/supplier-watch/${name}`, import.meta.url), "utf8");

let app;
let strapi;
let f;
let owner;
let readOnly;
let sequence = 0;
const { mcp, initialize, callTool } = createMcpClient(() => app.url, "procurement");

before(async () => {
  if (SKIP_REASON) return;
  app = await startStrapi({ name: "supplier_procurement", listen: true, env: { MCP_ENABLED: "true", TELEGRAM_BOT_TOKEN: "" } });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { keepCostBrands: ["Swipe"] } });
  owner = await createOwner(strapi);
  readOnly = await readToken();
});

after(async () => {
  transport.httpsGet = realHttpsGet;
  globalThis.fetch = realFetch;
  await app?.stop();
});

const readToken = (adjust, subjects = MODELS) => tokenFor(strapi, subjects, owner, adjust, READ_ONLY);

// Every answer of the tool is checked for personal data and internal fields, whatever the test is about.
const call = async (args, token = readOnly) => {
  const result = await callTool(TOOL, args, token);
  assert.doesNotMatch(JSON.stringify(result), PROTECTED);
  return result;
};

const prepared = async (args, token) => {
  const result = await call(args, token);
  assert.equal(result.isError, undefined, JSON.stringify(result).slice(0, 600));
  assert.equal(result.structuredContent.ok, true);
  return result;
};

const draftOf = async (order, packingUah = PACKING, token) => {
  const result = await prepared({ orderId: order.id, ...(packingUah ? { packingUah } : {}) }, token);
  assert.equal(result.structuredContent.orders.length, 1);
  return { result, text: result.content[0].text, order: result.structuredContent.orders[0] };
};

const createSupplier = async (adapter, fields = {}) => {
  sequence += 1;
  const supplier = await strapi.documents(SUPPLIER_UID).create({
    data: {
      name: `${adapter} ${sequence}`,
      baseUrl: HOSTS[adapter],
      adapter,
      enabled: true,
      mode: "apply",
      priority: 100,
      intervalDays: 7,
      lastFullRunAt: FULL,
      lastFullRunStatus: "ok",
      lastRunAt: FULL,
      lastRunStatus: "ok",
      ...fields,
    },
  });
  const dealerFullRunId = adapter === "kalyanchik-retail" ? null : `PRIVATE-JS-FULL-RUN-${sequence}`;
  await strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { dealerFullRunId, runOwner: "PRIVATE-JS-RUN-OWNER" } });
  return { ...supplier, dealerFullRunId };
};

const createCard = (supplier, { evidence = {}, ...fields } = {}) => {
  sequence += 1;
  const externalId = String(30000 + sequence);
  const stored = {
    externalId,
    url: `${HOSTS[supplier.adapter]}${externalId}_card/`,
    name: `Картка ${externalId}`,
    brand: "Hornet",
    model: `M-${externalId}`,
    price: 1990,
    costPrice: 130,
    inStock: true,
    options: [],
    state: "linked",
    lastSeenAt: SEEN,
    lastPageAt: SEEN,
    ...fields,
  };
  const dealerEvidence = {
    supplierDocumentId: supplier.documentId,
    adapter: supplier.adapter,
    externalId: stored.externalId,
    runAt: FULL.toISOString(),
    priceCheckedAt: CHECKED,
    checkedCostKop: Math.round(stored.costPrice * 100),
    priceScope: "variant",
    tableCheckedAt: null,
    colors: [],
    stormSku: supplier.adapter === "stormhookah" ? stored.model : null,
    choice: supplier.adapter === "kalyanchik-opt" ? false : null,
    runStatus: "ok",
    fullRunId: supplier.dealerFullRunId,
    choiceBefore: true,
    noChoiceBefore: true,
    ...evidence,
  };
  return strapi.documents(SUPPLIER_ITEM_UID).create({ data: { ...stored, supplier: supplier.documentId, dealerEvidence } });
};

const link = (product, card, supplierOption = null) =>
  strapi.documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId, supplierItem: card.documentId, supplierOption } });

const createProduct = (name, fields = {}) => {
  sequence += 1;
  return f.createProduct({ name: `${name} ${sequence}`, ...fields });
};

const lineOf = (product, price, quantity = 1, extra = {}) => ({
  compositeId: product.compositeId,
  odId: product.odId,
  name: product.name,
  price,
  discount: 0,
  quantity,
  ...extra,
});

const insertOrder = (items, row = {}) =>
  f.insertOrder({ status: CONFIRMED, status_changed_at: EARLIER, order: items, ...PRIVATE, ...row });

const hoseColors = [
  { optionId: "7", name: "Синій", colorSku: "00817-B", skuStatus: "verified" },
  { optionId: "8", name: "Червоний", colorSku: "R-0817", skuStatus: "verified" },
];
const hoseOptions = [
  { name: "Синій", id: "7" },
  { name: "Червоний", id: "8" },
];

// The control example of the specification: 900 + 500 at Kalyanchik, 800 + 700 at Storm, revenue 2 000, all confirmed.
// `changed` overrides the stored fields of a card, and `changed.<card>.evidence` those of its dealer check.
const controlExample = async (changed = {}) => {
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const hose = await createProduct("Шланг");
  const flask = await createProduct("Колба");
  const card = (supplier, name, { evidence = {}, ...fields }) =>
    createCard(supplier, { ...fields, ...changed[name], evidence: { ...evidence, ...changed[name]?.evidence } });
  const cards = {
    kHose: await card(kalyanchik, "kHose", {
      model: "H-20",
      costPrice: 900,
      options: hoseOptions,
      evidence: { tableCheckedAt: CHECKED, colors: hoseColors, choice: true },
    }),
    kFlask: await card(kalyanchik, "kFlask", { model: "KX-21", costPrice: 500 }),
    sHose: await card(storm, "sHose", { model: "ST-20", costPrice: 800 }),
    sFlask: await card(storm, "sFlask", { model: "ST-21", costPrice: 700 }),
  };
  await link(hose, cards.kHose, "Синій");
  await link(flask, cards.kFlask);
  await link(hose, cards.sHose);
  await link(flask, cards.sFlask);
  const order = await insertOrder([lineOf(hose, 1200), lineOf(flask, 800)]);
  return { kalyanchik, storm, hose, flask, cards, order };
};

const tableOf = (uid) => strapi.db.metadata.get(uid).tableName;

const queriesDuring = async (work) => {
  const queries = [];
  const listen = ({ sql }) => queries.push(sql);
  strapi.db.connection.client.on("query", listen);
  try {
    return { value: await work(), queries };
  } finally {
    strapi.db.connection.client.removeListener("query", listen);
  }
};

const refused = (result) => result?.isError === true || typeof result?.code === "number";

// Every table of the database, each as a count and a hash of its rows. The token's last use is service data
// the authentication itself writes.
const databaseTables = async () => {
  const tables = (await strapi.db.connection.raw("select table_name from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE' order by 1")).rows.map((row) => row.table_name);
  const tokens = tableOf("admin::api-token");
  const rowText = (table) => (table === tokens ? "(to_jsonb(t) - 'last_used_at' - 'updated_at')::text" : "t::text");
  const snapshot = async () => {
    const state = {};
    for (const table of tables) {
      const { rows } = await strapi.db.connection.raw(
        `select count(*)::int as count, md5(coalesce(string_agg(md5(${rowText(table)}), '' order by md5(${rowText(table)})), '')) as hash from "${table}" t`
      );
      state[table] = `${rows[0].count}:${rows[0].hash}`;
    }
    return state;
  };
  return { tables, tokens, snapshot };
};

const linesWith = (text, pattern) => text.split("\n").filter((line) => pattern.test(line));
const lossLine = (text) => linesWith(text, /не вигідний/)[0] ?? "";
const UNTRANSLATED = /перевірка \(/;

test("procurement MCP returns the same denial", { skip: SKIP_REASON }, async (t) => {
  const { order } = await controlExample();
  const missing = 1999999991;
  const withoutField = (subject, field) => (permission) =>
    permission.subject === subject
      ? { ...permission, properties: { ...permission.properties, fields: permission.properties.fields.filter((name) => name !== field) } }
      : permission;
  const limited = {
    "no supplier watch settings": await readToken(undefined, MODELS.filter((uid) => uid !== SUPPLIER_WATCH_SETTINGS_UID)),
    "no dealer evidence": await readToken(withoutField(SUPPLIER_ITEM_UID, "dealerEvidence")),
    "no full-run ID": await readToken(withoutField(SUPPLIER_UID, "dealerFullRunId")),
    "no purchase price": await readToken(withoutField(PRODUCT_UID, "purchasePrice")),
    "no stock reserve": await readToken(withoutField(ORDER_UID, "stockReserved")),
    "one locale": await readToken((permission) =>
      permission.subject === PRODUCT_UID ? { ...permission, properties: { ...permission.properties, locales: ["uk"] } } : permission
    ),
    "conditional rule": await readToken((permission) =>
      permission.subject === SUPPLIER_ITEM_UID ? { ...permission, conditions: ["admin::is-creator"] } : permission
    ),
  };
  let denial;

  await t.test("the tool is listed for a role that only reads and accepts no unknown input", async () => {
    await initialize(readOnly);
    const tools = (await mcp("tools/list", {}, readOnly)).body.result.tools;
    const tool = tools.find(({ name }) => name === TOOL);
    assert.ok(tool, "the tool is registered");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["confirmedToday", "confirmedUndated", "cursor", "orderId", "packingUah"]);
    assert.equal(tool.inputSchema.properties.packingUah.additionalProperties, false);
    assert.equal(tool.outputSchema.additionalProperties, false);
    const { order: draft } = await draftOf(order);
    assert.equal(draft.comparison.savingsKop, 8500);
  });

  for (const [label, token] of Object.entries(limited)) {
    await t.test(`${label}: an existing and an invented number get one answer`, async () => {
      const refusedExisting = await call({ orderId: order.id }, token);
      const refusedMissing = await call({ orderId: missing }, token);
      assert.deepEqual(refusedExisting, refusedMissing);
      assert.equal(refusedExisting.isError, true);
      assert.equal(refusedExisting.structuredContent.ok, false);
      assert.equal(refusedExisting.content[0].text, refusedExisting.structuredContent.message);
      assert.doesNotMatch(JSON.stringify(refusedExisting), new RegExp(`${order.id}|${missing}|Шланг|Колба|H-20|00817|\\d{3}`));
      denial ??= refusedExisting;
      assert.deepEqual(refusedExisting, denial, "every missing part gets the same denial");
      for (const args of [{ confirmedToday: true }, { confirmedUndated: true }, { orderId: order.id, packingUah: PACKING }]) {
        assert.deepEqual(await call(args, token), denial);
      }
    });
  }

  await t.test("a role without orders does not get the tool at all", async () => {
    const token = await readToken(undefined, MODELS.filter((uid) => uid !== ORDER_UID));
    await initialize(token);
    const names = (await mcp("tools/list", {}, token)).body.result.tools.map(({ name }) => name);
    assert.equal(names.includes(TOOL), false);
    const existing = await call({ orderId: order.id }, token);
    assert.deepEqual(existing, await call({ orderId: missing }, token));
    assert.ok(refused(existing));
    assert.doesNotMatch(JSON.stringify(existing), /Шланг|Колба|H-20|00817/);
  });

  await t.test("no business table is read for a refused caller", async () => {
    const tables = [ORDER_UID, PRODUCT_UID, SUPPLIER_LINK_UID, SUPPLIER_ITEM_UID, SUPPLIER_UID].map(tableOf);
    const { value, queries } = await queriesDuring(() => call({ orderId: order.id }, limited["no stock reserve"]));
    assert.deepEqual(value, denial);
    assert.deepEqual(queries.filter((sql) => tables.some((table) => sql.includes(`"${table}"`))), []);
  });

  await t.test("a database error in the access check or in the read tells nothing", async () => {
    const locales = strapi.plugin("i18n").service("locales");
    const find = locales.find;
    locales.find = async () => {
      throw new Error("PRIVATE-DB-ERROR select * from orders");
    };
    try {
      assert.deepEqual(await call({ orderId: order.id }), denial);
      assert.deepEqual(await call({ orderId: missing }), denial);
    } finally {
      locales.find = find;
    }

    const { transaction } = strapi.db;
    const logged = [];
    const { error: logError } = strapi.log;
    strapi.log.error = (...args) => logged.push(args.join(" "));
    strapi.db.transaction = async () => {
      throw Object.assign(new Error(`PRIVATE-DB-ERROR order ${order.id}`), { code: "57014" });
    };
    try {
      const failedExisting = await call({ orderId: order.id });
      assert.deepEqual(failedExisting, await call({ orderId: missing }));
      assert.equal(failedExisting.isError, true);
      assert.notDeepEqual(failedExisting, denial);
      assert.doesNotMatch(JSON.stringify(failedExisting), new RegExp(`${order.id}|${missing}|Шланг|57014`));
      assert.doesNotMatch(logged.join("\n"), /PRIVATE-DB-ERROR/);
    } finally {
      strapi.db.transaction = transaction;
      strapi.log.error = logError;
    }
  });

  await t.test("every field the procurement reads is required of the caller", async () => {
    const { PROCUREMENT_READ_FIELDS, canReadProcurement } = require("../src/supplier-procurement/access.js");
    const { READ_FIELDS } = require("../src/supplier-procurement/catalog.js");
    assert.deepEqual(Object.keys(PROCUREMENT_READ_FIELDS).sort(), [...MODELS].sort());
    assert.deepEqual(PROCUREMENT_READ_FIELDS[ORDER_UID], ["orderStatus", "statusChangedAt", "refund", "stockReserved", "order", "originalItems"]);
    const system = new Set(["documentId", "locale", "publishedAt", "updatedAt"]);
    for (const [uid, fields] of Object.entries(READ_FIELDS)) {
      assert.deepEqual(PROCUREMENT_READ_FIELDS[uid], fields.filter((field) => !system.has(field)), uid);
    }
    assert.ok(PROCUREMENT_READ_FIELDS[SUPPLIER_UID].includes("dealerFullRunId"));
    assert.ok(PROCUREMENT_READ_FIELDS[SUPPLIER_ITEM_UID].includes("dealerEvidence"));

    const superAdmin = await strapi.service("admin::role").getSuperAdmin();
    const granted = (await strapi.db.query("admin::permission").findMany({ where: { role: superAdmin.id, action: READ, subject: { $in: MODELS } } }))
      .map(({ action, subject, properties }) => ({ action, subject, properties, conditions: [] }));
    const { engine } = strapi.service("admin::permission");
    const allowed = async (permissions) => canReadProcurement(strapi, { userAbility: await engine.generateTokenAbility(permissions, owner) });
    assert.equal(await allowed(granted), true);
    for (const [uid, fields] of Object.entries(PROCUREMENT_READ_FIELDS)) {
      assert.ok(strapi.contentTypes[uid], uid);
      assert.equal(await allowed(granted.filter(({ subject }) => subject !== uid)), false, `without ${uid}`);
      for (const field of fields) {
        assert.ok(strapi.contentTypes[uid].attributes[field], `${uid}.${field} is an attribute`);
        const without = granted.map((permission) =>
          permission.subject === uid
            ? { ...permission, properties: { ...permission.properties, fields: permission.properties.fields.filter((name) => name !== field) } }
            : permission
        );
        assert.equal(await allowed(without), false, `without ${uid}.${field}`);
      }
    }
    const localized = (locales) => granted.map((permission) =>
      permission.subject === PRODUCT_UID ? { ...permission, properties: { ...permission.properties, locales } } : permission
    );
    assert.equal(await allowed(localized(["uk"])), false);
    assert.equal(await allowed(localized(["uk", "ru"])), true);
    const split = [...localized(["uk"]), ...localized(["ru"]).filter(({ subject }) => subject === PRODUCT_UID)];
    assert.equal(await allowed(split), true, "two rules that together cover every locale");
  });

  await t.test("a missing ability, a prohibition and an unreadable condition are refused", async () => {
    const { PROCUREMENT_READ_FIELDS, canReadProcurement } = require("../src/supplier-procurement/access.js");
    const { AbilityBuilder, Ability } = createRequire(require.resolve("@strapi/permissions"))("@casl/ability");
    const abilityOf = (define) => {
      const builder = new AbilityBuilder(Ability);
      for (const [uid, fields] of Object.entries(PROCUREMENT_READ_FIELDS)) builder.can(READ, uid, fields);
      define(builder);
      return builder.build({ conditionsMatcher: () => () => true });
    };
    const decide = (define) => canReadProcurement(strapi, { userAbility: abilityOf(define) });
    const locale = (codes) => ({ $and: [{ locale: { $in: codes } }] });

    assert.equal(await decide(() => {}), true);
    for (const context of [undefined, null, {}, { userAbility: null }, { userAbility: { can: () => true } }, { userAbility: { can: () => true, rulesFor: () => [] } }]) {
      assert.equal(await canReadProcurement(strapi, context), false);
    }
    assert.equal(await decide(({ cannot }) => cannot(READ, SUPPLIER_ITEM_UID, ["dealerEvidence"])), false);
    assert.equal(await decide(({ cannot }) => cannot(READ, PRODUCT_UID, ["purchasePrice"], { locale: "ru" })), false);
    assert.equal(await decide(({ cannot }) => cannot(READ, ORDER_UID)), false);
    assert.equal(await decide(({ can }) => can(READ, ORDER_UID, ["refund"], { "createdBy.id": 1 })), true, "a narrower rule beside the full one takes nothing away");
    assert.equal(await decide(({ can }) => can(READ, PRODUCT_UID, ["name"], locale(["uk"]))), true);

    const only = (uid, conditions) => {
      const builder = new AbilityBuilder(Ability);
      for (const [subject, fields] of Object.entries(PROCUREMENT_READ_FIELDS)) {
        builder.can(READ, subject, fields, subject === uid ? conditions : undefined);
      }
      return canReadProcurement(strapi, { userAbility: builder.build({ conditionsMatcher: () => () => true }) });
    };
    assert.equal(await only(PRODUCT_UID, locale(["uk", "ru"])), true);
    assert.equal(await only(PRODUCT_UID, locale(["uk"])), false);
    assert.equal(await only(PRODUCT_UID, { locale: { $in: ["uk", "ru"] } }), false, "an unknown shape is not read as a locale limit");
    assert.equal(await only(PRODUCT_UID, { $and: [{ locale: { $in: ["uk", "ru"] } }, { "createdBy.id": 1 }] }), false);
    assert.equal(await only(PRODUCT_UID, { $and: [{ locale: { $nin: [] } }] }), false);
    assert.equal(await only(SUPPLIER_UID, locale(["uk", "ru"])), false, "a model without locales takes no locale limit");
    assert.equal(await only(ORDER_UID, { $and: [{ $or: [{ "createdBy.id": 1 }] }] }), false);
  });
});

test("procurement MCP returns both color lists", { skip: SKIP_REASON }, async (t) => {
  await t.test("the control example puts one dispatch first and shows the split that is 85 UAH cheaper", async (control) => {
    const { hose, flask, cards, order } = await controlExample();
    const { result, text, order: draft } = await draftOf(order);
    const { primary, alternative, comparison } = draft;

    assert.deepEqual([draft.orderId, draft.status, draft.disposition, draft.reason], [order.id, CONFIRMED, "draft", null]);
    assert.equal(draft.statusChangedAt, EARLIER.toISOString());
    assert.deepEqual(draft.manual, []);
    assert.deepEqual([primary.dispatches, primary.totals.revenueKop, primary.totals.purchaseKop, primary.totals.marginKop, primary.totals.marginPercent], [1, 200000, 140000, 60000, 30]);
    assert.deepEqual([primary.totals.packingKop, primary.totals.afterPackingKop], [2000, 58000]);
    assert.deepEqual(
      [alternative.dispatches, alternative.totals.purchaseKop, alternative.totals.marginPercent, alternative.totals.packingKop, alternative.totals.afterPackingKop],
      [2, 130000, 35, 3500, 66500]
    );
    assert.deepEqual(comparison, {
      basis: "goodsAndPacking",
      goodsDeltaKop: 10000,
      packingDeltaKop: -1500,
      savingsKop: 8500,
      extraDispatches: 1,
      quality: "confirmed",
      reasons: [],
    });
    assert.equal(result.structuredContent.orders[0].comparison.savingsKop, 8500);
    assert.ok(result.content[0].text.includes("00817-B"));
    assert.deepEqual([primary.dealerBlocks.length, alternative.dealerBlocks.length], [1, 2]);

    assert.deepEqual(primary.lists.map((list) => [list.source, list.packing]), [["kalyanchik", { amountKop: 2000, origin: "input" }]]);
    const [hoseRow, flaskRow] = primary.lists[0].rows;
    assert.deepEqual(
      [hoseRow.name, hoseRow.quantity, hoseRow.offer.model, hoseRow.offer.option, hoseRow.offer.colorSku, hoseRow.offer.skuStatus, hoseRow.offer.url],
      [hose.name, 1, "H-20", "Синій", "00817-B", "verified", cards.kHose.url]
    );
    assert.deepEqual(hoseRow.lines, [
      { position: 1, internalSku: hose.odId, quantity: 1, revenueKop: 120000, costKop: 90000, marginKop: 30000, marginPercent: 25 },
    ]);
    assert.deepEqual(
      [hoseRow.offer.unitCostKop, hoseRow.offer.quality, hoseRow.offer.priceScope, hoseRow.offer.priceCheckedAt, hoseRow.offer.checkedAt],
      [90000, "confirmed", "variant", CHECKED, SEEN.toISOString()]
    );
    assert.deepEqual(
      [hoseRow, flaskRow].map((row) => [row.backupOffer.source, row.backupOffer.unitCostKop, row.backupOffer.quality, row.backupOffer.url, row.backupOffer.model]),
      [
        ["storm", 80000, "confirmed", cards.sHose.url, "ST-20"],
        ["storm", 70000, "confirmed", cards.sFlask.url, "ST-21"],
      ]
    );
    assert.deepEqual(alternative.lists.map((list) => [list.source, list.rows.map((row) => row.name), list.rows.map((row) => row.backupOffer)]), [
      ["storm", [hose.name], [null]],
      ["kalyanchik", [flask.name], [null]],
    ]);

    for (const url of Object.values(cards).map((card) => card.url)) assert.ok(text.includes(url), url);
    for (const phrase of ["85 грн", "1 400 грн", "1 300 грн", "580 грн", "665 грн", "30%", "35%", "800 грн", "700 грн", `№${order.id}`]) {
      assert.ok(text.includes(phrase), `${phrase}\n${text}`);
    }
    assert.match(text, /не відстежу/);
    assert.deepEqual(result.structuredContent.warnings, ["manual-purchases-untracked"]);
    assert.deepEqual([result.structuredContent.undatedCount, result.structuredContent.undated, result.structuredContent.nextCursor], [null, [], null]);
    assert.ok(Math.abs(Date.parse(result.structuredContent.calculatedAt) - Date.now()) < 60_000);

    await control.test("an unknown Storm fee leaves the goods difference without a saving, equal costs add no dispatch", async () => {
      const unknown = (await draftOf(order, { kalyanchik: 20 })).order;
      assert.deepEqual([unknown.comparison.basis, unknown.comparison.goodsDeltaKop, unknown.comparison.savingsKop], ["goodsOnly", 10000, null]);
      assert.ok(unknown.comparison.reasons.includes("packing-unknown"));
      const unknownText = (await draftOf(order, { kalyanchik: 20 })).text;
      assert.ok(unknownText.includes("100 грн"));
      assert.doesNotMatch(unknownText, /85 грн/);

      const tie = (await draftOf(order, { kalyanchik: 20, storm: 100 })).order;
      assert.deepEqual([tie.primary.dispatches, tie.alternative, tie.comparison], [1, null, null]);
      assert.equal(tie.primary.dealerBlocks.length, 1);
    });

    await control.test("a split that loses after packing is explained without a second list", async () => {
      const { order: loss, text: lossText } = await draftOf(order, { kalyanchik: 20, storm: 120 });
      assert.equal(loss.alternative, null);
      assert.deepEqual([loss.comparison.goodsDeltaKop, loss.comparison.packingDeltaKop, loss.comparison.savingsKop], [10000, -12000, -2000]);
      assert.ok(loss.comparison.reasons.includes("split-loses-after-packing"));
      assert.equal(loss.primary.dealerBlocks.length, 1);
      assert.ok(lossText.includes("100 грн") && lossText.includes("20 грн"), lossText);
      assert.doesNotMatch(lossText, /заощад/i);
      assert.match(lossLine(lossText), /Першим лишається основний варіант: 1 відправка\.$/);
    });

    await control.test("the fee from the report setting is an estimate and zero is a real fee", async () => {
      const estimated = (await draftOf(order, { storm: 15 })).order;
      assert.deepEqual(estimated.primary.lists[0].packing, { amountKop: 2000, origin: "reportEstimate" });
      assert.ok(estimated.primary.warnings.includes("packing-estimated"));
      assert.deepEqual([estimated.comparison.savingsKop, estimated.comparison.quality, estimated.comparison.reasons], [8500, "confirmed", []]);
      const free = (await draftOf(order, { kalyanchik: 0, storm: 0.5 })).order;
      assert.deepEqual([free.primary.totals.packingKop, free.primary.totals.afterPackingKop, free.comparison.savingsKop], [0, 60000, 9950]);
      const none = (await draftOf(order, null)).order;
      assert.deepEqual([none.comparison.basis, none.comparison.savingsKop], ["goodsOnly", null]);
    });
  });

  await t.test("a card read by the regular crawl gives each ordered colour its own SKU in both lists", async (crawl) => {
    const { runSupplier } = require("../src/supplier-watch/run.js");
    const base = HOSTS["kalyanchik-opt"];
    const cardUrl = `${base}10253_shlang_hornet_silikon/`;
    const sectionUrl = `${base}component/procurement-mcp/`;
    const selector = `<div class="one-card__color"><span>Вид</span><ul>${[["Синий", 7], ["Красный", 8]]
      .map(([title, id]) => `<li><a href="javascript:void(0);" title="${title}"><input type="radio" name="option[1]" value="${id}"/></a></li>`)
      .join("")}</ul></div>`;
    const productPage = fixture("product-no-options.html")
      .replace(`href="${base}10238_kalyan_hornet_eco_01/" rel="canonical"`, `href="${cardUrl}" rel="canonical"`)
      .replace('name="product_id" value="10238"', 'name="product_id" value="10253"')
      .replace('<input type="hidden" name="product_id"', `${selector}<input type="hidden" name="product_id"`);
    const guestListing = `<main class="catalog-block__right"><div id="catalog-list"><div class="productions-slider__card">
      <a href="${cardUrl}"><span class="prod-name">Шланг Hornet</span></a><span class="prod-price__opt">1500 грн</span><a class="btn-buy">Купить</a>
      </div></div></main>`;
    const dealerListing = (blue, red) => `<a href="/logout/">Logout</a><main class="catalog-block__right"><div id="catalog-list">
      <div class="productions-slider__card"><a href="${cardUrl}"><span class="prod-name">Шланг Hornet</span></a>
      <div class="opt-cat"><span class="prod-price__opt">РРЦ: 1500 грн <span class="opt-price--close">Ваша цена: 900 грн</span>
      <div class="options-category"><table><tr><th>Цвет</th><th>Артикул</th></tr><tr><td>Синий</td><td>${blue}</td></tr><tr><td>Красный</td><td>${red}</td></tr></table></div>
      <a class="btn-buy">Купить</a></span></div></div></div></main>`;
    let dealerPage = dealerListing("00817-B", "R-0817");

    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: "Kalyanchik crawl", baseUrl: base, adapter: "kalyanchik-opt", enabled: true, mode: "apply", priority: 10 },
    });
    const watch = await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: "Hoses", listingUrl: sectionUrl } });
    const fetched = [];
    const run = ({ loginFailed = false, watchDocumentIds = null } = {}) =>
      runSupplier({
        strapi,
        supplier: supplier.documentId,
        watchDocumentIds,
        deps: {
          fetchText: async (url) => {
            fetched.push(url);
            return { url, text: url === sectionUrl ? guestListing : productPage };
          },
          sessionFetchText: async (url, options) => {
            fetched.push(url);
            if (options?.form && !loginFailed) return { url, text: "Account" };
            if (options?.form || url === `${base}login/`) return { url, text: fixture("kalyanchik-dealer-login.html") };
            return { url, text: dealerPage };
          },
          env: { KALYANCHIK_DEALER_LOGIN: "test-user", KALYANCHIK_DEALER_PASSWORD: "test-password" },
          refresh: async () => ({ ok: true }),
        },
      });

    const first = await run();
    assert.equal(first.status, "ok", JSON.stringify(first.reason));
    const card = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId: "10253" } });
    const storm = await createSupplier("stormhookah", { priority: 20 });
    const stormCard = await createCard(storm, { model: "ST-30", costPrice: 800 });
    const blue = await createProduct("Шланг синій");
    const red = await createProduct("Шланг червоний");
    await link(blue, card, "Синий");
    await link(red, card, "Красный");
    await link(blue, stormCard);
    const order = await insertOrder([lineOf(blue, 1200), lineOf(red, 1200)]);
    const itemOf = (product, color, sku) => ({ name: product.name, model: card.model, color, sku, quantity: 1, url: cardUrl });
    const kalyanchikBlock = (plan) => plan.dealerBlocks.find((block) => block.source === "kalyanchik");

    const { order: draft, text, result } = await draftOf(order);
    assert.deepEqual(draft.manual, []);
    assert.deepEqual(draft.primary.dealerBlocks.map((block) => block.source), ["kalyanchik"]);
    assert.deepEqual(kalyanchikBlock(draft.primary).items, [itemOf(blue, "Синий", "00817-B"), itemOf(red, "Красный", "R-0817")]);
    assert.deepEqual(draft.alternative.dealerBlocks.map((block) => block.source), ["storm", "kalyanchik"]);
    assert.deepEqual(kalyanchikBlock(draft.alternative).items, [itemOf(red, "Красный", "R-0817")]);
    for (const row of draft.primary.lists[0].rows) {
      assert.deepEqual([row.offer.unitCostKop, row.offer.quality, row.offer.reason, row.offer.priceScope, row.offer.url], [90000, "estimated", "card-price", "card", cardUrl]);
      assert.ok(row.offer.priceCheckedAt && row.offer.tableCheckedAt);
    }
    assert.deepEqual(draft.primary.lists[0].rows.map((row) => [row.offer.colorSku, row.offer.skuStatus]), [["00817-B", "verified"], ["R-0817", "verified"]]);
    assert.deepEqual(draft.alternative.lists.map((list) => list.rows.map((row) => [list.source, row.offer.colorSku, row.offer.quality])), [
      [["storm", null, "confirmed"]],
      [["kalyanchik", "R-0817", "estimated"]],
    ]);
    assert.deepEqual([draft.comparison.savingsKop, draft.comparison.quality, draft.comparison.reasons], [8500, "estimated", ["card-price"]]);
    assert.ok(text.includes("оцінка за ціною картки"));
    assert.match(text, /оцінка, а не підтверджена економія/);
    assert.equal(kalyanchikBlock(draft.primary).text, [
      `${blue.name} · модель ${card.model} · Синий · артикул 00817-B · 1 шт. · ${cardUrl}`,
      `${red.name} · модель ${card.model} · Красный · артикул R-0817 · 1 шт. · ${cardUrl}`,
    ].join("\n"));
    assert.equal(JSON.stringify(result).includes(supplier.documentId), false);

    await crawl.test("a SKU the dealer no longer shows is gone from every field", async () => {
      dealerPage = dealerListing("", "R-0817");
      assert.equal((await run()).status, "ok");
      const { order: next, text: nextText, result: nextResult } = await draftOf(order);
      assert.equal(JSON.stringify(nextResult).includes("00817-B"), false);
      assert.deepEqual(next.primary.lists[0].rows.map((row) => [row.offer.colorSku, row.offer.skuStatus]), [[null, "missing"], ["R-0817", "verified"]]);
      assert.deepEqual(kalyanchikBlock(next.primary).items, [itemOf(blue, "Синий", null), itemOf(red, "Красный", "R-0817")]);
      assert.equal(kalyanchikBlock(next.primary).text.split("\n")[0], `${blue.name} · модель ${card.model} · Синий · 1 шт. · ${cardUrl}`);
      assert.ok(nextText.includes("Артикул кольору не вказано"));
      assert.equal(kalyanchikBlock(next.primary).text.includes("Артикул"), false);
    });

    await crawl.test("conflicting styles in the SKU cell leave the warning to the operator only", async () => {
      dealerPage = dealerListing('12<span style="display:none;display:inline">5</span>34', "R-0817");
      assert.equal((await run()).status, "ok");
      const { order: next, text: nextText, result: nextResult } = await draftOf(order);
      assert.doesNotMatch(JSON.stringify(nextResult), /00817-B|12534|1234/);
      assert.deepEqual(next.primary.lists[0].rows.map((row) => [row.offer.colorSku, row.offer.skuStatus]), [[null, "review"], ["R-0817", "verified"]]);
      assert.ok(next.primary.lists[0].rows[0].offer.warnings.includes("color-sku-review"));
      assert.ok(nextText.includes("Артикул кольору потребує звірки"));
      for (const block of [...next.primary.dealerBlocks, ...next.alternative.dealerBlocks]) {
        assert.doesNotMatch(block.text, /звірки|Артикул кольору/);
        assert.doesNotMatch(JSON.stringify(block.items), /review|warning/);
      }
      assert.deepEqual(kalyanchikBlock(next.primary).items[0], itemOf(blue, "Синий", null));
    });

    await crawl.test("a SKU that shares its cell with an amount is left out and the card price leaves the sums", async () => {
      const REVIEW = "Артикул кольору потребує звірки";
      const COLOUR_PRICE = "потрібна ціна конкретного кольору";
      const UNCONFIRMED = "ціну не підтверджено останньою перевіркою";
      const charge = "<b>817</b><div>Доплата +20 грн</div>";
      const amount = "<b>817</b><div>170 грн</div>";
      const turn = (page) =>
        page.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>(Синий|Красный)<\/td><td>(.*?)<\/td>/g, "<td>$2</td><td>$1</td>");
      // The page with a copy of its card behind the whole one, as far as `mark`.
      const withCopy = (page, copy, mark) => {
        const end = page.lastIndexOf("</div></main>");
        const card = copy.slice(copy.indexOf('<div class="productions-slider__card">'));
        assert.ok(end > 0 && card.includes(mark), mark);
        return `${page.slice(0, end)}${card.slice(0, card.indexOf(mark) + mark.length)}`;
      };
      // What the draft says of both colours after a run on `page`.
      const after = async (page) => {
        dealerPage = page;
        const ran = await run();
        assert.deepEqual([ran.status, ran.crawl.warnings], ["ok", []], JSON.stringify(ran.reason));
        const { order: next, text: nextText, result: nextResult } = await draftOf(order);
        assert.deepEqual(next.manual, [], "both colours stay with their dealer");
        const rows = next.primary.lists.flatMap((list) => list.rows).filter((row) => row.offer.source === "kalyanchik");
        const blocks = [...next.primary.dealerBlocks, ...(next.alternative?.dealerBlocks ?? [])];
        for (const block of blocks) {
          assert.doesNotMatch(block.text, /звірки|Артикул кольору|Доплата|\+20|грн/);
          assert.doesNotMatch(JSON.stringify(block.items), /review|warning|Доплата|\+20|грн/);
        }
        assert.doesNotMatch(JSON.stringify(nextResult), /Доплата|\+20 грн|170 грн|00817-B/, "nothing of the mixed cell is in the answer");
        assert.doesNotMatch(nextText, UNTRANSLATED);
        return {
          text: nextText,
          block: kalyanchikBlock(next.primary),
          seen: rows.map(({ offer }) => [offer.colorSku, offer.skuStatus, offer.unitCostKop, offer.quality, offer.reason]),
          warned: rows.map(({ offer }) => offer.warnings.includes("color-sku-review")),
          purchaseKop: next.primary.totals.purchaseKop,
        };
      };
      const blueLine = (sku) => `${blue.name} · модель ${card.model} · Синий${sku ? ` · артикул ${sku}` : ""} · 1 шт. · ${cardUrl}`;
      const redLine = `${red.name} · модель ${card.model} · Красный · артикул R-0817 · 1 шт. · ${cardUrl}`;
      const priced = (sku) => [[sku, "verified", 90000, "estimated", "card-price"], ["R-0817", "verified", 90000, "estimated", "card-price"]];
      const unpriced = (blueSku, reason) => [[...blueSku, null, "unknown", reason], ["R-0817", "verified", null, "unknown", reason]];
      const leftOut = [null, "review"];
      const kept = ["817", "verified"];

      for (const columns of [(page) => page, turn]) {
        const clean = await after(columns(dealerListing("817", "R-0817")));
        assert.deepEqual([clean.seen, clean.warned, clean.purchaseKop], [priced("817"), [false, false], 180000], "a number alone is a SKU and no amount");
        assert.deepEqual([clean.block.items, clean.block.text], [[itemOf(blue, "Синий", "817"), itemOf(red, "Красный", "R-0817")], [blueLine("817"), redLine].join("\n")]);

        for (const [sku, reason, words, others] of [
          ["817 Доплата +20 грн", "variant-price-required", COLOUR_PRICE, UNCONFIRMED],
          [charge, "variant-price-required", COLOUR_PRICE, UNCONFIRMED],
          ["817 170 грн", "price-unconfirmed", UNCONFIRMED, COLOUR_PRICE],
          [amount, "price-unconfirmed", UNCONFIRMED, COLOUR_PRICE],
        ]) {
          const mixed = await after(columns(dealerListing(sku, "R-0817")));
          assert.deepEqual([mixed.seen, mixed.warned, mixed.purchaseKop], [unpriced(leftOut, reason), [true, false], null], sku);
          assert.deepEqual(mixed.block.items, [itemOf(blue, "Синий", null), itemOf(red, "Красный", "R-0817")], sku);
          assert.equal(mixed.block.text, [blueLine(null), redLine].join("\n"), "the dealer line keeps the product, the model, the colour, the quantity and the link");
          assert.doesNotMatch(mixed.text, /(?<![\d-])817(?!\d)/, "no part of the cell is taken for a SKU");
          assert.ok(mixed.text.includes(REVIEW) && mixed.text.includes(words) && !mixed.text.includes(others), mixed.text);
        }
      }

      const whole = dealerListing("817", "R-0817");
      for (const first of [whole, turn(whole)]) {
        const alone = await after(withCopy(first, turn(dealerListing(charge, "R-0817")), `<td>${charge}</td>`));
        assert.deepEqual([alone.seen, alone.warned], [unpriced(kept, "variant-price-required"), [false, false]], "a surcharge in the SKU cell of a row left open takes the price out and, without its colour, no SKU");
        assert.equal(alone.block.text, [blueLine("817"), redLine].join("\n"));
        assert.ok(alone.text.includes(COLOUR_PRICE) && !alone.text.includes(REVIEW), alone.text);

        const unclear = await after(withCopy(first, turn(dealerListing(amount, "R-0817")), `<td>${amount}</td>`));
        assert.deepEqual([unclear.seen, unclear.block.text], [unpriced(kept, "price-unconfirmed"), [blueLine("817"), redLine].join("\n")], "an amount there leaves the price unconfirmed");
        assert.ok(unclear.text.includes(UNCONFIRMED) && !unclear.text.includes(REVIEW), unclear.text);

        const open = await after(withCopy(first, dealerListing(charge, "R-0817"), `<td>Синий</td><td>${charge}`));
        assert.deepEqual(open.seen, unpriced(kept, "variant-price-required"), "a SKU cell that was not closed disputes no SKU");

        const paired = await after(withCopy(first, turn(dealerListing(charge, "R-0817")), `<td>${charge}</td><td>Синий</td>`));
        assert.deepEqual([paired.seen, paired.warned], [unpriced(leftOut, "variant-price-required"), [true, false]], "beside its colour it takes the SKU of that colour out too");
        assert.equal(paired.block.text, [blueLine(null), redLine].join("\n"));
        assert.ok(paired.text.includes(REVIEW) && paired.text.includes(COLOUR_PRICE), paired.text);
      }

      // The cell is read as it shows, and the letters of a currency inside a code are a part of the code.
      const shownCharge = "817 <b>+20</b><span hidden>old</span> грн";
      const shownAmount = "817 170<span hidden>old</span>грн";
      const seen = {};
      const expected = {};
      const check = async (label, page, rows, warned, line) => {
        const draft = await after(page);
        assert.doesNotMatch(JSON.stringify([draft.block, draft.text]), /\+20(?:<|\s*грн)|170\s*(?:грн|UAH)|(?:грн|UAH)\s*170|<span|<b>/i, label);
        seen[label] = [draft.seen, draft.warned, draft.block.text, draft.text.includes(REVIEW), draft.text.includes(COLOUR_PRICE), draft.text.includes(UNCONFIRMED)];
        expected[label] = [rows, warned, [line, redLine].join("\n"), warned[0], rows[0][4] === "variant-price-required", rows[0][4] === "price-unconfirmed"];
      };
      for (const [name, columns] of [["colour first", (page) => page], ["SKU first", turn]]) {
        const first = columns(whole);
        const listed = (sku) => columns(dealerListing(sku, "R-0817"));
        await check(`${name}: a surcharge shown across a fragment that is not rendered`, listed(shownCharge), unpriced(leftOut, "variant-price-required"), [true, false], blueLine(null));
        await check(`${name}: an amount shown across such a fragment`, listed(shownAmount), unpriced(leftOut, "price-unconfirmed"), [true, false], blueLine(null));
        for (const sku of ["AQUAH2O-817", "817UAHtest"]) await check(`${name}: the code ${sku}`, listed(sku), priced(sku), [false, false], blueLine(sku));
        await check(`${name}: a code across inline tags`, listed("AQ<b>UAH</b>2O-817"), priced("AQUAH2O-817"), [false, false], blueLine("AQUAH2O-817"));
        for (const sku of ["817 грн170", "817 170грн", "817 UAH170", "817 170UAH"]) {
          await check(`${name}: the amount in ${sku}`, listed(sku), unpriced(leftOut, "price-unconfirmed"), [true, false], blueLine(null));
        }
        await check(
          `${name}: a cut SKU cell with the surcharge, without its colour`,
          withCopy(first, turn(dealerListing(shownCharge, "R-0817")), `<td>${shownCharge}</td>`),
          unpriced(kept, "variant-price-required"), [false, false], blueLine("817")
        );
        await check(
          `${name}: a cut SKU cell with the amount, without its colour`,
          withCopy(first, turn(dealerListing(shownAmount, "R-0817")), `<td>${shownAmount}</td>`),
          unpriced(kept, "price-unconfirmed"), [false, false], blueLine("817")
        );
        await check(
          `${name}: the surcharge beside its colour in a row left open`,
          withCopy(first, turn(dealerListing(shownCharge, "R-0817")), `<td>${shownCharge}</td><td>Синий</td>`),
          unpriced(leftOut, "variant-price-required"), [true, false], blueLine(null)
        );
      }
      assert.deepEqual(seen, expected);

      const back = await after(dealerListing("00817-B", "R-0817").replace("00817-B", "00817-Z"));
      assert.deepEqual([back.seen, back.block.text], [priced("00817-Z"), [blueLine("00817-Z"), redLine].join("\n")], "the whole card alone stands as before");
    });

    await crawl.test("a check without the dealer read keeps no SKU and no price of the earlier one", async () => {
      dealerPage = dealerListing("00817-B", "R-0817");
      const failed = await run({ loginFailed: true, watchDocumentIds: [watch.documentId] });
      assert.deepEqual(failed.crawl.warnings.map((warning) => warning.code), ["dealer-login-failed"]);
      const { order: next, text: nextText, result: nextResult } = await draftOf(order);
      assert.doesNotMatch(JSON.stringify(nextResult), /00817-B|R-0817/);
      const rows = next.primary.lists.flatMap((list) => list.rows).filter((row) => row.offer.source === "kalyanchik");
      assert.ok(rows.length >= 1);
      for (const row of rows) {
        assert.deepEqual(
          [row.offer.unitCostKop, row.offer.quality, row.offer.reason, row.offer.referencePriceKop, row.offer.referenceKind, row.offer.skuStatus],
          [null, "unknown", "price-unconfirmed", 90000, "previous-price", "review"]
        );
      }
      assert.equal(next.primary.totals.purchaseKop, null);
      assert.equal(next.comparison?.savingsKop ?? null, null);
      assert.doesNotMatch(nextText, /заощад|дешевший на/i);
      assert.ok(nextText.includes("900 грн"), "the earlier price is shown apart");
    });
    assert.ok(fetched.length > 0 && fetched.every((url) => url.startsWith(base)));
  });
});

// Two products the shop sells at their purchase price through its own promo checkout, with a card at each dealer.
const soldAtCost = async ([hosePrice, flaskPrice]) => {
  const { quotePromocode } = require("../src/api/order/utils/order-pricing.js");
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const hose = await createProduct("Шланг", { price: 1200, purchasePrice: hosePrice, stock: 5 });
  const flask = await createProduct("Колба", { price: 800, purchasePrice: flaskPrice, stock: 5 });
  const cards = {
    kHose: await createCard(kalyanchik, {
      model: "H-20",
      costPrice: 900,
      options: hoseOptions,
      evidence: { tableCheckedAt: CHECKED, colors: hoseColors, choice: true },
    }),
    kFlask: await createCard(kalyanchik, { model: "KX-21", costPrice: 500 }),
    sHose: await createCard(storm, { model: "ST-20", costPrice: 800 }),
    sFlask: await createCard(storm, { model: "ST-21", costPrice: 700 }),
  };
  await link(hose, cards.kHose, "Синій");
  await link(flask, cards.kFlask);
  await link(hose, cards.sHose);
  await link(flask, cards.sFlask);
  const { coal } = await f.sharedRecords();
  sequence += 1;
  const promo = await f.createPromocode({ name: `PRIVATE-PROMOCODE-${sequence}`, categories: [coal.documentId], usePurchasePrice: true });
  const items = [hose, flask].map(({ compositeId }) => ({ compositeId, quantity: 1 }));
  const quote = await quotePromocode(strapi, { name: promo.name, items });
  const order = await f.createOrder([{ ...items[0], promoQuoteId: quote.quoteId }, items[1]], {
    name: PRIVATE.name,
    phoneNumber: PRIVATE.phone_number,
    department: PRIVATE.department,
    promocode: promo.name,
  });
  return { hose, flask, cards, order, quote };
};

const setInStock = async (cards, inStock) => {
  for (const card of cards) await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: card.id }, data: { inStock } });
};
const PACKING_WORDS = /грн|пакуван|покуп|виторг|марж|PROMO|promo|quote/;
const paidLines = (text) => linesWith(text, /^Плата покупця за пакування: /);
const sumsOf = ({ totals: t }) => [t.revenueKop, t.purchaseKop, t.marginKop, t.packingKop, t.afterPackingKop];

test("procurement MCP shows the agreed packing charge once per order", { skip: SKIP_REASON }, async (t) => {
  const { lineAmountsKop, orderAmounts, packingKopOf } = require("../src/api/order/utils/order-amounts.js");
  const { changeOrderItems } = require("../src/api/order/utils/order-item-changes.js");
  const { REASON: REMOVAL } = require("../src/order-telegram/texts.js");

  for (const [prices, goods, shown] of [
    [[120, 180], [12000, 18000], { revenue: "300 грн", margin: "−1 100 грн", split: "−1 015 грн", partial: "−340 грн" }],
    [[50.1, 120.11], [5010, 12011], { revenue: "170,21 грн", margin: "−1 229,79 грн", split: "−1 144,79 грн", partial: "−399,89 грн" }],
  ]) {
    await t.test(`an order sold for ${prices.join(" and ")} UAH counts 20 UAH once`, async (sold) => {
      const { hose, flask, cards, order, quote } = await soldAtCost(prices);
      const [hoseKop, flaskKop] = goods;
      const goodsKop = hoseKop + flaskKop;
      const stored = await f.storedItems(order);
      // The checkout stores lines by product code, so which of the two comes first differs from run to run.
      const positionOf = (product) => stored.findIndex((line) => line.compositeId === product.compositeId) + 1;
      const placed = (ofHose, ofFlask) => (positionOf(hose) < positionOf(flask) ? [ofHose, ofFlask] : [ofFlask, ofHose]);
      assert.deepEqual([positionOf(hose), positionOf(flask)].sort(), [1, 2]);
      assert.deepEqual(stored.map((line) => [line.price, line.promoPricing]), placed(...prices.map((price) => [price, { status: "cost", packingKop: 2000 }])));
      assert.deepEqual([quote.goodsKop, quote.packingKop, quote.totalKop, packingKopOf(stored)], [goodsKop, 2000, goodsKop + 2000, 2000]);
      assert.equal(Math.round(orderAmounts(stored).amountWithDiscount * 100), goodsKop + 2000);
      assert.deepEqual(stored.map((line) => lineAmountsKop(line).totalKop), placed(...goods));

      const { result, text, order: draft } = await draftOf(order);
      const { primary, alternative, comparison } = draft;
      assert.deepEqual([draft.disposition, draft.reason, draft.buyerPackingKop, draft.manual], ["draft", "processing", 2000, []]);
      assert.deepEqual([primary.dispatches, primary.partial, ...sumsOf(primary)], [1, false, goodsKop, 140000, goodsKop - 140000, 2000, goodsKop - 140000]);
      assert.deepEqual([alternative.dispatches, alternative.partial, ...sumsOf(alternative)], [2, false, goodsKop, 130000, goodsKop - 130000, 3500, goodsKop - 131500]);
      assert.deepEqual(comparison, {
        basis: "goodsAndPacking",
        goodsDeltaKop: 10000,
        packingDeltaKop: -1500,
        savingsKop: 8500,
        extraDispatches: 1,
        quality: "confirmed",
        reasons: [],
      });
      assert.equal(primary.totals.uncoveredRevenueKop, 0);
      assert.deepEqual(primary.totals.details.afterPackingKop, { quality: "confirmed", knownKop: goodsKop - 140000, missing: [] });

      // The charge stays out of goods and dealer lists and adds no row, unit or dispatch.
      assert.deepEqual(primary.lists.map((list) => [list.source, list.packing, list.totals.revenueKop]), [
        ["kalyanchik", { amountKop: 2000, origin: "input" }, goodsKop],
      ]);
      assert.deepEqual(
        primary.lists[0].rows.map((row) => [row.name, row.quantity, row.revenueKop, row.lines.map((line) => line.revenueKop)]),
        placed([hose.name, 1, hoseKop, [hoseKop]], [flask.name, 1, flaskKop, [flaskKop]])
      );
      assert.deepEqual(primary.lists[0].rows.map((row) => [row.offer.unitCostKop, row.backupOffer.unitCostKop]), placed([90000, 80000], [50000, 70000]));
      assert.deepEqual(primary.lists[0].demand.map((entry) => entry.quantity), [1, 1]);
      assert.deepEqual(
        alternative.lists.map((list) => [list.source, list.rows.map((row) => [row.name, row.revenueKop])]),
        placed(["storm", [[hose.name, hoseKop]]], ["kalyanchik", [[flask.name, flaskKop]]])
      );
      assert.deepEqual([primary.dealerBlocks.length, alternative.dealerBlocks.length], [1, 2]);
      assert.deepEqual(
        primary.dealerBlocks[0].text.split("\n"),
        placed(
          `${hose.name} · модель H-20 · Синій · артикул 00817-B · 1 шт. · ${cards.kHose.url}`,
          `${flask.name} · модель KX-21 · 1 шт. · ${cards.kFlask.url}`
        )
      );
      for (const block of [...primary.dealerBlocks, ...alternative.dealerBlocks]) {
        for (const item of block.items) assert.deepEqual(Object.keys(item).sort(), ITEM_KEYS);
        assert.doesNotMatch(JSON.stringify(block), PACKING_WORDS);
      }
      assert.doesNotMatch(JSON.stringify(result), /promo|quote|usePurchasePrice/i);

      assert.deepEqual(paidLines(text), ["Плата покупця за пакування: 20 грн — одна на все замовлення, від джерела закупівлі не залежить."]);
      const paidSums = linesWith(text, /плата покупця за пакування 20 грн/);
      assert.equal(paidSums.length, 2, text);
      assert.ok(paidSums[0].startsWith(`виторг ${shown.revenue} · закупівля 1 400 грн · собівартість 1 400 грн · валова маржа ${shown.margin} (`), paidSums[0]);
      assert.ok(paidSums[0].endsWith(`· пакування 20 грн · плата покупця за пакування 20 грн · після пакування ${shown.margin}`), paidSums[0]);
      assert.ok(paidSums[1].endsWith(`· пакування 35 грн · плата покупця за пакування 20 грн · після пакування ${shown.split}`), paidSums[1]);
      assert.ok(text.includes("85 грн"), text);
      assert.doesNotMatch(text, /не включено/);
      assert.doesNotMatch(text, UNTRANSLATED);

      await sold.test("the agreed charge survives a dealer change or an unknown fee", async () => {
        await setInStock([cards.kHose, cards.kFlask], false);
        const { order: storm, text: stormText } = await draftOf(order);
        assert.deepEqual([storm.buyerPackingKop, storm.alternative, storm.comparison], [2000, null, null]);
        assert.deepEqual(storm.primary.lists.map((list) => list.source), ["storm"]);
        assert.deepEqual([storm.primary.dispatches, ...sumsOf(storm.primary)], [1, goodsKop, 150000, goodsKop - 150000, 1500, goodsKop - 149500]);
        assert.deepEqual(paidLines(stormText).length, 1);
        assert.equal(linesWith(stormText, /· пакування 15 грн · плата покупця за пакування 20 грн · після пакування /).length, 1, stormText);

        const { order: unknown, text: unknownText } = await draftOf(order, { kalyanchik: 20 });
        assert.deepEqual([unknown.buyerPackingKop, ...sumsOf(unknown.primary)], [2000, goodsKop, 150000, goodsKop - 150000, null, null]);
        assert.deepEqual(unknown.primary.totals.details.afterPackingKop, {
          quality: "unknown",
          knownKop: goodsKop - 148000,
          missing: [{ source: "storm", positions: [], reason: "packing-unknown" }],
        });
        assert.equal(linesWith(unknownText, /· пакування невідомо · плата покупця за пакування 20 грн · після пакування невідомо$/).length, 1, unknownText);
        assert.deepEqual(paidLines(unknownText).length, 1);
        await setInStock([cards.kHose, cards.kFlask], true);
      });

      await sold.test("a partial plan excludes the charge but still shows it on the order", async () => {
        await setInStock([cards.kHose, cards.sHose, cards.sFlask], false);
        const { order: partial, text: partialText } = await draftOf(order);
        assert.deepEqual([partial.buyerPackingKop, partial.manual.map((line) => [line.position, line.revenueKop, line.reason])], [
          2000,
          [[positionOf(hose), hoseKop, "no-eligible-source"]],
        ]);
        assert.deepEqual([partial.primary.partial, partial.primary.dispatches, ...sumsOf(partial.primary)], [true, 1, flaskKop, 50000, flaskKop - 50000, 2000, flaskKop - 52000]);
        assert.deepEqual([partial.primary.totals.uncoveredRevenueKop, partial.alternative, partial.comparison], [hoseKop, null, null]);
        assert.deepEqual(paidLines(partialText).length, 1);
        assert.equal(linesWith(partialText, /плата покупця за пакування 20 грн/).length, 0, partialText);
        assert.ok(linesWith(partialText, /· пакування 20 грн · після пакування /)[0].includes(`після пакування ${shown.partial}`), partialText);
        assert.deepEqual(linesWith(partialText, /не включено/), [
          "Плату покупця за пакування (20 грн) у цей проміжний результат не включено: вона одна на все замовлення.",
        ]);
        assert.equal(partial.primary.dealerBlocks.length, 1);
        assert.doesNotMatch(JSON.stringify(partial.primary.dealerBlocks), PACKING_WORDS);

        await setInStock([cards.kFlask], false);
        await setInStock([cards.sFlask], true);
        const other = (await draftOf(order)).order;
        assert.deepEqual([other.buyerPackingKop, other.primary.partial, ...sumsOf(other.primary)], [2000, true, flaskKop, 70000, flaskKop - 70000, 1500, flaskKop - 71500]);

        await setInStock([cards.sFlask], false);
        const { order: none, text: noneText } = await draftOf(order);
        assert.deepEqual([none.disposition, none.buyerPackingKop, none.primary, none.alternative, none.comparison], ["draft", 2000, null, null, null]);
        assert.deepEqual(none.manual.map((line) => [line.position, line.revenueKop]), placed([positionOf(hose), hoseKop], [positionOf(flask), flaskKop]));
        assert.deepEqual(paidLines(noneText).length, 1);
        assert.match(noneText, /Автоматично розподілити нічого/);
        assert.doesNotMatch(noneText, /плата покупця за пакування 20 грн|не включено/);
        await setInStock(Object.values(cards), true);
      });

      await sold.test("removing a line preserves the remaining line's charge", async () => {
        const removal = await changeOrderItems(
          strapi,
          order.id,
          { kind: "remove", reason: REMOVAL.clientRefused, lines: [{ position: positionOf(hose), quantity: null }] },
          { authorName: "Operator", authorId: 42 }
        );
        assert.equal(removal.outcome, "changed");
        assert.equal(packingKopOf(await f.storedItems(order)), 2000);
        const left = (await draftOf(order)).order;
        assert.deepEqual([left.buyerPackingKop, left.manual, left.primary.partial], [2000, [], false]);
        assert.deepEqual(left.primary.lists.map((list) => [list.source, list.rows.map((row) => [row.name, row.revenueKop])]), [
          ["kalyanchik", [[flask.name, flaskKop]]],
        ]);
        assert.deepEqual(sumsOf(left.primary), [flaskKop, 50000, flaskKop - 50000, 2000, flaskKop - 50000]);
      });
    });
  }

  await t.test("an order with a repeated product and a regular-price line has one packing charge", async () => {
    const { hose, flask, order: plain } = await controlExample();
    const atCost = { promoPricing: { status: "cost", packingKop: 2000 } };
    const order = await insertOrder([lineOf(hose, 120, 1, atCost), lineOf(hose, 120, 1, atCost), lineOf(flask, 800, 2, { discount: 10 })]);
    const { order: draft, text } = await draftOf(order);
    const { primary } = draft;

    assert.deepEqual([draft.disposition, draft.buyerPackingKop, primary.dispatches, primary.partial], ["draft", 2000, 1, false]);
    assert.deepEqual(primary.lists[0].rows.map((row) => [row.name, row.quantity, row.revenueKop, row.lines.map((line) => [line.position, line.revenueKop])]), [
      [hose.name, 2, 24000, [[1, 12000], [2, 12000]]],
      [flask.name, 2, 144000, [[3, 144000]]],
    ]);
    assert.deepEqual(sumsOf(primary), [168000, 280000, -112000, 2000, -112000]);
    assert.ok(primary.lists[0].rows[0].warnings.includes("check-quantity"));
    assert.deepEqual(paidLines(text).length, 1);

    const usual = await draftOf(plain);
    assert.deepEqual([usual.order.buyerPackingKop, ...sumsOf(usual.order.primary)], [0, 200000, 140000, 60000, 2000, 58000]);
    assert.deepEqual([usual.order.comparison.savingsKop, usual.order.alternative.totals.afterPackingKop], [8500, 66500]);
    assert.doesNotMatch(usual.text, /[Пп]лат[аиу] покупця/);

    const noPacking = { promoPricing: { status: "cost", packingKop: 0 } };
    const free = await draftOf(await insertOrder([lineOf(hose, 120, 1, noPacking), lineOf(flask, 180, 1, noPacking)]));
    assert.deepEqual([free.order.buyerPackingKop, ...sumsOf(free.order.primary)], [0, 30000, 140000, -110000, 2000, -112000]);
    assert.doesNotMatch(free.text, /[Пп]лат[аиу] покупця/);

    const cancelled = (await draftOf(await insertOrder([lineOf(hose, 120, 1, atCost)], { status: CANCELLED }))).order;
    assert.deepEqual([cancelled.disposition, cancelled.buyerPackingKop, cancelled.primary], ["skip", null, null]);
    const unreadable = (await draftOf(await insertOrder([lineOf(hose, 120, 1, { promoPricing: { status: "cost", packingKop: 20.5 } })]))).order;
    assert.deepEqual([unreadable.disposition, unreadable.reason, unreadable.buyerPackingKop, unreadable.primary], ["review", "lines-invalid", null, null]);
  });
});

test("procurement MCP separates copy blocks", { skip: SKIP_REASON }, async (t) => {
  const { hose, flask, cards, order } = await controlExample();
  const { order: draft, text } = await draftOf(order);
  const { primary, alternative } = draft;
  const allUrls = Object.values(cards).map((card) => card.url);

  await t.test("a block holds six fields of the dealer's own lines and its text says nothing else", () => {
    const expectedDealerText = [
      `${hose.name} · модель H-20 · Синій · артикул 00817-B · 1 шт. · ${cards.kHose.url}`,
      `${flask.name} · модель KX-21 · 1 шт. · ${cards.kFlask.url}`,
    ].join("\n");
    assert.deepEqual(Object.keys(primary.dealerBlocks[0]).sort(), ["items", "source", "text"]);
    assert.deepEqual(Object.keys(primary.dealerBlocks[0].items[0]).sort(), ["color", "model", "name", "quantity", "sku", "url"]);
    assert.equal(primary.dealerBlocks[0].text, expectedDealerText);
    assert.deepEqual(primary.dealerBlocks[0].items, [
      { name: hose.name, model: "H-20", color: "Синій", sku: "00817-B", quantity: 1, url: cards.kHose.url },
      { name: flask.name, model: "KX-21", color: null, sku: null, quantity: 1, url: cards.kFlask.url },
    ]);
    assert.deepEqual(alternative.dealerBlocks.map((block) => [block.source, block.text]), [
      ["storm", `${hose.name} · артикул ST-20 · 1 шт. · ${cards.sHose.url}`],
      ["kalyanchik", `${flask.name} · модель KX-21 · 1 шт. · ${cards.kFlask.url}`],
    ]);
    const own = { kalyanchik: [cards.kHose.url, cards.kFlask.url], storm: [cards.sHose.url, cards.sFlask.url] };
    for (const plan of [primary, alternative]) {
      for (const block of plan.dealerBlocks) {
        for (const item of block.items) assert.deepEqual(Object.keys(item).sort(), ITEM_KEYS);
        assert.deepEqual(block.items.map((item) => item.url), allUrls.filter((url) => block.text.includes(url)));
        for (const url of allUrls) assert.equal(block.text.includes(url) && !own[block.source].includes(url), false, "no link of the other dealer");
        assert.doesNotMatch(block.text, /грн|UAH|₴|марж|пакуван|знижк|№|резерв|склад|PRIVATE|оцінк|\d{3} \d{3}/i);
        assert.equal(block.text.split("\n").length, block.items.length);
      }
    }
    for (const url of allUrls) assert.ok(text.includes(url), "the calculation has the links of both dealers");
    const blockAt = text.indexOf(primary.dealerBlocks[0].text);
    assert.ok(blockAt > 0, "the text carries the block as it is");
    assert.match(text.slice(0, blockAt).split("\n").filter(Boolean).at(-1), /Кальянчик/);
  });

  await t.test("blocks are built from the six allowed fields only", () => {
    const { buildDealerBlocks } = require("../src/supplier-procurement/format.js");
    const row = (offer, name = "Шланг\n  подвійний", quantity = 2) => ({ name, quantity, offer, backupOffer: { url: "https://www.stormhookah.com.ua/backup/", model: "BACKUP" }, lines: [{ position: 7, internalSku: 4242 }], warnings: ["check-quantity"] });
    const blocks = buildDealerBlocks({
      lists: [
        { source: "own", rows: [row({ source: "own", model: null, option: null, colorSku: null, url: null })] },
        {
          source: "kalyanchik",
          rows: [
            row({ source: "kalyanchik", model: "0077", option: "Синій\r\nматовий", colorSku: "0077", skuStatus: "verified", url: "https://opt.kalyanchik.ua/1_a/", unitCostKop: 90000 }),
            row({ source: "kalyanchik", model: "H-20", option: "Синій", colorSku: "SECRET", skuStatus: "review", url: null }, null, 1),
          ],
        },
        { source: "storm", rows: [row({ source: "storm", model: null, option: null, colorSku: null, url: "https://www.stormhookah.com.ua/kalian/" }, "Кальян", 1)] },
      ],
    });
    assert.deepEqual(blocks, [
      {
        source: "kalyanchik",
        items: [
          { name: "Шланг подвійний", model: "0077", color: "Синій матовий", sku: "0077", quantity: 2, url: "https://opt.kalyanchik.ua/1_a/" },
          { name: null, model: "H-20", color: "Синій", sku: null, quantity: 1, url: null },
        ],
        text: "Шланг подвійний · модель 0077 · Синій матовий · 2 шт. · https://opt.kalyanchik.ua/1_a/\nмодель H-20 · Синій · 1 шт.",
      },
      {
        source: "storm",
        items: [{ name: "Кальян", model: null, color: null, sku: null, quantity: 1, url: "https://www.stormhookah.com.ua/kalian/" }],
        text: "Кальян · 1 шт. · https://www.stormhookah.com.ua/kalian/",
      },
    ]);
    assert.deepEqual(buildDealerBlocks(null), []);
    assert.deepEqual(buildDealerBlocks({ lists: [] }), []);
  });

  await t.test("own stock gets its own list, reference offers and no block", async () => {
    const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
    const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
    const storm = await createSupplier("stormhookah", { priority: 20 });
    const product = await createProduct("Чаша", { stock: 5 });
    const references = [await createCard(kalyanchik, { costPrice: 210 }), await createCard(storm, { costPrice: 190 })];
    for (const card of references) await link(product, card);
    await setOwnStock(strapi, { product: product.documentId, ownStock: true });
    await f.products().where("document_id", product.documentId).update({ purchase_price: 123.5 });
    const { order: stockOnly, text: stockText } = await draftOf(await insertOrder([lineOf(product, 400, 2)]));

    assert.equal(stockOnly.primary.dealerBlocks.length, 0);
    assert.deepEqual([stockOnly.primary.dispatches, stockOnly.alternative, stockOnly.comparison], [1, null, null]);
    const [list] = stockOnly.primary.lists;
    const [row] = list.rows;
    assert.deepEqual([list.source, list.packing, row.stock, row.warnings], ["own", { amountKop: null, origin: "unknown" }, { reserved: true, available: 5 }, []]);
    assert.deepEqual([row.offer.source, row.offer.unitCostKop, row.offer.costKop, row.offer.purchaseKop, row.offer.quality], ["own", 12350, 24700, 0, "confirmed"]);
    assert.deepEqual(row.lines.map((line) => [line.position, line.internalSku, line.quantity]), [[1, product.odId, 2]]);
    assert.deepEqual(row.referenceOffers.map((offer) => [offer.source, offer.priceKop, offer.reason, offer.url]), [
      ["kalyanchik", 21000, "own-stock", references[0].url],
      ["storm", 19000, "own-stock", references[1].url],
    ]);
    assert.deepEqual([stockOnly.primary.totals.purchaseKop, stockOnly.primary.totals.costKop, stockOnly.primary.totals.afterPackingKop], [0, 24700, null]);
    assert.ok(stockText.includes(String(product.odId)) && stockText.includes(references[1].url));
    assert.match(stockText, /Наш склад/);
    assert.match(stockText, /довідк/i);
    assert.match(stockText, /відкладено під це замовлення/);

    const short = await draftOf(await insertOrder([lineOf(product, 400, 6)], { stock_reserved: false }));
    const [shortRow] = short.order.primary.lists[0].rows;
    assert.deepEqual([shortRow.stock, shortRow.warnings], [{ reserved: false, available: 5 }, ["check-stock"]]);
    assert.match(short.text, /Уточнити залишок на нашому складі/);
    assert.equal(short.order.primary.dealerBlocks.length, 0);
  });

  await t.test("a skipped or reviewed order has no plan, sum or block", async () => {
    const cancelled = await draftOf(await insertOrder([lineOf(hose, 1200)], { status: CANCELLED }));
    assert.deepEqual(
      [cancelled.order.disposition, cancelled.order.reason, cancelled.order.manual, cancelled.order.primary, cancelled.order.alternative, cancelled.order.comparison],
      ["skip", "cancelled", [], null, null, null]
    );
    assert.doesNotMatch(JSON.stringify(cancelled.result), /dealerBlocks|opt\.kalyanchik|H-20|Kop":\d/);

    const absent = await draftOf({ id: 1999999992 });
    assert.deepEqual([absent.order.disposition, absent.order.reason, absent.order.status, absent.order.primary], ["skip", "not-found", null, null]);

    const refunded = await draftOf(await insertOrder([lineOf(hose, 1200, 2), lineOf(flask, 800, 0)], { refund: "partial" }));
    assert.deepEqual([refunded.order.disposition, refunded.order.reason, refunded.order.primary, refunded.order.alternative, refunded.order.comparison], ["review", "refund-partial", null, null, null]);
    assert.deepEqual(refunded.order.manual, [
      { position: 1, internalSku: hose.odId, name: hose.name, quantity: 2, revenueKop: null, reason: "order-review", until: null, candidates: [], referenceOffers: [] },
    ]);
    assert.doesNotMatch(JSON.stringify(refunded.result), /dealerBlocks|opt\.kalyanchik|H-20|Kop":\d/);
    assert.match(refunded.text, /част/i);

    const processing = await draftOf(await insertOrder([lineOf(hose, 1200)], { status: PROCESSING }));
    assert.deepEqual([processing.order.disposition, processing.order.reason, processing.order.warnings], ["draft", "processing", ["composition-may-change"]]);
    assert.equal(processing.order.primary.dealerBlocks.length, 1);
    assert.match(processing.text, /склад (замовлення )?ще може змінитися/);
  });

  await t.test("a kept-cost brand is costed by the manual price and the site price is only shown", async () => {
    const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
    const storm = await createSupplier("stormhookah", { priority: 20 });
    const swipe = await createProduct("Суміш Swipe Mango");
    const other = await createProduct("Вугілля");
    await f.products().where("document_id", swipe.documentId).update({ purchase_price: 600 });
    const swipeCards = [await createCard(kalyanchik, { costPrice: 300, brand: "Swipe" }), await createCard(storm, { costPrice: 280, brand: "Swipe" })];
    const otherCards = [await createCard(kalyanchik, { costPrice: 150 }), await createCard(storm, { costPrice: 200 })];
    for (const card of swipeCards) await link(swipe, card);
    for (const card of otherCards) await link(other, card);
    const { order: kept, text: keptText } = await draftOf(await insertOrder([lineOf(swipe, 1000), lineOf(other, 400)]));

    const row = kept.primary.lists.flatMap((list) => list.rows).find(({ name }) => name === swipe.name);
    assert.deepEqual(
      [row.offer.keepCost, row.offer.unitCostKop, row.offer.costKop, row.offer.purchaseKop, row.offer.quality, row.offer.reason, row.offer.referencePriceKop, row.offer.referenceKind],
      [true, 60000, 60000, null, "estimated", "accounting-estimate", 30000, "site-price"]
    );
    assert.ok(row.offer.warnings.includes("site-price-reference"));
    assert.deepEqual([row.backupOffer.keepCost, row.backupOffer.purchaseKop, row.backupOffer.referencePriceKop, row.backupOffer.referenceKind], [true, null, 28000, "site-price"]);
    assert.equal(kept.primary.totals.purchaseKop, null);
    assert.equal(kept.primary.totals.costKop, 75000);
    assert.equal(kept.primary.totals.details.costKop.quality, "estimated");
    assert.ok(keptText.includes("облікова оцінка"));
    assert.ok(keptText.includes("виторг 1 000 грн · валова маржа 400 грн (облікова оцінка) (40%)"), keptText);
    assert.match(keptText, /акці/i);
    assert.equal(kept.comparison?.savingsKop ?? null, null);
    assert.doesNotMatch(keptText, /заощад|дешевший на/i);
    for (const block of kept.primary.dealerBlocks) assert.doesNotMatch(block.text, /грн|оцінк|акці/);
  });

  await t.test("a restock hold and a repeated article ask the operator in the exact words", async () => {
    const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
    const held = await createProduct("Мундштук");
    const twice = await createProduct("Щипці");
    const heldCard = await createCard(kalyanchik, { costPrice: 50 });
    const twiceCard = await createCard(kalyanchik, { costPrice: 70 });
    await link(held, heldCard);
    await link(twice, twiceCard);
    const until = new Date(Date.now() + 5 * HOUR);
    await f.products().where("document_id", held.documentId).update({ restock_held_until: until });
    const { order: asked, text: askedText } = await draftOf(await insertOrder([lineOf(held, 100), lineOf(twice, 100, 2), lineOf(twice, 100, 1)]));

    assert.deepEqual(asked.manual.map((line) => [line.position, line.reason, line.until, line.revenueKop]), [[1, "restock-held", until.toISOString(), 10000]]);
    assert.deepEqual(asked.manual[0].candidates.map((candidate) => [candidate.source, candidate.url, candidate.reason]), [["kalyanchik", heldCard.url, null]]);
    const [row] = asked.primary.lists[0].rows;
    assert.deepEqual([row.quantity, row.lines.map((line) => line.position), row.warnings], [3, [2, 3], ["check-quantity"]]);
    assert.deepEqual(asked.primary.lists[0].demand.map((entry) => [entry.quantity, entry.positions, entry.warnings]), [[3, [2, 3], ["check-quantity"]]]);
    assert.deepEqual([asked.primary.partial, asked.primary.totals.uncoveredRevenueKop, asked.primary.totals.revenueKop], [true, 10000, 30000]);
    assert.deepEqual(asked.primary.dealerBlocks[0].items.map((item) => [item.name, item.quantity]), [[twice.name, 3]]);
    assert.ok(askedText.includes("Уточнити наявність"));
    assert.ok(askedText.includes("Уточнити кількість"));
    assert.equal(asked.primary.dealerBlocks[0].text.includes(heldCard.url), false);
    assert.equal(asked.primary.dealerBlocks[0].text.includes("Уточнити"), false);
  });

  await t.test("a quantity that the numbers cannot carry sends only that order to review", async () => {
    const storm = await createSupplier("stormhookah", { priority: 20 });
    const one = await createProduct("Колба велика");
    const two = await createProduct("Колба мала");
    const sameCode = { model: "ST-SAME", costPrice: 1 };
    await link(one, await createCard(storm, sameCode));
    await link(two, await createCard(storm, sameCode));
    const duplicated = await draftOf(await insertOrder([lineOf(one, 0, Number.MAX_SAFE_INTEGER), lineOf(one, 0, 1)]));
    const combined = await draftOf(await insertOrder([lineOf(one, 0, 2 ** 52), lineOf(two, 0, 2 ** 52)]));
    for (const { order: unsafe, result } of [duplicated, combined]) {
      assert.deepEqual(
        [unsafe.disposition, unsafe.reason, unsafe.manual, unsafe.primary, unsafe.alternative, unsafe.comparison],
        ["review", "lines-invalid", [], null, null, null]
      );
      assert.doesNotMatch(JSON.stringify(result), /ST-SAME|stormhookah|900719925474099|4503599627370496|dealerBlocks/);
    }
    const valid = await draftOf(await insertOrder([lineOf(one, 0, 2 ** 52), lineOf(two, 10, 1)]));
    assert.deepEqual([valid.order.disposition, valid.order.primary.lists[0].demand.map((entry) => entry.quantity)], ["draft", [2 ** 52 + 1]]);
  });
});

test("procurement MCP keeps a pending composition notice out of dealer blocks and the undated list", { skip: SKIP_REASON }, async (t) => {
  const { order } = await controlExample();
  const row = () => f.orders().where("id", order.id);
  t.after(() => row().delete());
  await row().update({ status: PROCESSING, checkout_version: 2, revision: 3, status_changed_at: null });
  const { order: original } = await draftOf(order);
  assert.deepEqual(original.warnings, ["composition-may-change"]);
  assert.ok(original.primary.dealerBlocks.length && original.alternative.dealerBlocks.length);
  await strapi.db.query(PROPOSAL).create({ data: {
    proposalId: "PRIVATE-PROPOSAL", orderDocumentId: order.documentId, state: "pending", revision: 3,
    payload: { command: { kind: "restore" }, proposal: { lines: [{ name: "PRIVATE-ITEM" }] } },
  } });
  const current = await draftOf(order);
  assert.deepEqual(current.order, { ...original, warnings: ["composition-pending"] });
  assert.equal(linesWith(current.text, /зміну складу.*не погоджено.*менеджером/iu).length, 1);
  assert.doesNotMatch(current.text, /composition-pending/);
  await row().update({ status: CONFIRMED });
  const list = await prepared({ confirmedUndated: true });
  assert.deepEqual(list.structuredContent.undated.find(({ orderId }) => orderId === order.id),
    { orderId: order.id, status: CONFIRMED, reason: "confirmation-undated" });
  assert.doesNotMatch(JSON.stringify(list), /composition-pending|змін[аиу] складу/iu);
  await row().update({ status: PROCESSING, revision: 4 });
  assert.deepEqual((await draftOf(order)).order, original);
});

test("procurement MCP omits obsolete Storm codes", { skip: SKIP_REASON }, async () => {
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const product = await createProduct("Кальян");
  const second = await createProduct("Чаша");
  const card = await createCard(storm, { model: "ST-07", costPrice: 2500, evidence: { stormSku: null } });
  const secondCard = await createCard(storm, { model: "ST-07", costPrice: 400, evidence: { stormSku: null } });
  const cheaper = await createCard(kalyanchik, { model: "KX-9", costPrice: 300 });
  await link(product, card);
  await link(second, secondCard);
  await link(second, cheaper);
  const { result, text, order: draft } = await draftOf(await insertOrder([lineOf(product, 4000, 2), lineOf(second, 600)]));

  assert.equal(JSON.stringify(result).includes("ST-07"), false);
  assert.deepEqual(draft.primary.lists.map((list) => list.source), ["storm"]);
  assert.deepEqual(
    draft.primary.lists[0].rows.map((row) => [row.offer.model, row.offer.url, row.offer.unitCostKop, row.offer.warnings]),
    [
      [null, card.url, 250000, ["storm-sku-missing"]],
      [null, secondCard.url, 40000, ["storm-sku-missing"]],
    ]
  );
  assert.deepEqual(draft.primary.lists[0].demand.map((entry) => [entry.model, entry.quantity, entry.positions]), [
    [null, 2, [1]],
    [null, 1, [2]],
  ]);
  const [block] = draft.primary.dealerBlocks;
  assert.deepEqual(block.items, [
    { name: product.name, model: null, color: null, sku: null, quantity: 2, url: card.url },
    { name: second.name, model: null, color: null, sku: null, quantity: 1, url: secondCard.url },
  ]);
  assert.equal(block.text, `${product.name} · 2 шт. · ${card.url}\n${second.name} · 1 шт. · ${secondCard.url}`);
  assert.deepEqual(draft.alternative.dealerBlocks.map((entry) => [entry.source, entry.items.map((item) => item.model)]), [
    ["storm", [null]],
    ["kalyanchik", ["KX-9"]],
  ]);
  assert.equal(draft.comparison.savingsKop, 8000);
  assert.doesNotMatch(JSON.stringify([draft.primary.dealerBlocks, draft.alternative.dealerBlocks]), /storm-sku-missing|Артикул Storm/);
  assert.match(text, /Артикул Storm не вказано/);
});

test("procurement MCP excludes report-only rows from dealer blocks", { skip: SKIP_REASON }, async () => {
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const reporting = await createSupplier("kalyanchik-opt", { priority: 10, mode: "report" });
  const product = await createProduct("Калауд");
  const lonely = await createProduct("Сітка");
  const bought = await createCard(storm, { model: "ST-40", costPrice: 700 });
  const cheaper = await createCard(reporting, { model: "KX-40", costPrice: 500 });
  const onlyReport = await createCard(reporting, { model: "KX-41", costPrice: 90 });
  await link(product, bought);
  await link(product, cheaper);
  await link(lonely, onlyReport);
  const { result, text, order: draft } = await draftOf(await insertOrder([lineOf(product, 1000), lineOf(lonely, 200)]));

  assert.deepEqual(draft.primary.lists.map((list) => [list.source, list.rows.map((row) => row.offer.url)]), [["storm", [bought.url]]]);
  const [row] = draft.primary.lists[0].rows;
  assert.deepEqual(row.referenceOffers.map((offer) => [offer.source, offer.priceKop, offer.reason, offer.url, offer.model]), [
    ["kalyanchik", 50000, "supplier-report-mode", cheaper.url, "KX-40"],
  ]);
  assert.equal(row.backupOffer, null);
  assert.deepEqual([draft.primary.totals.purchaseKop, draft.primary.totals.uncoveredRevenueKop, draft.alternative, draft.comparison], [70000, 20000, null, null]);
  assert.deepEqual(draft.manual.map((line) => [line.position, line.reason, line.referenceOffers.map((offer) => [offer.url, offer.reason])]), [
    [2, "no-eligible-source", [[onlyReport.url, "supplier-report-mode"]]],
  ]);
  assert.deepEqual(draft.primary.dealerBlocks.map((block) => block.source), ["storm"]);
  const blocks = JSON.stringify(draft.primary.dealerBlocks);
  for (const url of [cheaper.url, onlyReport.url]) {
    assert.equal(blocks.includes(url), false);
    assert.equal(text.split(url).length - 1, 1, "the reference link is in the internal reference only");
  }
  assert.doesNotMatch(blocks, /KX-4/);
  assert.equal(JSON.stringify(result.structuredContent).split(cheaper.url).length - 1, 1);
  assert.match(text, /лише звіт/);
});

test("procurement MCP calls a split cheaper only for a confirmed saving", { skip: SKIP_REASON }, async (t) => {
  const CHEAPER = /дешевший поділ/i;
  const NEUTRAL = /варіант із поділом/i;
  const neutral = (sources) => [
    `Варіант із поділом · 2 відправки (${sources.join(", ")})`,
    "Варіант із поділом — внутрішній розрахунок",
    ...sources.map((source) => `${source} — список для копіювання (варіант із поділом):`),
  ];
  const neutralOnly = (text, sources) => {
    assert.deepEqual(linesWith(text, CHEAPER), []);
    assert.doesNotMatch(text, /заощад/i);
    assert.deepEqual(linesWith(text, NEUTRAL), neutral(sources));
  };

  await t.test("a confirmed saving after packing is named, a goods difference alone is not", async () => {
    const { order } = await controlExample();
    const confirmed = await draftOf(order);
    assert.deepEqual(
      [confirmed.order.comparison.basis, confirmed.order.comparison.quality, confirmed.order.comparison.savingsKop],
      ["goodsAndPacking", "confirmed", 8500]
    );
    assert.deepEqual(linesWith(confirmed.text, CHEAPER), [
      "Дешевший поділ · 2 відправки (Storm, Кальянчик)",
      "Дешевший поділ — внутрішній розрахунок",
      "Storm — список для копіювання (дешевший поділ):",
      "Кальянчик — список для копіювання (дешевший поділ):",
    ]);
    assert.match(confirmed.text, /заощадить магазину 85 грн/);
    assert.deepEqual(linesWith(confirmed.text, NEUTRAL), []);

    const goodsOnly = await draftOf(order, { kalyanchik: 20 });
    assert.deepEqual([goodsOnly.order.comparison.basis, goodsOnly.order.comparison.savingsKop], ["goodsOnly", null]);
    neutralOnly(goodsOnly.text, ["Storm", "Кальянчик"]);
    assert.match(goodsOnly.text, /Порівняно лише товари/);
    assert.deepEqual(goodsOnly.order.alternative.dealerBlocks, confirmed.order.alternative.dealerBlocks);
    for (const block of goodsOnly.order.alternative.dealerBlocks) {
      assert.deepEqual(Object.keys(block.items[0]).sort(), ITEM_KEYS);
      assert.ok(goodsOnly.text.includes(`(варіант із поділом):\n${block.text}`), "the label stands above the block, not in it");
      assert.doesNotMatch(block.text, /поділ|варіант/i);
    }
  });

  await t.test("an estimated saving is not named cheaper and every margin that rests on it says so", async () => {
    const { kalyanchik, order } = await controlExample({ kHose: { evidence: { priceScope: "card" } } });
    const { order: draft, text } = await draftOf(order);
    assert.deepEqual([draft.comparison.basis, draft.comparison.quality, draft.comparison.savingsKop], ["goodsAndPacking", "estimated", 8500]);
    neutralOnly(text, ["Storm", "Кальянчик"]);
    assert.match(text, /оцінка, а не підтверджена економія/);

    const [hoseRow, flaskRow] = draft.primary.lists[0].rows;
    assert.deepEqual([hoseRow.offer.quality, hoseRow.offer.reason, hoseRow.marginKop, flaskRow.offer.quality], ["estimated", "card-price", 30000, "confirmed"]);
    assert.ok(text.includes("виторг 1 200 грн · валова маржа 300 грн (оцінка за ціною картки) (25%)"), text);
    assert.ok(text.includes("виторг 800 грн · валова маржа 300 грн (37,5%)"), text);
    assert.ok(text.includes("валова маржа 600 грн (оцінка) (30%)"), "the total of the variant stays an estimate");

    const shared = await createProduct("Шланг зі спільною ціною");
    await link(shared, await createCard(kalyanchik, { costPrice: 900, options: hoseOptions, evidence: { choice: true, priceScope: "card" } }), "Синій");
    const twoLines = await draftOf(await insertOrder([lineOf(shared, 1200), lineOf(shared, 1000, 2)]));
    const [row] = twoLines.order.primary.lists[0].rows;
    assert.deepEqual([row.quantity, row.lines.map((line) => [line.position, line.marginKop]), row.offer.quality], [3, [[1, 30000], [2, 20000]], "estimated"]);
    for (const expected of [
      "виторг 3 200 грн · валова маржа 500 грн (оцінка за ціною картки) (15,63%)",
      "рядок 1: 1 шт. · виторг 1 200 грн · собівартість 900 грн (оцінка за ціною картки) · маржа 300 грн (оцінка за ціною картки) (25%)",
      "рядок 2: 2 шт. · виторг 2 000 грн · собівартість 1 800 грн (оцінка за ціною картки) · маржа 200 грн (оцінка за ціною картки) (10%)",
    ]) {
      assert.ok(twoLines.text.includes(expected), `${expected}\n${twoLines.text}`);
    }
  });

  await t.test("a split shown without a full difference promises nothing", async () => {
    const unread = { evidence: { priceScope: "unknown", checkedCostKop: null, priceCheckedAt: null } };
    const unknown = await controlExample({ kHose: unread, sFlask: { inStock: false } });
    const { order: draft, text } = await draftOf(unknown.order);
    assert.deepEqual([draft.primary.dispatches, draft.primary.totals.purchaseKop, draft.alternative.dispatches], [1, null, 2]);
    assert.equal(draft.comparison.savingsKop, null);
    assert.notEqual(draft.comparison.basis, "goodsAndPacking");
    neutralOnly(text, ["Storm", "Кальянчик"]);

    // The bowl is sold by one dealer only, so one dispatch stays first; its hose has no price there and the flask is cheaper elsewhere.
    const { kalyanchik, hose, flask } = await controlExample({ kHose: unread, sFlask: { costPrice: 400 } });
    const bowl = await createProduct("Чаша");
    await link(bowl, await createCard(kalyanchik, { costPrice: 300 }));
    const part = await draftOf(await insertOrder([lineOf(hose, 1200), lineOf(flask, 800), lineOf(bowl, 500)]));
    assert.deepEqual(
      [part.order.primary.dispatches, part.order.alternative.dispatches, part.order.comparison.basis, part.order.comparison.goodsDeltaKop, part.order.comparison.savingsKop],
      [1, 2, "partial", 10000, null]
    );
    neutralOnly(part.text, ["Storm", "Кальянчик"]);
    assert.match(part.text, /Різницю за всім замовленням не підтверджено.*Часткова різниця за рештою позицій: товари дешевші на 100 грн\./);
  });

  await t.test("a split that loses beside own stock names the dispatches of the first variant", async () => {
    const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
    const { hose, flask } = await controlExample();
    const stocked = await createProduct("Вугілля", { stock: 5 });
    await setOwnStock(strapi, { product: stocked.documentId, ownStock: true });
    await f.products().where("document_id", stocked.documentId).update({ purchase_price: 50 });
    const order = await insertOrder([lineOf(stocked, 100), lineOf(hose, 1200), lineOf(flask, 800)]);
    const { order: loss, text } = await draftOf(order, { kalyanchik: 20, storm: 120 });
    assert.deepEqual([loss.primary.dispatches, loss.primary.lists.map((list) => list.source), loss.alternative], [2, ["own", "kalyanchik"], null]);
    assert.deepEqual([loss.comparison.goodsDeltaKop, loss.comparison.packingDeltaKop, loss.comparison.savingsKop], [10000, -12000, -2000]);
    assert.equal(
      lossLine(text),
      "Поділ на більше відправок не вигідний: товари були б дешевші на 100 грн, але додаткове пакування коштує 120 грн — разом дорожче на 20 грн. Першим лишається основний варіант: 2 відправки."
    );
    assert.deepEqual(linesWith(text, /одна відправка\.|поділ ·|із поділом/i), []);
    assert.equal(loss.primary.dealerBlocks.length, 1);
  });
});

test("procurement MCP keeps the saving of a split beside a price that no variant can avoid", { skip: SKIP_REASON }, async (t) => {
  const CHEAPER = /дешевший поділ/i;
  const SUMS = ["purchaseKop", "costKop", "marginKop", "marginPercent", "afterPackingKop"];
  const unread = { priceScope: "unknown", checkedCostKop: null, priceCheckedAt: null };
  // An earlier run read the dealer card without a colour choice; the latest one had no dealer view and no price.
  const seenPlain = { evidence: { ...unread, choice: null } };
  const neverSeen = { evidence: { ...unread, choice: null, noChoiceBefore: false } };
  const sums = (plan) => SUMS.map((name) => plan.totals[name]);
  const blocksOf = (plan) => Object.fromEntries(plan.dealerBlocks.map((block) => [block.source, block.items.map((item) => item.name)]));
  // The control example and a bowl that only Kalyanchik sells.
  const withBowl = async (bowlCard, changed) => {
    const example = await controlExample(changed);
    const bowl = await createProduct("Чаша");
    const card = await createCard(example.kalyanchik, { model: "KX-33", costPrice: 333, ...bowlCard });
    await link(bowl, card);
    return { ...example, bowl, card, lines: [lineOf(example.hose, 1200), lineOf(example.flask, 800), lineOf(bowl, 500)] };
  };

  await t.test("the split saves a confirmed 85 UAH while every total stays unknown", async () => {
    const { hose, flask, bowl, card, lines } = await withBowl(seenPlain);
    const order = await insertOrder(lines);
    const { snapshot } = await databaseTables();
    const before = await snapshot();
    const { order: draft, text, result } = await draftOf(order);
    assert.deepEqual(await snapshot(), before, "the draft wrote nothing");
    assert.deepEqual(outsideRequests, []);
    const { primary, alternative, comparison } = draft;

    assert.deepEqual(draft.manual, []);
    assert.deepEqual([primary.dispatches, alternative?.dispatches], [1, 2]);
    assert.deepEqual(comparison, {
      basis: "goodsAndPacking",
      goodsDeltaKop: 10000,
      packingDeltaKop: -1500,
      savingsKop: 8500,
      extraDispatches: 1,
      quality: "confirmed",
      reasons: [],
    });
    for (const plan of [primary, alternative]) {
      assert.deepEqual(sums(plan), [null, null, null, null, null]);
      assert.deepEqual(plan.totals.revenueKop, 250000);
      for (const name of SUMS) {
        assert.deepEqual(plan.totals.details[name].missing, [{ source: "kalyanchik", positions: [3], reason: "price-unconfirmed" }], name);
      }
      const row = plan.lists.flatMap((list) => list.rows).find((entry) => entry.name === bowl.name);
      assert.deepEqual(
        [row.offer.source, row.offer.unitCostKop, row.offer.costKop, row.offer.quality, row.offer.reason, row.offer.referencePriceKop, row.offer.referenceKind, row.offer.url],
        ["kalyanchik", null, null, "unknown", "price-unconfirmed", 33300, "previous-price", card.url]
      );
      assert.equal(row.marginKop, null);
      assert.ok(plan.warnings.includes("purchase-unknown") && plan.warnings.includes("cost-unknown"));
    }
    assert.deepEqual(
      [primary, alternative].map((plan) => [plan.totals.details.purchaseKop.knownKop, plan.totals.details.afterPackingKop.knownKop, plan.totals.packingKop]),
      [[140000, 58000, 2000], [130000, 66500, 3500]],
      "the known part of each variant is the control example"
    );
    assert.deepEqual(blocksOf(primary), { kalyanchik: [hose.name, flask.name, bowl.name] }, "the row is still ordered from its dealer");
    assert.deepEqual(blocksOf(alternative), { storm: [hose.name], kalyanchik: [flask.name, bowl.name] });
    assert.deepEqual([primary.lists.length, alternative.lists.length], [1, 2], "and still counts as one dispatch of that dealer");

    assert.deepEqual(linesWith(text, CHEAPER), [
      "Дешевший поділ · 2 відправки (Storm, Кальянчик)",
      "Дешевший поділ — внутрішній розрахунок",
      "Storm — список для копіювання (дешевший поділ):",
      "Кальянчик — список для копіювання (дешевший поділ):",
    ]);
    assert.match(text, /Поділ на 2 відправки заощадить магазину 85 грн після пакування: товари дешевші на 100 грн, пакування дорожче на 15 грн\./);
    assert.ok(text.includes("невідомо (відома частина 1 400 грн)") && text.includes("невідомо (відома частина 1 300 грн)"), text);
    assert.equal(linesWith(text, /^Уточнити: /).length, 2, "each variant asks for the missing price");
    assert.ok(text.includes("ціна невідома: ціну не підтверджено останньою перевіркою · попередня ціна 333 грн"), text);
    assert.ok(text.includes(card.url));
    assert.doesNotMatch(text, UNTRANSLATED);
    assert.equal(result.content[0].text, text);
  });

  await t.test("a tie, a loss and an unknown fee are told as without that row", async () => {
    const { lines } = await withBowl(seenPlain);
    const order = await insertOrder(lines);

    const tie = (await draftOf(order, { kalyanchik: 20, storm: 100 })).order;
    assert.deepEqual([tie.primary.dispatches, tie.alternative, tie.comparison], [1, null, null]);

    const { order: loss, text: lossText } = await draftOf(order, { kalyanchik: 20, storm: 120 });
    assert.equal(loss.alternative, null);
    assert.deepEqual(
      [loss.comparison.goodsDeltaKop, loss.comparison.packingDeltaKop, loss.comparison.savingsKop, loss.comparison.quality, loss.comparison.reasons],
      [10000, -12000, -2000, "confirmed", ["split-loses-after-packing"]]
    );
    assert.match(lossLine(lossText), /разом дорожче на 20 грн\. Першим лишається основний варіант: 1 відправка\.$/);
    assert.doesNotMatch(lossText, /заощад/i);

    const { order: goodsOnly, text: goodsOnlyText } = await draftOf(order, { kalyanchik: 20 });
    assert.deepEqual(
      [goodsOnly.comparison.basis, goodsOnly.comparison.goodsDeltaKop, goodsOnly.comparison.savingsKop, goodsOnly.comparison.reasons],
      ["goodsOnly", 10000, null, ["packing-unknown"]]
    );
    assert.deepEqual(linesWith(goodsOnlyText, CHEAPER), []);
    assert.doesNotMatch(goodsOnlyText, /заощад/i);
    assert.match(goodsOnlyText, /Порівняно лише товари/);
  });

  await t.test("a product only Storm sells makes both dealers needed and the cheaper rows move", async () => {
    const { storm, hose, flask, bowl, lines } = await withBowl(seenPlain);
    const ring = await createProduct("Кільце");
    await link(ring, await createCard(storm, { model: "ST-40", costPrice: 100 }));
    const { order: draft, text } = await draftOf(await insertOrder([...lines, lineOf(ring, 300)]));

    assert.deepEqual([draft.primary.dispatches, draft.alternative, draft.comparison], [2, null, null]);
    assert.deepEqual(blocksOf(draft.primary), { storm: [hose.name, ring.name], kalyanchik: [flask.name, bowl.name] });
    assert.deepEqual([draft.primary.totals.purchaseKop, draft.primary.totals.details.purchaseKop.knownKop], [null, 140000]);
    assert.doesNotMatch(text, /заощад|дешевший поділ/i);
  });

  await t.test("a row whose missing price can move or change its dealer gives no saving", async () => {
    const moving = await withBowl(seenPlain);
    await link(moving.bowl, await createCard(moving.storm, { model: "ST-41", costPrice: 300, ...seenPlain }));
    const both = await draftOf(await insertOrder(moving.lines));
    assert.deepEqual([both.order.primary.dispatches, both.order.alternative, both.order.comparison], [1, null, null], "unknown at both dealers: nothing to rank by");
    assert.doesNotMatch(both.text, /заощад|дешевший поділ/i);

    const priced = await withBowl(seenPlain);
    await link(priced.bowl, await createCard(priced.storm, { model: "ST-42", costPrice: 300 }));
    const pin = await createProduct("Шпилька");
    await link(pin, await createCard(priced.kalyanchik, { model: "KX-50", costPrice: 50 }));
    const one = await draftOf(await insertOrder([...priced.lines, lineOf(pin, 100)]));
    assert.deepEqual(
      [one.order.primary.dispatches, one.order.alternative.dispatches, one.order.comparison.basis, one.order.comparison.goodsDeltaKop, one.order.comparison.savingsKop],
      [1, 2, "partial", 10000, null],
      "the bowl has no price at the first dealer and moves in the split"
    );
    assert.ok(one.order.comparison.reasons.includes("price-unconfirmed"));
    assert.deepEqual(linesWith(one.text, CHEAPER), []);
    assert.doesNotMatch(one.text, /заощад/i);
  });

  await t.test("an estimate of a row that moves keeps the saving an estimate", async () => {
    const { lines } = await withBowl(seenPlain, { kHose: { evidence: { priceScope: "card" } } });
    const { order: draft, text } = await draftOf(await insertOrder(lines));
    assert.deepEqual([draft.comparison.basis, draft.comparison.quality, draft.comparison.savingsKop, draft.comparison.reasons], ["goodsAndPacking", "estimated", 8500, ["card-price"]]);
    assert.deepEqual(linesWith(text, CHEAPER), []);
    assert.match(text, /оцінка, а не підтверджена економія/);
  });

  await t.test("a kept-cost row with one dealer and no accounting cost leaves the saving too", async () => {
    const { kalyanchik, hose, flask } = await controlExample();
    const swipe = await createProduct("Суміш Swipe Mint");
    await f.products().where("document_id", swipe.documentId).update({ purchase_price: null });
    await link(swipe, await createCard(kalyanchik, { model: "SW-1", costPrice: 300, brand: "Swipe" }));
    const { order: draft, text } = await draftOf(await insertOrder([lineOf(hose, 1200), lineOf(flask, 800), lineOf(swipe, 900)]));
    assert.deepEqual([draft.comparison.basis, draft.comparison.quality, draft.comparison.savingsKop, draft.comparison.reasons], ["goodsAndPacking", "confirmed", 8500, []]);
    assert.deepEqual([draft.primary.totals.purchaseKop, draft.primary.totals.costKop, draft.alternative.totals.costKop], [null, null, null]);
    assert.match(text, /заощадить магазину 85 грн/);
  });

  await t.test("the same card never seen by a dealer read waits for a manual check and the rest is exact", async () => {
    const { hose, flask, bowl, card, lines } = await withBowl(neverSeen);
    const { order: draft, text } = await draftOf(await insertOrder(lines));
    const { primary, alternative, comparison } = draft;

    assert.deepEqual(
      draft.manual.map((line) => [line.position, line.name, line.reason, line.candidates.map((candidate) => [candidate.source, candidate.reason, candidate.detail, candidate.url])]),
      [[3, bowl.name, "no-eligible-source", [["kalyanchik", "dealer-card-unchecked", null, card.url]]]]
    );
    assert.deepEqual([primary.totals.purchaseKop, primary.totals.afterPackingKop, alternative.totals.purchaseKop, comparison.savingsKop], [140000, 58000, 130000, 8500]);
    assert.deepEqual([blocksOf(primary), blocksOf(alternative)], [{ kalyanchik: [hose.name, flask.name] }, { storm: [hose.name], kalyanchik: [flask.name] }]);
    assert.equal(JSON.stringify([primary, alternative]).includes(card.url), false, "no list, block or backup rests on the card");
    const [candidateLine] = linesWith(text, /^\s+Кандидат/);
    assert.equal(
      candidateLine.trim(),
      `Кандидат · Кальянчик · картку ще жодного разу не перевірено після дилерського входу: вибір кольору може бути видно лише дилеру — звірте картку вручну · ${card.url}`
    );
    assert.doesNotMatch(text, /333 грн|KX-33/, "the price and the code nobody checked are not shown");
    assert.doesNotMatch(text, UNTRANSLATED);
  });
});

test("procurement MCP waits for a first dealer view of a card without a linked colour", { skip: SKIP_REASON }, async () => {
  const { runSupplier } = require("../src/supplier-watch/run.js");
  const base = HOSTS["kalyanchik-opt"];
  const cardUrl = `${base}10261_chasha_hornet_clay/`;
  const sectionUrl = `${base}component/procurement-first-view/`;
  const productPage = fixture("product-no-options.html")
    .replace(`href="${base}10238_kalyan_hornet_eco_01/" rel="canonical"`, `href="${cardUrl}" rel="canonical"`)
    .replace('name="product_id" value="10238"', 'name="product_id" value="10261"');
  const listing = (signedIn, inner) => `${signedIn ? '<a href="/logout/">Logout</a>' : ""}<main class="catalog-block__right"><div id="catalog-list">
    <div class="productions-slider__card"><a href="${cardUrl}"><span class="prod-name">Чаша Hornet</span></a>${inner}<a class="btn-buy">Купить</a></div></div></main>`;
  const guestListing = listing(false, '<span class="prod-price__opt">1500 грн</span>');
  const plain = listing(true, '<span class="prod-price__opt">РРЦ: 1500 грн <span class="opt-price--close">Ваша цена: 470 грн</span></span>');
  const withChoice = listing(true, `<div class="opt-cat"><span class="prod-price__opt">РРЦ: 1500 грн <span class="opt-price--close">Ваша цена: 470 грн</span>
    <div class="options-category"><select name="option[1]"><option value="7">Blue</option><option value="8">Red</option></select></div></span></div>`);
  let dealerPage = plain;

  const supplier = await strapi.documents(SUPPLIER_UID).create({
    data: { name: "Kalyanchik first view", baseUrl: base, adapter: "kalyanchik-opt", enabled: true, mode: "apply", priority: 10 },
  });
  await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: "Bowls", listingUrl: sectionUrl } });
  const fetched = [];
  const run = async ({ loginFailed = false } = {}) => {
    const result = await runSupplier({
      strapi,
      supplier: supplier.documentId,
      deps: {
        fetchText: async (url) => {
          fetched.push(url);
          return { url, text: url === sectionUrl ? guestListing : productPage };
        },
        sessionFetchText: async (url, options) => {
          fetched.push(url);
          if (options?.form && !loginFailed) return { url, text: "Account" };
          if (options?.form || url === `${base}login/`) return { url, text: fixture("kalyanchik-dealer-login.html") };
          return { url, text: dealerPage };
        },
        env: { KALYANCHIK_DEALER_LOGIN: "test-user", KALYANCHIK_DEALER_PASSWORD: "test-password" },
        refresh: async () => ({ ok: true }),
      },
    });
    assert.equal(result.status, "ok", JSON.stringify(result.reason));
    assert.deepEqual(result.crawl.warnings.map((warning) => warning.code), loginFailed ? ["dealer-login-failed"] : []);
  };
  const UNSEEN = "картку ще жодного разу не перевірено після дилерського входу: вибір кольору може бути видно лише дилеру — звірте картку вручну";
  const REQUIRED = "на картці є варіанти, а точної прив’язки до кольору немає";

  await run({ loginFailed: true });
  const card = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId: "10261" } });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const bowl = await createProduct("Чаша глиняна");
  const cup = await createProduct("Чаша запасна");
  const tongs = await createProduct("Щипці");
  await link(bowl, card);
  await link(cup, card);
  const stormCup = await createCard(storm, { model: "ST-61", costPrice: 520 });
  await link(cup, stormCup);
  const stormTongs = await createCard(storm, { model: "ST-62", costPrice: 90 });
  await link(tongs, stormTongs);
  const order = await insertOrder([lineOf(bowl, 900), lineOf(cup, 900), lineOf(tongs, 200)]);

  const blocksOf = (plan) => Object.fromEntries(plan.dealerBlocks.map((block) => [block.source, block.items.map((item) => item.name)]));
  const candidates = (draft) =>
    draft.manual.map((line) => [line.position, line.name, line.reason, line.candidates.map((candidate) => [candidate.source, candidate.reason, candidate.detail, candidate.url])]);
  const rejected = (draft) =>
    draft.primary.lists.flatMap((list) => list.rows).map((row) => [row.name, row.offer.source, row.rejected.map((candidate) => [candidate.source, candidate.reason, candidate.url])]);
  // Before any dealer view the card is neither bought from nor a backup, and nothing of it is costed.
  const unseen = async (label) => {
    const { order: draft, text } = await draftOf(order);
    assert.deepEqual(candidates(draft), [[1, bowl.name, "no-eligible-source", [["kalyanchik", "dealer-card-unchecked", null, cardUrl]]]], label);
    assert.deepEqual(
      rejected(draft),
      [
        [cup.name, "storm", [["kalyanchik", "dealer-card-unchecked", cardUrl]]],
        [tongs.name, "storm", []],
      ],
      label
    );
    assert.deepEqual([draft.primary.dispatches, blocksOf(draft.primary), draft.alternative, draft.comparison], [1, { storm: [cup.name, tongs.name] }, null, null], label);
    assert.deepEqual([draft.primary.totals.purchaseKop, draft.primary.totals.revenueKop, draft.primary.totals.uncoveredRevenueKop], [61000, 110000, 90000], label);
    assert.deepEqual(draft.primary.lists.flatMap((list) => list.rows).map((row) => row.backupOffer), [null, null], label);
    assert.equal(linesWith(text, /Кандидат/).filter((line) => line.includes(` · ${UNSEEN} · ${cardUrl}`)).length, 1, text);
    assert.equal(linesWith(text, new RegExp(UNSEEN)).length, 2, "the rejection is told beside the row another dealer ships as well");
    assert.doesNotMatch(text, /470 грн|1 500 грн|заощад/, "no price of the card is shown");
    assert.doesNotMatch(text, UNTRANSLATED);
    return text;
  };

  await unseen("a first full run that could not sign in");
  await run({ loginFailed: true });
  await unseen("a second one");

  await run();
  const seen = await draftOf(order);
  assert.deepEqual(candidates(seen.order), []);
  assert.deepEqual(
    blocksOf(seen.order.primary),
    { kalyanchik: [bowl.name, cup.name], storm: [tongs.name] },
    "the bowl is bought at its only dealer and the cup follows it there for 50 UAH less"
  );
  assert.deepEqual([seen.order.primary.totals.purchaseKop, seen.order.alternative, seen.order.comparison], [103000, null, null]);

  await run({ loginFailed: true });
  const kept = await draftOf(order);
  assert.deepEqual(candidates(kept.order), [], "a failed sign-in after a confirmed dealer read keeps the card usable");
  const keptRows = kept.order.primary.lists.flatMap((list) => list.rows).filter((row) => row.offer.source === "kalyanchik");
  assert.deepEqual(
    keptRows.map((row) => [row.name, row.offer.unitCostKop, row.offer.quality, row.offer.reason, row.offer.referencePriceKop, row.offer.referenceKind, row.offer.url]),
    [[bowl.name, null, "unknown", "price-unconfirmed", 47000, "previous-price", cardUrl]]
  );
  assert.equal(kept.order.primary.totals.purchaseKop, null);
  assert.ok(kept.text.includes("ціна невідома: ціну не підтверджено останньою перевіркою · попередня ціна 470 грн"), kept.text);
  assert.doesNotMatch(kept.text, new RegExp(UNSEEN));

  dealerPage = withChoice;
  await run();
  await run({ loginFailed: true });
  const required = await draftOf(order);
  assert.deepEqual(candidates(required.order), [[1, bowl.name, "no-eligible-source", [["kalyanchik", "variant-required", null, cardUrl]]]], "a choice the dealer card showed stays through a failed sign-in");
  assert.equal(linesWith(required.text, /Кандидат/).filter((line) => line.includes(` · ${REQUIRED} · ${cardUrl}`)).length, 1);
  assert.doesNotMatch(required.text, new RegExp(UNSEEN));

  dealerPage = plain;
  await run();
  await run({ loginFailed: true });
  const cleared = await draftOf(order);
  assert.deepEqual(candidates(cleared.order), [], "and a confirmed dealer read without it clears it for the visits after");
  assert.equal(JSON.stringify(cleared.result).includes(supplier.documentId), false);
  assert.ok(fetched.length > 0 && fetched.every((url) => url.startsWith(base)));
});

test("procurement MCP takes no first dealer view from a card that was not read whole", { skip: SKIP_REASON }, async () => {
  const { runSupplier } = require("../src/supplier-watch/run.js");
  const base = HOSTS["kalyanchik-opt"];
  const cardUrl = `${base}10262_chasha_hornet_stone/`;
  const sectionUrl = `${base}component/procurement-cut-card/`;
  const productPage = fixture("product-no-options.html")
    .replace(`href="${base}10238_kalyan_hornet_eco_01/" rel="canonical"`, `href="${cardUrl}" rel="canonical"`)
    .replace('name="product_id" value="10238"', 'name="product_id" value="10262"');
  const listing = (signedIn, inner) => `${signedIn ? '<a href="/logout/">Logout</a>' : ""}<main class="catalog-block__right"><div id="catalog-list">
    <div class="productions-slider__card"><a href="${cardUrl}"><span class="prod-name">Чаша Hornet</span></a>${inner}<a class="btn-buy">Купить</a></div></div></main>`;
  const guestListing = listing(false, '<span class="prod-price__opt">1500 грн</span>');
  const priced = (cost) => `<span class="prod-price__opt">РРЦ: 1500 грн <span class="opt-price--close">Ваша цена: ${cost} грн</span></span>`;
  const plain = (cost) => listing(true, priced(cost));
  const withChoice = listing(true, `<div class="opt-cat"><span class="prod-price__opt">РРЦ: 1500 грн <span class="opt-price--close">Ваша цена: 470 грн</span>
    <div class="options-category"><select name="option[1]"><option value="7">Blue</option><option value="8">Red</option></select></div></span></div>`);
  // The page as far as the dealer price of the card: the response ended before the card did.
  const cut = (cost) => {
    const page = plain(cost);
    return page.slice(0, page.indexOf('<a class="btn-buy">'));
  };
  let dealerPage = cut(470);

  const supplier = await strapi.documents(SUPPLIER_UID).create({
    data: { name: "Kalyanchik cut card", baseUrl: base, adapter: "kalyanchik-opt", enabled: true, mode: "apply", priority: 10 },
  });
  await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: "Bowls", listingUrl: sectionUrl } });
  const run = async ({ loginFailed = false } = {}) => {
    const result = await runSupplier({
      strapi,
      supplier: supplier.documentId,
      deps: {
        fetchText: async (url) => ({ url, text: url === sectionUrl ? guestListing : productPage }),
        sessionFetchText: async (url, options) => {
          if (options?.form && !loginFailed) return { url, text: "Account" };
          if (options?.form || url === `${base}login/`) return { url, text: fixture("kalyanchik-dealer-login.html") };
          return { url, text: dealerPage };
        },
        env: { KALYANCHIK_DEALER_LOGIN: "test-user", KALYANCHIK_DEALER_PASSWORD: "test-password" },
        refresh: async () => ({ ok: true }),
      },
    });
    assert.equal(result.status, "ok", JSON.stringify(result.reason));
    assert.deepEqual(result.crawl.warnings.map((warning) => warning.code), loginFailed ? ["dealer-login-failed"] : []);
  };
  const UNSEEN = "картку ще жодного разу не перевірено після дилерського входу: вибір кольору може бути видно лише дилеру — звірте картку вручну";
  const REQUIRED = "на картці є варіанти, а точної прив’язки до кольору немає";

  await run({ loginFailed: true });
  const card = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId: "10262" } });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const bowl = await createProduct("Чаша кам’яна");
  const tongs = await createProduct("Щипці довгі");
  await link(bowl, card);
  await link(tongs, await createCard(storm, { model: "ST-63", costPrice: 90 }));
  const order = await insertOrder([lineOf(bowl, 900), lineOf(tongs, 200)]);

  const blocksOf = (plan) => Object.fromEntries(plan.dealerBlocks.map((block) => [block.source, block.items.map((item) => item.name)]));
  const candidates = (draft) => draft.manual.map((line) => [line.name, line.reason, line.candidates.map((candidate) => [candidate.source, candidate.reason, candidate.url])]);
  // The card waits for a manual check with its link; nothing of it is bought, costed or copied.
  const waiting = async (reason, words, label) => {
    const { order: draft, text } = await draftOf(order);
    assert.deepEqual(candidates(draft), [[bowl.name, "no-eligible-source", [["kalyanchik", reason, cardUrl]]]], label);
    assert.deepEqual([blocksOf(draft.primary), draft.primary.totals.purchaseKop, draft.primary.totals.uncoveredRevenueKop], [{ storm: [tongs.name] }, 9000, 90000], label);
    assert.equal(linesWith(text, /Кандидат/).filter((line) => line.includes(` · ${words} · ${cardUrl}`)).length, 1, text);
    assert.doesNotMatch(text, /470 грн|1 500 грн|заощад/, "no price of the card is shown");
    assert.doesNotMatch(text, UNTRANSLATED);
  };

  await run();
  await waiting("dealer-card-unchecked", UNSEEN, "a card cut after its dealer price is no dealer view");
  await run({ loginFailed: true });
  await waiting("dealer-card-unchecked", UNSEEN, "nor is it one for the failed sign-in after it");

  dealerPage = withChoice;
  await run();
  await waiting("variant-required", REQUIRED, "the whole card shows a choice");
  dealerPage = cut(470);
  await run();
  await waiting("variant-required", REQUIRED, "a cut card without the choice takes it back for nobody");
  await run({ loginFailed: true });
  await waiting("variant-required", REQUIRED, "and neither does the failed sign-in after it");

  dealerPage = plain(470);
  await run();
  const seen = await draftOf(order);
  assert.deepEqual(candidates(seen.order), [], "the whole card without a choice is the dealer view");
  assert.deepEqual([blocksOf(seen.order.primary), seen.order.primary.totals.purchaseKop], [{ kalyanchik: [bowl.name], storm: [tongs.name] }, 56000]);

  dealerPage = cut(450);
  await run();
  const kept = await draftOf(order);
  assert.deepEqual(candidates(kept.order), [], "a cut card after it keeps the card usable");
  const [row] = kept.order.primary.lists.flatMap((list) => list.rows).filter((entry) => entry.offer.source === "kalyanchik");
  assert.deepEqual(
    [row.name, row.offer.unitCostKop, row.offer.quality, row.offer.reason, row.offer.referencePriceKop, row.offer.referenceKind, row.offer.url],
    [bowl.name, null, "unknown", "price-unconfirmed", 45000, "previous-price", cardUrl],
    "the price of the cut card is not a checked price"
  );
  assert.equal(kept.order.primary.totals.purchaseKop, null);
  assert.ok(kept.text.includes("ціна невідома: ціну не підтверджено останньою перевіркою · попередня ціна 450 грн"), kept.text);
  assert.equal(JSON.stringify(kept.result).includes(supplier.documentId), false);
});

test("procurement MCP hides a SKU and a card price that a cut copy of the dealer card disputes", { skip: SKIP_REASON }, async () => {
  const { runSupplier } = require("../src/supplier-watch/run.js");
  const base = HOSTS["kalyanchik-opt"];
  const cardUrl = `${base}10263_shlang_hornet_stone/`;
  const sectionUrl = `${base}component/procurement-cut-copy/`;
  const selector =
    '<div class="one-card__color"><span>Вид</span><ul><li><a href="javascript:void(0);" title="Синий"><input type="radio" name="option[1]" value="7"/></a></li></ul></div>';
  const productPage = fixture("product-no-options.html")
    .replace(`href="${base}10238_kalyan_hornet_eco_01/" rel="canonical"`, `href="${cardUrl}" rel="canonical"`)
    .replace('name="product_id" value="10238"', 'name="product_id" value="10263"')
    .replace('<input type="hidden" name="product_id"', `${selector}<input type="hidden" name="product_id"`);
  const guestListing = `<main class="catalog-block__right"><div id="catalog-list">
    <div class="productions-slider__card"><a href="${cardUrl}"><span class="prod-name">Шланг Hornet</span></a><span class="prod-price__opt">1500 грн</span><a class="btn-buy">Купить</a></div></div></main>`;
  // One dealer card with its colour table; `end` is its own closing tag as far as the response carried it.
  const card = (sku, note = "", end = "</div>") => `
    <div class="productions-slider__card"><a href="${cardUrl}"><span class="prod-name">Шланг Hornet</span></a>
      <div class="opt-cat"><span class="prod-price__opt">РРЦ: 1500 грн <span class="opt-price--close">Ваша цена: 470 грн</span>
        <div class="options-category">${note}<table><tr><th>Цвет</th><th>Артикул</th></tr><tr><td>Синий</td><td>${sku}</td></tr></table></div>
        <a class="btn-buy">Купить</a></span></div>
    ${end}`;
  const listing = (...cards) => `<a href="/logout/">Logout</a><main class="catalog-block__right"><div id="catalog-list">${cards.join("")}`;
  const cut = (sku, note) => {
    const copy = card(sku, note);
    return copy.slice(0, copy.indexOf("</table></div>") + "</table></div>".length);
  };
  const surcharge = "<span>Доплата +20 грн</span>";
  // The copy as far as `mark`, inside its colour table; `turn` puts the SKU column first.
  const cutAt = (copy, mark) => {
    assert.ok(copy.includes(mark), mark);
    return copy.slice(0, copy.indexOf(mark) + mark.length);
  };
  const turn = (copy) =>
    copy.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>Синий<\/td><td>(\d*)<\/td>/, "<td>$1</td><td>Синий</td>");
  let dealerPage = listing(card("817"));

  const supplier = await strapi.documents(SUPPLIER_UID).create({
    data: { name: "Kalyanchik cut copy", baseUrl: base, adapter: "kalyanchik-opt", enabled: true, mode: "apply", priority: 10 },
  });
  await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: "Hoses", listingUrl: sectionUrl } });
  const run = async () => {
    const result = await runSupplier({
      strapi,
      supplier: supplier.documentId,
      deps: {
        fetchText: async (url) => ({ url, text: url === sectionUrl ? guestListing : productPage }),
        sessionFetchText: async (url, options) => {
          if (options?.form) return { url, text: "Account" };
          if (url === `${base}login/`) return { url, text: fixture("kalyanchik-dealer-login.html") };
          return { url, text: dealerPage };
        },
        env: { KALYANCHIK_DEALER_LOGIN: "test-user", KALYANCHIK_DEALER_PASSWORD: "test-password" },
        refresh: async () => ({ ok: true }),
      },
    });
    assert.deepEqual([result.status, result.crawl.warnings], ["ok", []], JSON.stringify(result.reason));
  };

  await run();
  const item = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId: "10263" } });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const hose = await createProduct("Шланг кам’яний");
  const tongs = await createProduct("Щипці короткі");
  await link(hose, item, "Синий");
  await link(tongs, await createCard(storm, { model: "ST-64", costPrice: 90 }));
  const order = await insertOrder([lineOf(hose, 900), lineOf(tongs, 200)]);
  const { snapshot } = await databaseTables();

  // What the draft says of the hose after a run on `page`: its dealer line, its price and the sum of the purchase.
  const after = async (page) => {
    dealerPage = page;
    await run();
    const before = await snapshot();
    const { result, order: draft, text } = await draftOf(order);
    assert.deepEqual(await snapshot(), before, "the draft writes nothing");
    assert.deepEqual(draft.manual, []);
    const [block] = draft.primary.dealerBlocks.filter(({ source }) => source === "kalyanchik");
    const [row] = draft.primary.lists.flatMap((list) => list.rows).filter((entry) => entry.offer.source === "kalyanchik");
    assert.deepEqual(block.items.map(({ name, color, quantity, url }) => [name, color, quantity, url]), [[hose.name, "Синий", 1, cardUrl]], "the line stays with its dealer");
    assert.doesNotMatch(JSON.stringify(result), PROTECTED);
    assert.doesNotMatch(text, UNTRANSLATED);
    return {
      text,
      block: block.text,
      seen: [block.items[0].sku, row.offer.colorSku, row.offer.skuStatus, row.offer.unitCostKop, row.offer.quality, row.offer.reason, draft.primary.totals.purchaseKop],
    };
  };
  const verified = ["817", "817", "verified", 47000, "estimated", "card-price", 56000];
  const disputedSku = [null, null, "review", 47000, "estimated", "card-price", 56000];
  const REVIEW = "Артикул кольору потребує звірки";
  const COLOUR_PRICE = "потрібна ціна конкретного кольору";

  const whole = await after(listing(card("817")));
  assert.deepEqual(whole.seen, verified);
  assert.match(whole.block, /817/);
  const same = await after(listing(card("817"), cut("817")));
  assert.deepEqual([same.seen, same.block], [verified, whole.block], "a cut copy that shows the same changes nothing");

  const charged = await after(listing(card("817"), cut("817", surcharge)));
  assert.deepEqual(charged.seen, ["817", "817", "verified", null, "unknown", "variant-price-required", null], "a surcharge on the cut copy takes the card price out of the sums");
  assert.equal(charged.block, whole.block, "and leaves the dealer line with its SKU");
  assert.ok(charged.text.includes(COLOUR_PRICE), charged.text);
  assert.doesNotMatch(charged.text, new RegExp(REVIEW));

  const renumbered = await after(listing(card("817"), cut("818")));
  assert.deepEqual(renumbered.seen, disputedSku, "another SKU on the cut copy leaves the card price and takes the SKU out");
  assert.doesNotMatch(renumbered.block, /81[78]/, "neither SKU reaches the dealer");
  assert.ok(renumbered.text.includes(REVIEW), renumbered.text);
  assert.doesNotMatch(renumbered.text, new RegExp(COLOUR_PRICE));

  const both = await after(listing(card("817"), cut("818", surcharge)));
  assert.deepEqual(both.seen, [null, null, "review", null, "unknown", "variant-price-required", null], "both at once do both");
  assert.equal(both.block, renumbered.block);
  assert.ok(both.text.includes(REVIEW) && both.text.includes(COLOUR_PRICE), both.text);

  const UNCONFIRMED = "ціну не підтверджено останньою перевіркою";
  for (const first of [card("817"), turn(card("817"))]) {
    const openSku = await after(listing(first, cutAt(card("818"), "<td>Синий</td><td>818")));
    assert.deepEqual([openSku.seen, openSku.block], [verified, whole.block], "a SKU cell of the copy that was not closed disputes nothing");
    for (const piece of [cutAt(card("818"), "<td>818</td>"), cutAt(turn(card("818")), "<td>818</td><td>Синий</td>")]) {
      const closed = await after(listing(first, piece));
      assert.deepEqual(closed.seen, disputedSku, "another SKU with both cells closed takes the SKU out before the row ends");
      assert.doesNotMatch(closed.block, /81[78]/, "neither SKU reaches the dealer");
      assert.ok(closed.text.includes(REVIEW) && !closed.text.includes(COLOUR_PRICE) && !closed.text.includes(UNCONFIRMED), closed.text);
    }
    for (const piece of [cutAt(turn(card("817")), "<td>817</td>"), cutAt(turn(card("817")), "<td>81"), cutAt(turn(card("818")), "<td>818</td>")]) {
      const alone = await after(listing(first, piece));
      assert.deepEqual([alone.seen, alone.block], [verified, whole.block], "a SKU of a row left open is no amount and names no colour");
    }
    const chargedOpen = await after(listing(first, cutAt(turn(card("817", surcharge)), "<td>817</td>")));
    assert.deepEqual(chargedOpen.seen, ["817", "817", "verified", null, "unknown", "variant-price-required", null], "a surcharge before such a row asks for the price of the colour");
    assert.ok(chargedOpen.text.includes(COLOUR_PRICE) && !chargedOpen.text.includes(UNCONFIRMED), chargedOpen.text);
    const unclearOpen = await after(listing(first, cutAt(turn(card("817", "<span>170 грн</span>")), "<td>817</td>")));
    assert.deepEqual(unclearOpen.seen, ["817", "817", "verified", null, "unknown", "price-unconfirmed", null], "an unclear amount before it leaves the price unconfirmed");
    assert.ok(unclearOpen.text.includes(UNCONFIRMED) && !unclearOpen.text.includes(COLOUR_PRICE), unclearOpen.text);
    assert.equal(unclearOpen.block, whole.block);
  }

  const filled = await after(listing(card(""), cut("817")));
  assert.deepEqual(filled.seen, [null, null, "missing", 47000, "estimated", "card-price", 56000], "the cut copy fills no SKU the whole card lacks");
  assert.ok(filled.text.includes("Артикул кольору не вказано"), filled.text);
  assert.doesNotMatch(filled.block, /817/);

  const open = await after(listing(card("817", "", "</div ")));
  assert.deepEqual(open.seen, [null, null, "review", null, "unknown", "price-unconfirmed", null], "a card whose closing tag has no bracket confirms no SKU and no price");
  assert.ok(open.text.includes("попередня ціна 470 грн"), open.text);
  assert.doesNotMatch(open.block, /817/);

  const back = await after(listing(card("817", "", "</div >")));
  assert.deepEqual([back.seen, back.block], [verified, whole.block], "the whole card alone stands as before, with nothing left of the disputes");
});

test("procurement MCP marks the estimates of a row whose total is out of range", { skip: SKIP_REASON }, async () => {
  const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const grn = (uah) => `${String(uah).replace(/\B(?=(\d{3})+$)/g, " ")} грн`;
  // Two lines of one product: the cost of each fits the numbers, the cost of both together does not.
  const overflowing = async (product, unitUah) => {
    const count = Math.floor(Number.MAX_SAFE_INTEGER / (unitUah * 100));
    const { order: draft, text } = await draftOf(await insertOrder([lineOf(product, 1200), lineOf(product, 0, count)]));
    const [row] = draft.primary.lists[0].rows;
    const { totals } = draft.primary;
    assert.deepEqual(
      [row.offer.unitCostKop, row.offer.costKop, row.offer.quality, row.offer.reason, row.marginKop],
      [unitUah * 100, null, "unknown", "amount-out-of-range", null]
    );
    assert.deepEqual(row.lines.map((line) => [line.quantity, line.costKop, line.marginKop]), [
      [1, unitUah * 100, (1200 - unitUah) * 100],
      [count, unitUah * 100 * count, -unitUah * 100 * count],
    ]);
    assert.deepEqual(
      [totals.costKop, totals.marginKop, totals.details.costKop.quality, totals.details.costKop.missing.map((entry) => entry.reason)],
      [null, null, "unknown", ["amount-out-of-range"]]
    );
    assert.ok(draft.primary.warnings.includes("cost-unknown"));
    assert.ok(text.includes("виторг 1 200 грн · валова маржа невідомо"), text);
    assert.ok(text.includes("собівартість невідомо"), text);
    const [clarify] = linesWith(text, /^Уточнити: /);
    assert.ok(clarify.slice("Уточнити: ".length, -1).split("; ").includes("сума поза межами розрахунку"), clarify);
    return {
      count,
      lines: linesWith(text, /^\s*рядок \d+: /).map((line) => line.trim()),
      prices: linesWith(text, /за шт\.|ціна невідома/).map((line) => line.trim()),
    };
  };
  // The unit price and how it was taken, then the total that the numbers cannot carry, said with its reason.
  const priced = (unit) => `${unit} · разом невідомо: сума поза межами розрахунку`;
  const expected = (unitUah, count, mark) => [
    `рядок 1: 1 шт. · виторг 1 200 грн · собівартість ${grn(unitUah)}${mark} · маржа ${grn(1200 - unitUah)}${mark} (${((1200 - unitUah) / 12).toFixed(0)}%)`,
    `рядок 2: ${count} шт. · виторг 0 грн · собівартість ${grn(unitUah * count)}${mark} · маржа −${grn(unitUah * count)}${mark}`,
  ];

  const shared = await createProduct("Шланг зі спільною ціною");
  await link(shared, await createCard(kalyanchik, { costPrice: 900, options: hoseOptions, evidence: { choice: true, priceScope: "card" } }), "Синій");
  const card = await overflowing(shared, 900);
  assert.deepEqual(card.lines, expected(900, card.count, " (оцінка за ціною картки)"));
  assert.equal(card.prices.length, 1);
  assert.ok(card.prices[0].startsWith(`${priced("900 грн за шт. — оцінка за ціною картки (спільна ціна для всіх кольорів)")} · ціну перевірено `), card.prices[0]);

  // The accounting price of a kept-cost brand is the estimate even when the card shows one price for every colour.
  const swipe = await createProduct("Суміш Swipe Lime");
  await f.products().where("document_id", swipe.documentId).update({ purchase_price: 600 });
  const swipeCard = await createCard(kalyanchik, { costPrice: 300, brand: "Swipe", options: hoseOptions, evidence: { choice: true, priceScope: "card" } });
  await link(swipe, swipeCard, "Синій");
  const kept = await overflowing(swipe, 600);
  assert.deepEqual(kept.lines, expected(600, kept.count, " (облікова оцінка)"));
  // The site price of the kept-cost card stays a reference beside the accounting price and is never the unit price.
  assert.equal(kept.prices.length, 1);
  assert.ok(
    kept.prices[0].startsWith(
      `${priced("600 грн за шт. — облікова оцінка; скільки сплатимо дилеру, невідомо")} · ціна на сайті дилера 300 грн — лише довідка: `
    ),
    kept.prices[0]
  );
  assert.doesNotMatch(kept.prices[0], /300 грн за шт\./);

  const exact = await createProduct("Колба з підтвердженою ціною");
  await link(exact, await createCard(kalyanchik, { costPrice: 900 }));
  const confirmed = await overflowing(exact, 900);
  assert.deepEqual(confirmed.lines, expected(900, confirmed.count, ""));
  assert.equal(confirmed.prices.length, 1);
  assert.ok(confirmed.prices[0].startsWith(`${priced("900 грн за шт. — підтверджена дилерська ціна цього варіанта")} · ціну перевірено `), confirmed.prices[0]);

  const stocked = await createProduct("Чаша зі складу", { stock: 5 });
  await setOwnStock(strapi, { product: stocked.documentId, ownStock: true });
  await f.products().where("document_id", stocked.documentId).update({ purchase_price: 900 });
  const own = await overflowing(stocked, 900);
  assert.deepEqual(own.lines, expected(900, own.count, ""));
  assert.deepEqual(own.prices, [priced("облікова собівартість 900 грн за шт.")]);

  // A price the last check did not confirm has no unit price to show, whatever the quantity.
  const unread = await createProduct("Колба без ціни");
  await link(unread, await createCard(kalyanchik, { costPrice: 900, evidence: { priceScope: "unknown", checkedCostKop: null, priceCheckedAt: null } }));
  const unknown = await draftOf(await insertOrder([lineOf(unread, 1200), lineOf(unread, 0, 2)]));
  const [unknownRow] = unknown.order.primary.lists[0].rows;
  assert.deepEqual([unknownRow.offer.unitCostKop, unknownRow.offer.quality, unknownRow.offer.reason], [null, "unknown", "price-unconfirmed"]);
  const [unknownPrice, ...otherPrices] = linesWith(unknown.text, /за шт\.|ціна невідома/).map((line) => line.trim());
  assert.deepEqual(otherPrices, []);
  assert.ok(unknownPrice.startsWith("ціна невідома: ціну не підтверджено останньою перевіркою · попередня ціна 900 грн — "), unknownPrice);
  assert.doesNotMatch(unknown.text, /за шт\.|разом невідомо|поза межами/);
});

test("procurement MCP shows SKU warnings on reference offers", { skip: SKIP_REASON }, async () => {
  const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const reporting = await createSupplier("kalyanchik-opt", { priority: 5, mode: "report" });
  const blue = (skuStatus) => [{ optionId: "7", name: "Синій", colorSku: null, skuStatus }];
  const coloured = (supplier, evidence) => createCard(supplier, { options: hoseOptions, evidence: { choice: true, ...evidence } });

  const stocked = await createProduct("Шланг складський", { stock: 5 });
  const noSku = await coloured(kalyanchik, { tableCheckedAt: CHECKED, colors: blue("missing") });
  const noCode = await createCard(storm, { evidence: { stormSku: null } });
  await link(stocked, noSku, "Синій");
  await link(stocked, noCode);
  await setOwnStock(strapi, { product: stocked.documentId, ownStock: true });

  const bought = await createProduct("Шланг дилерський");
  const unread = await coloured(reporting, {});
  await link(bought, await createCard(storm, { model: "ST-55" }));
  await link(bought, unread, "Синій");

  const shownOnly = await createProduct("Шланг довідковий");
  const disputed = await coloured(reporting, { tableCheckedAt: CHECKED, colors: blue("review") });
  await link(shownOnly, disputed, "Синій");

  const { order: draft, text } = await draftOf(await insertOrder([lineOf(stocked, 500), lineOf(bought, 700), lineOf(shownOnly, 300)]));
  const rows = draft.primary.lists.flatMap((list) => list.rows);
  const references = (name) => rows.find((row) => row.name === name).referenceOffers.map((offer) => [offer.url, offer.skuStatus, offer.warnings]);
  assert.deepEqual(references(stocked.name), [
    [noSku.url, "missing", ["color-sku-missing"]],
    [noCode.url, null, ["storm-sku-missing"]],
  ]);
  assert.deepEqual(references(bought.name), [[unread.url, "review", ["color-sku-review"]]]);
  assert.deepEqual(draft.manual.map((line) => [line.name, line.referenceOffers.map((offer) => [offer.url, offer.warnings])]), [
    [shownOnly.name, [[disputed.url, ["color-sku-review"]]]],
  ]);
  const referenceLine = (card) => linesWith(text, /Довідка/).find((line) => line.includes(card.url));
  assert.match(referenceLine(noSku), /Артикул кольору не вказано/);
  assert.match(referenceLine(unread), /Артикул кольору потребує звірки/);
  assert.match(referenceLine(disputed), /Артикул кольору потребує звірки/);
  assert.equal(referenceLine(noCode).split("Артикул Storm не вказано").length - 1, 1, "a warning is said once");
  assert.doesNotMatch(JSON.stringify(draft.primary.dealerBlocks), /Артикул|sku-/);
});

test("procurement MCP calls the shared card price of a reference an estimate", { skip: SKIP_REASON }, async () => {
  const { setOwnStock } = require("../src/supplier-watch/own-stock.js");
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const reporting = await createSupplier("kalyanchik-opt", { priority: 5, mode: "report" });
  const coloured = (supplier, costPrice, evidence = {}) =>
    createCard(supplier, { costPrice, options: hoseOptions, evidence: { choice: true, priceScope: "card", ...evidence } });
  const estimate = (uah) => ` · ${uah} грн за шт. — оцінка за ціною картки (спільна ціна для всіх кольорів) · `;

  const stocked = await createProduct("Шланг складський", { stock: 5 });
  const ownShared = await coloured(kalyanchik, 130);
  const ownExact = await createCard(storm, { costPrice: 190 });
  await link(stocked, ownShared, "Синій");
  await link(stocked, ownExact);
  await setOwnStock(strapi, { product: stocked.documentId, ownStock: true });
  await f.products().where("document_id", stocked.documentId).update({ purchase_price: 100 });

  const bought = await createProduct("Шланг дилерський");
  const chosen = await createCard(storm, { model: "ST-56", costPrice: 700 });
  const reportShared = await coloured(reporting, 110);
  await link(bought, chosen);
  await link(bought, reportShared, "Синій");

  const shownOnly = await createProduct("Шланг довідковий");
  const manualShared = await coloured(reporting, 95);
  await link(shownOnly, manualShared, "Червоний");

  const unread = await createProduct("Шланг без свіжої ціни");
  const stale = await coloured(reporting, 90, { checkedCostKop: null, priceCheckedAt: null });
  await link(unread, stale, "Синій");

  const unpriced = await createProduct("Шланг без ціни варіанта");
  const required = await coloured(reporting, 80, { priceScope: "variantRequired" });
  await link(unpriced, required, "Синій");

  const swipe = await createProduct("Суміш Swipe Mango", { stock: 5 });
  const kept = await coloured(kalyanchik, 300);
  await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { documentId: kept.documentId }, data: { brand: "Swipe" } });
  await link(swipe, kept, "Синій");
  await setOwnStock(strapi, { product: swipe.documentId, ownStock: true });
  await f.products().where("document_id", swipe.documentId).update({ purchase_price: 600 });

  const lines = [lineOf(stocked, 500), lineOf(bought, 900), lineOf(shownOnly, 300), lineOf(unread, 200), lineOf(unpriced, 150), lineOf(swipe, 1000)];
  const order = await insertOrder(lines);
  const { order: draft, text, result } = await draftOf(order);
  const rows = draft.primary.lists.flatMap((list) => list.rows);
  const referencesOf = (entry) => entry.referenceOffers.map((offer) => [offer.url, offer.priceKop, offer.previousPriceKop, offer.priceScope, offer.keepCost, offer.reason]);
  const rowOf = (product) => rows.find((row) => row.name === product.name);
  assert.deepEqual(referencesOf(rowOf(stocked)), [
    [ownShared.url, 13000, null, "card", false, "own-stock"],
    [ownExact.url, 19000, null, "variant", false, "own-stock"],
  ]);
  assert.deepEqual(referencesOf(rowOf(bought)), [[reportShared.url, 11000, null, "card", false, "supplier-report-mode"]]);
  assert.deepEqual(referencesOf(rowOf(swipe)), [[kept.url, 30000, null, "card", true, "own-stock"]]);
  assert.deepEqual(draft.manual.map((line) => [line.name, referencesOf(line)]), [
    [shownOnly.name, [[manualShared.url, 9500, null, "card", false, "supplier-report-mode"]]],
    [unread.name, [[stale.url, null, 9000, "unknown", false, "supplier-report-mode"]]],
    [unpriced.name, [[required.url, null, null, "variantRequired", false, "supplier-report-mode"]]],
  ]);

  const referenceLine = (card) => {
    const lines = linesWith(text, /Довідка \(не входить у розрахунок\)/).filter((line) => line.includes(card.url));
    assert.equal(lines.length, 1, card.url);
    return lines[0];
  };
  assert.ok(referenceLine(ownShared).includes(estimate(130)), referenceLine(ownShared));
  assert.ok(referenceLine(reportShared).includes(estimate(110)), referenceLine(reportShared));
  assert.ok(referenceLine(manualShared).includes(estimate(95)), referenceLine(manualShared));
  // A price of one variant, a price no check confirmed, no price at all and the site price of a kept-cost brand read as before.
  assert.ok(referenceLine(ownExact).includes(" · 190 грн за шт. · "), referenceLine(ownExact));
  assert.ok(referenceLine(stale).includes(" · попередня ціна 90 грн за шт., не підтверджена · "), referenceLine(stale));
  assert.ok(referenceLine(required).includes(" · ціна невідома · "), referenceLine(required));
  assert.ok(referenceLine(kept).includes(" · 300 грн за шт. · ціна на сайті дилера — лише довідка"), referenceLine(kept));
  for (const card of [ownExact, stale, required, kept]) assert.doesNotMatch(referenceLine(card), /оцінка за ціною картки/);

  // The estimate of a reference is in no sum, no choice and no text for a dealer.
  assert.deepEqual(rows.map((row) => [row.name, row.offer.source, row.offer.unitCostKop, row.offer.quality]), [
    [stocked.name, "own", 10000, "confirmed"],
    [swipe.name, "own", 60000, "confirmed"],
    [bought.name, "storm", 70000, "confirmed"],
  ]);
  assert.deepEqual([draft.primary.totals.purchaseKop, draft.primary.totals.costKop, draft.primary.totals.details.costKop.quality], [70000, 140000, "confirmed"]);
  assert.deepEqual([draft.alternative, draft.comparison], [null, null]);
  assert.deepEqual(draft.primary.dealerBlocks.map((block) => block.source), ["storm"]);
  const blocks = JSON.stringify(draft.primary.dealerBlocks);
  assert.doesNotMatch(blocks, /оцінка|за шт\./);
  for (const card of [ownShared, reportShared, manualShared, stale, required, kept]) {
    assert.equal(blocks.includes(card.url), false);
    assert.equal(JSON.stringify(result.structuredContent).split(card.url).length - 1, 1);
  }
});

test("procurement MCP says every reason in Ukrainian", { skip: SKIP_REASON }, async () => {
  const DAY = 24 * HOUR;
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const before = new Date(FULL.getTime() - DAY);
  const of = async (fields = {}, option = null, supplier = kalyanchik) => {
    const product = await createProduct("Товар");
    const card = await createCard(supplier, fields);
    await link(product, card, option);
    return product;
  };
  const cases = [
    [await of({ state: "gone", stateBeforeGone: "linked" }), "out", "supplier-gone", "картка зникла з каталогу постачальника"],
    [await of({ inStock: false }), "out", "supplier-out-of-stock", "картка постачальника показує, що товару немає"],
    [await of({ options: hoseOptions }, "Зелений"), "out", "option-not-listed", "цього кольору немає серед варіантів картки"],
    [await of({}, "Синій"), "unknown", "options-missing", "картка не показує варіантів, тож наявність кольору невідома"],
    [await of({ inStock: null }), "unknown", "stock-unknown", "наявність невідома"],
    [await of({ lastPageError: { at: SEEN.toISOString(), status: 500 } }), "unknown", "page-error", "сторінку картки не вдалося прочитати"],
    [await of({ lastPageAt: before }), "unknown", "page-not-read-this-run", "останній повний обхід не прочитав сторінку картки"],
    [await of({ lastSeenAt: before, lastPageAt: before }), "unknown", "not-seen-this-run", "останній повний обхід картку не перевірив"],
    [await of({ state: "ignored", ignoredBy: "person" }), "item-ignored", null, "картку ігноруємо за ручною позначкою"],
    [await of({}, null, await createSupplier("kalyanchik-opt", { enabled: false })), "supplier-disabled", null, "постачальника вимкнено"],
    [
      await of({}, null, await createSupplier("kalyanchik-opt", { lastFullRunAt: new Date(Date.now() - 16 * DAY), lastRunAt: new Date(Date.now() - 16 * DAY) })),
      "unknown",
      "full-run-too-old",
      "останній повний обхід застарів",
    ],
    [
      await of({}, null, await createSupplier("kalyanchik-opt", { lastFullRunStatus: "failed", lastRunStatus: "failed" })),
      "unknown",
      "no-successful-full-run",
      "немає успішного повного обходу",
    ],
  ];
  const { order: draft, text } = await draftOf(await insertOrder(cases.map(([product]) => lineOf(product, 100))));
  assert.deepEqual(
    draft.manual.map((line) => [line.reason, ...line.candidates.map((candidate) => [candidate.reason, candidate.detail])]),
    cases.map(([, reason, detail]) => ["no-eligible-source", [reason, detail]])
  );
  for (const [, , , label] of cases) assert.equal(linesWith(text, /^\s+Кандидат/).filter((line) => line.includes(` · ${label} · `)).length, 1, label);
  assert.doesNotMatch(text, UNTRANSLATED);

  // Every code the answer may carry has its own words: the fallback names a code no reader knows.
  const T = require("../src/supplier-procurement/translations.uk.json");
  const { MANUAL, REJECTED, WARNING } = require("../src/supplier-procurement/offers.js");
  const { REASON, UNCOVERED } = require("../src/supplier-procurement/money.js");
  const { NOTE } = require("../src/supplier-procurement/allocate.js");
  const { ORDER_REASON } = require("../src/supplier-procurement/orders.js");
  const missing = (table, codes) => codes.filter((code) => !Object.hasOwn(table, code));
  assert.deepEqual(missing(T.reason, [...Object.values(REJECTED), ...Object.values(REASON), ...Object.values(NOTE)]), []);
  assert.deepEqual(missing(T.manualReason, Object.values(MANUAL)), []);
  assert.deepEqual(missing(T.warning, [...Object.values(WARNING), UNCOVERED]), []);
  assert.deepEqual(missing(T.orderReason, Object.values(ORDER_REASON)), []);
});

test("procurement MCP keeps identifiers, names and links whole", { skip: SKIP_REASON }, async () => {
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const product = await createProduct("Шланг довгий");
  const longSku = `${"001-B  01-".padEnd(503, "6")}-X`;
  const card = await createCard(kalyanchik, {
    model: "H-77",
    options: hoseOptions,
    evidence: { tableCheckedAt: CHECKED, choice: true, colors: [{ optionId: "7", name: "Синій", colorSku: longSku, skuStatus: "verified" }] },
  });
  const rawUrl = `${HOSTS["kalyanchik-opt"]}${card.externalId}_${"синій-шланг-".repeat(10)}886/`;
  const cardUrl = new URL(rawUrl).href;
  await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: card.id }, data: { url: rawUrl } });
  await link(product, card, "Синій");
  // A code broken by a tab, a line break or a control character still takes one line; its plain spaces stay as they are.
  const broken = await createProduct("Шланг із перенесенням");
  const brokenCard = await createCard(kalyanchik, {
    model: "H-78",
    options: hoseOptions,
    evidence: { tableCheckedAt: CHECKED, choice: true, colors: [{ optionId: "8", name: "Червоний", colorSku: " \tR-1\t\n 2  3\u0007 ", skuStatus: "verified" }] },
  });
  await link(broken, brokenCard, "Червоний");
  const longName = `Мундштук ${"дуже довгий ".repeat(60)}кінець`;
  const order = await insertOrder([lineOf(product, 1200), lineOf(broken, 900, 2), { name: longName, price: 50, discount: 0, quantity: 1 }]);
  const { order: draft, text } = await draftOf(order);

  assert.deepEqual([longSku.length, longSku.includes("001-B  01-"), rawUrl.length < 255, cardUrl.length > 500, longName.length > 500], [505, true, true, true, true]);
  const [row, brokenRow] = draft.primary.lists[0].rows;
  assert.deepEqual([row.offer.skuStatus, row.offer.colorSku, row.offer.url], ["verified", longSku, cardUrl]);
  assert.deepEqual([brokenRow.offer.skuStatus, brokenRow.offer.colorSku], ["verified", "R-1 2  3"]);
  assert.deepEqual(draft.primary.lists[0].demand.map((entry) => [entry.colorSku, entry.quantity]), [[longSku, 1], ["R-1 2  3", 2]]);
  const [block] = draft.primary.dealerBlocks;
  assert.deepEqual(block.items, [
    { name: product.name, model: "H-77", color: "Синій", sku: longSku, quantity: 1, url: cardUrl },
    { name: broken.name, model: "H-78", color: "Червоний", sku: "R-1 2  3", quantity: 2, url: brokenCard.url },
  ]);
  assert.equal(
    block.text,
    [
      `${product.name} · модель H-77 · Синій · артикул ${longSku} · 1 шт. · ${cardUrl}`,
      `${broken.name} · модель H-78 · Червоний · артикул R-1 2  3 · 2 шт. · ${brokenCard.url}`,
    ].join("\n")
  );
  assert.ok(text.includes(block.text));
  assert.ok(text.includes(`артикул кольору ${longSku}\n`), "the internal calculation names the same code");
  assert.ok(text.includes("артикул кольору R-1 2  3 × 2 шт."), "the repeated article is asked about by the same code");
  assert.deepEqual(draft.manual.map((line) => [line.position, line.name, line.reason]), [[3, longName, "no-identity"]]);
  assert.ok(text.includes(longName));
});

test("procurement MCP prints a model and a colour SKU once only when they are the same code", { skip: SKIP_REASON }, async () => {
  const kalyanchik = await createSupplier("kalyanchik-opt", { priority: 10 });
  const storm = await createSupplier("stormhookah", { priority: 20 });
  const reporting = await createSupplier("kalyanchik-opt", { priority: 5, mode: "report" });
  // The stored model and colour SKU of a card, the same two as every part of the answer gives them, and whether they are one code.
  const pairs = [
    ["001-B 01-X", "001-B  01-X", "001-B 01-X", "001-B  01-X", false],
    ["002-B  01-X", "002-B 01-X", "002-B  01-X", "002-B 01-X", false],
    ["003-B  01-X", "003-B  01-X", "003-B  01-X", "003-B  01-X", true],
    [" 004-B\t01-X\n", "004-B 01-X", "004-B 01-X", "004-B 01-X", true],
    ["005-B 01-X", "005-B\n01-X", "005-B 01-X", "005-B 01-X", true],
    ["006-B \u0007 01-X", "006-B  01-X", "006-B 01-X", "006-B  01-X", false],
    ["H-78", "007-B  01-X", "H-78", "007-B  01-X", false],
  ];
  const cases = [];
  for (const [model, colorSku, shownModel, shownSku, same] of pairs) {
    const product = await createProduct("Шланг із кодом");
    const card = await createCard(kalyanchik, {
      model,
      options: hoseOptions,
      evidence: { tableCheckedAt: CHECKED, choice: true, colors: [{ optionId: "7", name: "Синій", colorSku, skuStatus: "verified" }] },
    });
    await link(product, card, "Синій");
    const stored = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { id: card.id } });
    assert.deepEqual([stored.model, stored.dealerEvidence.colors[0].colorSku], [model, colorSku], "the card keeps the codes as they came");
    cases.push({ product, card, shownModel, shownSku, same });
  }
  const kettle = await createProduct("Кальян із кодом");
  const stormCard = await createCard(storm, { model: "ST-1  2" });
  const shownOnly = await createCard(reporting, { model: "R-9  9" });
  await link(kettle, stormCard);
  await link(kettle, shownOnly);
  const order = await insertOrder([...cases.map(({ product }) => lineOf(product, 1000, 2)), lineOf(kettle, 4000, 2)]);
  const { order: draft, text } = await draftOf(order);

  const listOf = (source) => draft.primary.lists.find((list) => list.source === source);
  const blockOf = (source) => draft.primary.dealerBlocks.find((block) => block.source === source);
  const codes = cases.map(({ shownModel, shownSku }) => [shownModel, shownSku]);
  assert.deepEqual(listOf("kalyanchik").rows.map((row) => [row.offer.model, row.offer.colorSku]), codes);
  assert.deepEqual(listOf("kalyanchik").demand.map((entry) => [entry.model, entry.colorSku]), codes);
  assert.deepEqual(
    blockOf("kalyanchik").items,
    cases.map(({ product, card, shownModel, shownSku }) => ({ name: product.name, model: shownModel, color: "Синій", sku: shownSku, quantity: 2, url: card.url }))
  );
  assert.equal(
    blockOf("kalyanchik").text,
    cases
      .map(({ product, card, shownModel, shownSku, same }) =>
        [product.name, `модель ${shownModel}`, "Синій", ...(same ? [] : [`артикул ${shownSku}`]), "2 шт.", card.url].join(" · ")
      )
      .join("\n")
  );
  for (const { shownModel, shownSku } of cases) {
    const article = `модель ${shownModel} · колір Синій · артикул кольору ${shownSku}`;
    assert.ok(text.includes(`\n   ${article}\n`), `the internal calculation names both codes: ${article}`);
    assert.ok(text.includes(`${article} × 2 шт.`), `the repeated article is asked about by both codes: ${article}`);
  }

  // The Storm product code and the model of a card shown for reference are codes as well.
  const [stormRow] = listOf("storm").rows;
  assert.deepEqual([stormRow.offer.model, listOf("storm").demand.map((entry) => entry.model)], ["ST-1  2", ["ST-1  2"]]);
  assert.deepEqual(stormRow.referenceOffers.map((offer) => [offer.url, offer.model]), [[shownOnly.url, "R-9  9"]]);
  assert.deepEqual(blockOf("storm").items, [{ name: kettle.name, model: "ST-1  2", color: null, sku: null, quantity: 2, url: stormCard.url }]);
  assert.equal(blockOf("storm").text, `${kettle.name} · артикул ST-1  2 · 2 шт. · ${stormCard.url}`);
  assert.ok(text.includes("\n   артикул Storm ST-1  2\n"));
  assert.ok(linesWith(text, /Довідка/).some((line) => line.includes(shownOnly.url) && line.includes(" · модель R-9  9 · ")));
  for (const block of draft.primary.dealerBlocks) assert.ok(text.includes(block.text), "the text carries the block as it is");
});

// Midday of a Kyiv day, today's or an earlier one: 10:00 UTC is 12:00 or 13:00 there.
const kyivMidday = (daysBack = 0) => {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date()).split("-").map(Number);
  return Date.UTC(year, month - 1, day - daysBack, 10);
};

test("procurement MCP paginates confirmations", { skip: SKIP_REASON }, async (t) => {
  // The tool reads the day at the clock of the process, so the clock stands at midday and never crosses the Kyiv midnight.
  const midday = kyivMidday();
  const quietDay = kyivMidday(10);
  mock.timers.enable({ apis: ["Date"], now: quietDay });
  t.after(() => mock.timers.reset());
  const { hose, flask, cards } = await controlExample();
  const undatedOrder = () => insertOrder([lineOf(hose, 1200)], { status_changed_at: null });
  const firstUndated = await undatedOrder();
  const withoutDraft = (answer) => {
    assert.deepEqual(answer.structuredContent.warnings, ["manual-purchases-untracked", "undated-confirmations"]);
    assert.equal(linesWith(answer.content[0].text, /Закупівлі, вже зроблені вручну, я не відстежую/).length, 1);
    assert.doesNotMatch(JSON.stringify(answer), /Kop":\d|dealerBlocks|opt\.kalyanchik/);
    assert.doesNotMatch(answer.content[0].text, /грн|список для копіювання/);
  };

  // A day when the only confirmed order waits for a manual check still says that hand-made purchases are not tracked.
  const reviewed = await insertOrder([lineOf(hose, 1200)], { refund: "partial", status_changed_at: new Date(quietDay - 60_000) });
  const reviewDay = await prepared({ confirmedToday: true, packingUah: PACKING });
  assert.deepEqual(reviewDay.structuredContent.orders.map((draft) => [draft.orderId, draft.disposition, draft.reason, draft.primary]), [
    [reviewed.id, "review", "refund-partial", null],
  ]);
  assert.equal(new Date(reviewDay.structuredContent.calculatedAt).getTime(), quietDay);
  withoutDraft(reviewDay);

  mock.timers.setTime(midday);
  const emptyDay = await prepared({ confirmedToday: true });
  withoutDraft(emptyDay);
  assert.match(emptyDay.content[0].text, /На цій сторінці замовлень немає/);
  const today = emptyDay.structuredContent;
  assert.deepEqual(today.orders, []);
  assert.equal(today.undatedCount, 1);
  assert.deepEqual(today.undated, []);
  assert.equal(today.nextCursor, null);
  const undated = (await prepared({ confirmedUndated: true })).structuredContent;
  assert.deepEqual(undated.orders, []);
  assert.deepEqual(undated.undated, [{ orderId: firstUndated.id, status: CONFIRMED, reason: "confirmation-undated" }]);
  assert.deepEqual([undated.undatedCount, undated.nextCursor, undated.warnings], [1, null, []]);

  const now = midday;
  const offsets = [5000, 1000, 4000, 2000, 3000, 3000];
  const created = [];
  for (const [index, offset] of offsets.entries()) {
    const lines = index % 2 ? [lineOf(flask, 800)] : [lineOf(hose, 1200), lineOf(flask, 800)];
    created.push({ id: (await insertOrder(lines, { status_changed_at: new Date(now - 20000 + offset), created_at: new Date(now - 90 * HOUR - index) })).id, offset });
  }
  const byConfirmationThenId = [...created].sort((a, b) => a.offset - b.offset || a.id - b.id).map(({ id }) => id);
  assert.notDeepEqual(byConfirmationThenId, created.map(({ id }) => id));
  const otherUndated = [];
  for (let index = 0; index < 5; index += 1) otherUndated.push((await undatedOrder()).id);
  await insertOrder([lineOf(hose, 1200)], { status: PROCESSING, status_changed_at: new Date(now - 1000) });
  await insertOrder([lineOf(hose, 1200)], { status: CANCELLED, status_changed_at: new Date(now - 1000) });

  const links = tableOf(SUPPLIER_LINK_UID);
  const { value: first, queries } = await queriesDuring(() => prepared({ confirmedToday: true, packingUah: PACKING }));
  assert.equal(queries.filter((sql) => /^select/i.test(sql) && sql.includes(`"${links}"`) && !sql.includes("_lnk")).length, 1, "one catalogue read for the page");
  const firstPage = first.structuredContent;
  assert.equal(firstPage.orders.length, 5);
  assert.equal(firstPage.undatedCount, 6);
  assert.deepEqual(firstPage.undated, []);
  assert.deepEqual(Object.keys(firstPage.nextCursor).sort(), ["afterConfirmedAt", "afterId", "day", "kind"]);
  assert.deepEqual(firstPage.warnings, ["manual-purchases-untracked", "undated-confirmations"]);
  assert.match(first.content[0].text, /"confirmedUndated": ?true/);
  assert.match(first.content[0].text, /без дати.*6/s);

  const next = (await prepared({ confirmedToday: true, cursor: firstPage.nextCursor, packingUah: PACKING })).structuredContent;
  assert.deepEqual([next.orders.length, next.nextCursor, next.undatedCount], [1, null, 6]);
  const listed = [...firstPage.orders, ...next.orders];
  assert.deepEqual(listed.map((draft) => draft.orderId), byConfirmationThenId);

  // Two buyers of one day stay two drafts: each has its own lines, sums and blocks.
  for (const draft of listed) {
    const own = created.findIndex(({ id }) => id === draft.orderId) % 2 ? [flask.name] : [hose.name, flask.name];
    assert.deepEqual([draft.disposition, draft.status], ["draft", CONFIRMED]);
    assert.deepEqual(draft.primary.lists.flatMap((list) => list.rows.map((row) => row.name)), own);
    assert.deepEqual(draft.primary.dealerBlocks.flatMap((block) => block.items.map((item) => item.name)), own);
    assert.equal(draft.primary.totals.revenueKop, own.length === 2 ? 200000 : 80000);
    assert.equal(draft.comparison?.savingsKop ?? null, own.length === 2 ? 8500 : null);
  }
  assert.ok(first.content[0].text.includes(cards.kHose.url));

  const pageOne = (await prepared({ confirmedUndated: true })).structuredContent;
  assert.deepEqual([pageOne.orders, pageOne.undated.length, pageOne.undatedCount], [[], 5, 6]);
  const pageTwo = (await prepared({ confirmedUndated: true, cursor: pageOne.nextCursor })).structuredContent;
  assert.deepEqual([pageTwo.orders, pageTwo.nextCursor, pageTwo.undatedCount], [[], null, 6]);
  assert.deepEqual([...pageOne.undated, ...pageTwo.undated].map((entry) => entry.orderId), [firstUndated.id, ...otherUndated]);
  assert.doesNotMatch(JSON.stringify(pageOne), /Kop|dealerBlocks|opt\.kalyanchik/);

  for (const args of [
    { confirmedUndated: true, cursor: firstPage.nextCursor },
    { confirmedToday: true, cursor: pageOne.nextCursor },
    { confirmedToday: true, cursor: { ...firstPage.nextCursor, day: "2020-01-01" } },
  ]) {
    assert.ok(refused(await call(args)), JSON.stringify(args));
  }
});

test("procurement MCP validates the request", { skip: SKIP_REASON }, async () => {
  const { order } = await controlExample();
  const todayCursor = { kind: "today", day: "2026-12-29", afterConfirmedAt: "2026-12-29T10:00:00.000000", afterId: 1 };
  const invalid = [
    {},
    { orderId: 0 },
    { orderId: -1 },
    { orderId: 1.5 },
    { orderId: String(order.id) },
    { orderId: 2147483648 },
    { orderId: order.id, confirmedToday: true },
    { orderId: order.id, confirmedUndated: true },
    { confirmedToday: true, confirmedUndated: true },
    { confirmedToday: false },
    { confirmedUndated: "true" },
    { orderId: order.id, cursor: todayCursor },
    { orderId: order.id, cursor: null },
    { confirmedToday: true, cursor: { kind: "undated", afterId: 1 } },
    { confirmedUndated: true, cursor: todayCursor },
    { confirmedToday: true, cursor: { ...todayCursor, extra: 1 } },
    { confirmedToday: true, cursor: { ...todayCursor, afterConfirmedAt: "2026-12-29" } },
    { confirmedUndated: true, cursor: { kind: "undated", afterId: 0 } },
    { confirmedUndated: true, packingUah: { own: 1 } },
    { orderId: order.id, packingUah: { own: -1 } },
    { orderId: order.id, packingUah: { storm: 1.005 } },
    { orderId: order.id, packingUah: { storm: "15" } },
    { orderId: order.id, packingUah: { kalyanchik: null } },
    { orderId: order.id, packingUah: { retail: 1 } },
    { orderId: order.id, packingUah: [15] },
    { orderId: order.id, extra: true },
    { orderId: order.id, name: "PRIVATE-NAME" },
    { orderId: order.id, phoneNumber: "PRIVATE-PHONE" },
    { orderId: order.id, filters: { name: "x" } },
  ];
  const orders = tableOf(ORDER_UID);
  for (const args of invalid) {
    const { value, queries } = await queriesDuring(() => call(args));
    assert.ok(refused(value), JSON.stringify(args));
    assert.deepEqual(queries.filter((sql) => sql.includes(`"${orders}"`)), [], JSON.stringify(args));
    assert.doesNotMatch(JSON.stringify(value), /Шланг|H-20|Kop/);
  }

  const { RequestError, prepareSupplierOrder } = require("../src/supplier-procurement/prepare.js");
  for (const args of [...invalid, null, [], "42", { orderId: order.id, packingUah: { storm: Number.NaN } }, { orderId: order.id, packingUah: { storm: 1e300 } }]) {
    await assert.rejects(prepareSupplierOrder(strapi, args, new Date()), RequestError, JSON.stringify(args));
  }
  await assert.rejects(prepareSupplierOrder(strapi, { orderId: order.id }, new Date("invalid")), TypeError);

  // Order rows are read by their status, items and marks only; the customer's columns and the TTN are never selected.
  const { value, queries } = await queriesDuring(() => prepared({ orderId: order.id, packingUah: { own: 0, storm: 15.5, kalyanchik: 20.25 } }));
  assert.equal(value.structuredContent.orders[0].comparison.savingsKop, 8450);
  const orderReads = queries.filter((sql) => sql.includes(`"${orders}"`) || sql.includes(TRACKING) || sql.includes(SHIPMENTS));
  assert.ok(orderReads.length >= 2);
  for (const sql of orderReads) {
    assert.match(sql, /^select/i);
    assert.doesNotMatch(sql, CUSTOMER_COLUMNS);
    assert.doesNotMatch(sql, /"name"|\*/);
  }
});

test("procurement MCP rechecks the orders after the snapshot", { skip: SKIP_REASON }, async () => {
  const { hose, flask, cards, order } = await controlExample();
  const args = { orderId: order.id, packingUah: PACKING };
  assert.equal((await prepared(args)).structuredContent.orders[0].comparison.savingsKop, 8500);

  // The catalogue read waits on a lock while another connection registers a shipment without touching the order row.
  const { Client } = require("pg");
  const operator = new Client({ connectionString: process.env.DATABASE_URL });
  const links = tableOf(SUPPLIER_LINK_UID);
  await operator.connect();
  const held = Promise.withResolvers();
  const listen = ({ sql }) => {
    if (/^select/i.test(sql) && sql.includes(`"${links}"`)) held.resolve();
  };
  let result;
  try {
    await operator.query("begin");
    await operator.query("set local idle_in_transaction_session_timeout = '15s'");
    await operator.query(`lock table "${links}" in access exclusive mode`);
    strapi.db.connection.client.on("query", listen);
    const pending = call(args);
    await Promise.race([
      held.promise,
      pending.then(() => {
        throw new Error("the catalogue read was not held");
      }),
    ]);
    await operator.query(`insert into ${TRACKING} (order_id, total, version) values ($1, 1, 1)`, [order.id]);
    await operator.query(`insert into ${SHIPMENTS} (order_id, slot, ttn) values ($1, 1, $2)`, [order.id, "PRIVATE-TTN-01"]);
    await operator.query("commit");
    result = await pending;
  } finally {
    strapi.db.connection.client.removeListener("query", listen);
    await operator.end();
  }

  assert.equal(result.isError, undefined);
  const [changed] = result.structuredContent.orders;
  assert.deepEqual(
    [changed.orderId, changed.disposition, changed.reason, changed.manual, changed.primary, changed.alternative, changed.comparison],
    [order.id, "review", "changed", [], null, null, null]
  );
  const stale = new RegExp([hose.name, flask.name, "H-20", "KX-21", "ST-2", "00817", ...Object.values(cards).map((card) => card.externalId), "Kop\":\\d", "dealerBlocks"].join("|"));
  assert.doesNotMatch(JSON.stringify(result), stale);
  assert.match(result.content[0].text, /змінилось під час розрахунку/);

  const again = (await prepared(args)).structuredContent.orders[0];
  assert.deepEqual([again.disposition, again.reason, again.primary, again.alternative, again.comparison], ["review", "shipment-registered", null, null, null]);
  assert.deepEqual(again.manual.map((line) => [line.position, line.name, line.quantity, line.reason, line.revenueKop]), [
    [1, hose.name, 1, "order-review", null],
    [2, flask.name, 1, "order-review", null],
  ]);
});

test("procurement MCP does not write", { skip: SKIP_REASON }, async () => {
  const { hose, flask, order } = await controlExample();
  const second = await insertOrder([lineOf(flask, 800, 2)], { name: "PRIVATE-OTHER-BUYER" });
  await strapi.db.connection(TRACKING).insert({ order_id: second.id, total: 1, version: 3 });

  const { tables, tokens, snapshot: businessSnapshot } = await databaseTables();
  for (const uid of [ORDER_UID, PRODUCT_UID, SUPPLIER_UID, SUPPLIER_ITEM_UID, SUPPLIER_LINK_UID, SUPPLIER_OWN_STOCK_UID, SUPPLIER_WATCH_SETTINGS_UID]) {
    assert.ok(tables.includes(tableOf(uid)), uid);
  }
  for (const table of [TRACKING, SHIPMENTS, tokens]) assert.ok(tables.includes(table), table);
  assert.ok(tables.some((table) => /storefront/.test(table)), "the storefront queues are compared");

  const requests = [
    { orderId: order.id, packingUah: PACKING },
    { orderId: second.id },
    { confirmedToday: true },
    { confirmedUndated: true },
    { orderId: 1999999993 },
  ];
  const beforeCalls = await businessSnapshot();
  const answers = [];
  // The day list depends on the Kyiv date, so both rounds are asked at one instant of the process clock.
  const instant = Date.now();
  mock.timers.enable({ apis: ["Date"], now: instant });
  try {
    for (const args of requests) answers.push(await prepared(args));
    for (const [index, args] of requests.entries()) {
      const repeated = await prepared(args);
      assert.equal(new Date(repeated.structuredContent.calculatedAt).getTime(), instant);
      assert.deepEqual(repeated.structuredContent, answers[index].structuredContent, "a repeated request recalculates the same draft");
    }
  } finally {
    mock.timers.reset();
  }
  assert.deepEqual(await businessSnapshot(), beforeCalls);
  assert.deepEqual(outsideRequests, []);
  assert.equal(answers[0].structuredContent.orders[0].comparison.savingsKop, 8500);
  assert.equal(answers[1].structuredContent.orders[0].primary.lists[0].rows[0].quantity, 2);

  // An item taken out and put back: the draft follows the current composition and keeps the line numbers.
  const { changeOrderItems } = require("../src/api/order/utils/order-item-changes.js");
  const { REASON } = require("../src/order-telegram/texts.js");
  const change = (kind, reason) =>
    changeOrderItems(strapi, order.id, { kind, reason, lines: [{ position: 1, quantity: null }] }, { authorName: "Operator", authorId: 42 });
  await change("remove", REASON.clientRefused);
  const removed = (await draftOf(order)).order;
  assert.deepEqual(removed.primary.lists.flatMap((list) => list.rows.map((row) => [row.name, row.lines.map((line) => line.position)])), [[flask.name, [2]]]);
  assert.deepEqual([removed.primary.totals.revenueKop, removed.alternative, removed.comparison], [80000, null, null]);
  assert.equal(JSON.stringify(removed).includes(hose.name), false);
  await change("restore", null);
  const restored = (await draftOf(order)).order;
  assert.deepEqual(restored.primary.lists.flatMap((list) => list.rows.map((row) => [row.name, row.lines.map((line) => line.position)])), [
    [hose.name, [1]],
    [flask.name, [2]],
  ]);
  assert.equal(restored.comparison.savingsKop, 8500);
});
