import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { APP_DIR, SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { restrictSupplierItemMcpCosts } = require("../src/supplier-watch/mcp-tools.js");
const { ADAPTER_NAMES } = require("../src/supplier-watch/adapters/index.js");
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_WATCH_UID,
  SUPPLIER_WATCH_UIDS,
} = require("../src/supplier-watch/content-types.js");

const apiDir = (name) => join(APP_DIR, "src/api", name);
const schemaOf = (name) =>
  JSON.parse(readFileSync(join(apiDir(name), "content-types", name, "schema.json"), "utf8"));
const NAMES = ["supplier", "supplier-watch", "supplier-item", "supplier-watch-settings", "supplier-link", "supplier-own-stock", "supplier-price-rule"];

describe("supplier watch content types", () => {
  test("are private, unlocalised and without draft and publish", () => {
    assert.deepEqual(
      SUPPLIER_WATCH_UIDS,
      NAMES.map((name) => `api::${name}.${name}`)
    );
    for (const name of NAMES) {
      const schema = schemaOf(name);
      assert.equal(schema.info.singularName, name);
      assert.equal(schema.options.draftAndPublish, false, name);
      assert.equal(schema.pluginOptions.i18n.localized, false, name);
      assert.equal(existsSync(join(apiDir(name), "routes")), false, `${name} must not expose REST routes`);
      assert.ok(existsSync(join(apiDir(name), "controllers", `${name}.js`)), name);
      assert.ok(existsSync(join(apiDir(name), "services", `${name}.js`)), name);
    }
    assert.equal(schemaOf("supplier-watch-settings").kind, "singleType");
  });

  test("have the fields the watcher relies on", () => {
    assert.deepEqual(Object.keys(schemaOf("supplier").attributes), [
      "name",
      "baseUrl",
      "adapter",
      "enabled",
      "mode",
      "intervalDays",
      "runHour",
      "requestDelayMs",
      "maxChangeShare",
      "minChangeFloor",
      "priority",
      "lastRunAt",
      "lastRunStatus",
      "runLeaseUntil",
      "runOwner",
      "lastRunSummary",
      "lastFullRunAt",
      "lastFullRunStatus",
      "lastScheduledRunAt",
      "lastScheduledRunStatus",
      "watches",
      "dealerFullRunId",
    ]);
    assert.deepEqual(Object.keys(schemaOf("supplier-watch").attributes), [
      "supplier",
      "title",
      "listingUrl",
      "enabled",
      "includeBrands",
      "excludeBrands",
      "requireInStock",
      "trackNew",
      "category",
      "type",
      "subtype",
      "lastListedCount",
      "shrinkCount",
      "shrinkStreak",
    ]);
    assert.deepEqual(Object.keys(schemaOf("supplier-item").attributes), [
      "supplier",
      "externalId",
      "url",
      "name",
      "brand",
      "model",
      "price",
      "costPrice",
      "costChangedAt",
      "inStock",
      "options",
      "state",
      "ignoredBy",
      "firstSeenAt",
      "lastSeenAt",
      "missedRuns",
      "watch",
      "lastChange",
      "stateBeforeGone",
      "reportedNewAt",
      "lastPageError",
      "lastPageAt",
      "supplierKey",
      "dealerEvidence",
    ]);
    assert.deepEqual(Object.keys(schemaOf("supplier-link").attributes), ["product", "supplierItem", "supplierOption", "linkKey"]);
    assert.deepEqual(Object.keys(schemaOf("supplier-watch-settings").attributes), [
      "telegramChatId",
      "telegramThreadId",
      "reviewsThreadId",
      "bannedBrands",
      "bannedCategoryUrls",
      "inStockOnlyBrands",
      "keepCostBrands",
      "minMarginPercent",
      "minMarginChangedAt",
      "telegramUpdateOffset",
    ]);
  });

  test("supplier enums match the adapters and the safe defaults", () => {
    const { adapter, mode, enabled, intervalDays, runHour, requestDelayMs, maxChangeShare, minChangeFloor, priority } = schemaOf("supplier").attributes;
    assert.deepEqual(priority, { type: "integer", default: 100, min: 0 });
    assert.deepEqual(runHour, { type: "integer", default: 3, min: 0, max: 23 });
    assert.deepEqual(adapter.enum, [...ADAPTER_NAMES]);
    assert.deepEqual(mode.enum, ["report", "apply"]);
    assert.equal(mode.default, "report");
    assert.equal(enabled.default, false);
    assert.equal(intervalDays.default, 7);
    assert.equal(requestDelayMs.default, 1000);
    assert.equal(maxChangeShare.default, 0.3);
    assert.deepEqual([minChangeFloor.type, minChangeFloor.default, minChangeFloor.min], ["integer", 5, 0]);
    assert.deepEqual(schemaOf("supplier-item").attributes.ignoredBy.enum, ["rule", "person"]);
    assert.deepEqual(schemaOf("supplier-item").attributes.state.enum, ["new", "linked", "drafted", "ignored", "gone"]);
    assert.equal(schemaOf("supplier-item").attributes.state.default, "new");
    assert.deepEqual(schemaOf("supplier-item").attributes.costPrice, { type: "decimal", min: 0 });
    assert.deepEqual(schemaOf("supplier-item").attributes.costChangedAt, { type: "datetime" });
  });

  test("supplier items are indexed by supplier product id and unique per supplier", () => {
    const schema = schemaOf("supplier-item");
    assert.deepEqual(schema.indexes, [
      { name: "supplier_items_external_id_idx", columns: ["external_id"] },
      { name: "supplier_items_supplier_key_unique", type: "unique", columns: ["supplier_key"] },
    ]);
    assert.deepEqual(schema.attributes.supplierKey, { type: "string", private: true });
    assert.deepEqual(schema.config.metadatas.supplierKey.edit, { visible: false, editable: false });
  });

  test("dealer evidence schema", () => {
    const schema = schemaOf("supplier-item");
    assert.deepEqual(schema.attributes.dealerEvidence, { type: "json", private: true });
    assert.deepEqual(schema.config.metadatas.dealerEvidence, {
      edit: { visible: false, editable: false },
      list: { searchable: false, sortable: false },
    });
    const types = readFileSync(join(APP_DIR, "types/generated/contentTypes.d.ts"), "utf8");
    const item = types.slice(types.indexOf("export interface ApiSupplierItemSupplierItem"), types.indexOf("export interface ApiSupplierLinkSupplierLink"));
    assert.match(item, /dealerEvidence: Schema\.Attribute\.JSON & Schema\.Attribute\.Private;/);
  });

  test("full-run ID schema", () => {
    const schema = schemaOf("supplier");
    assert.deepEqual(schema.attributes.dealerFullRunId, { type: "string", private: true });
    assert.deepEqual(schema.config.metadatas.dealerFullRunId, {
      edit: { visible: false, editable: false },
      list: { searchable: false, sortable: false },
    });
    const types = readFileSync(join(APP_DIR, "types/generated/contentTypes.d.ts"), "utf8");
    const supplier = types.slice(types.indexOf("export interface ApiSupplierSupplier "), types.indexOf("export interface ApiTasteTaste"));
    assert.match(supplier, /dealerFullRunId: Schema\.Attribute\.String & Schema\.Attribute\.Private;/);
  });

  test("a supplier link is unique per product and supplier item and names the product by documentId", () => {
    const schema = schemaOf("supplier-link");
    assert.deepEqual(schema.attributes.product, { type: "string", required: true });
    assert.deepEqual(schema.attributes.supplierItem, { type: "relation", relation: "manyToOne", target: SUPPLIER_ITEM_UID });
    assert.deepEqual(schema.attributes.linkKey, { type: "string", private: true });
    assert.deepEqual(schema.config.metadatas.linkKey.edit, { visible: false, editable: false });
    assert.deepEqual(schema.indexes, [
      { name: "supplier_links_product_idx", columns: ["product"] },
      { name: "supplier_links_link_key_unique", type: "unique", columns: ["link_key"] },
    ]);
  });

  test("an own stock mark is unique per product, names it by documentId and shows its name read-only", () => {
    const schema = schemaOf("supplier-own-stock");
    assert.deepEqual(schema.attributes.product, { type: "string", required: true });
    assert.deepEqual(schema.attributes.productName, { type: "string" });
    assert.deepEqual(schema.config.metadatas.productName.edit, { visible: true, editable: false });
    assert.equal(schema.config.settings.mainField, "productName");
    assert.deepEqual(schema.indexes, [{ name: "supplier_own_stocks_product_unique", type: "unique", columns: ["product"] }]);
  });

  test("a price rule is unique per target, names it by documentId and shows its name read-only", () => {
    const schema = schemaOf("supplier-price-rule");
    assert.deepEqual(Object.keys(schema.attributes), ["target", "targetDocumentId", "targetName", "kind", "markupPercent", "markupAmount", "fixedPrice", "rounding", "note", "valuesChangedAt"]);
    assert.deepEqual(schema.attributes.target, { type: "enumeration", enum: ["product", "brand", "type"], default: "product", required: true });
    assert.deepEqual(schema.attributes.kind, { type: "enumeration", enum: ["markup", "fixed"], default: "markup", required: true });
    assert.deepEqual(schema.attributes.rounding, { type: "enumeration", enum: ["none", "whole", "up5", "up10"], default: "whole" });
    assert.deepEqual(schema.config.metadatas.targetName.edit, { visible: true, editable: false });
    assert.deepEqual(schema.config.metadatas.valuesChangedAt.edit, { visible: true, editable: false });
    assert.equal(schema.config.settings.mainField, "targetName");
    assert.equal(schema.config.settings.bulkable, true);
    assert.deepEqual(schema.indexes, [{ name: "supplier_price_rules_target_unique", type: "unique", columns: ["target_document_id", "target"] }]);
  });

  test("the Telegram update offset is private and hidden in the Content Manager", () => {
    const schema = schemaOf("supplier-watch-settings");
    assert.deepEqual(schema.attributes.telegramUpdateOffset, { type: "biginteger", private: true });
    assert.deepEqual(schema.config.metadatas.telegramUpdateOffset.edit, { visible: false, editable: false });
  });

  test("the legacy product link fields stay private and unlocalised for a rollback", () => {
    const { supplierItem, supplierOption } = schemaOf("product").attributes;
    assert.deepEqual(supplierItem, {
      type: "relation",
      relation: "manyToOne",
      target: SUPPLIER_ITEM_UID,
      private: true,
      pluginOptions: { i18n: { localized: false } },
    });
    assert.deepEqual(supplierOption, {
      type: "string",
      private: true,
      pluginOptions: { i18n: { localized: false } },
    });
  });
});

test("the MCP delete wrapper redacts deleted rows even if the underlying handler returns them", async () => {
  const mcp = { isEnabled: () => true, registerTool: (tool) => tool };
  restrictSupplierItemMcpCosts({ ai: { mcp } });
  const data = { documentId: "deleted-item", costPrice: 850, costChangedAt: "2026-12-10T00:00:00.000Z" };
  const result = { structuredContent: { data }, content: [{ type: "text", text: JSON.stringify({ data }) }] };
  const tool = mcp.registerTool({ name: "delete_supplier-item", createHandler: () => async () => result });

  const allowed = await tool.createHandler(null, { userAbility: { can: () => true } })({ args: {} });
  assert.deepEqual(allowed, result);
  const denied = await tool.createHandler(null, { userAbility: { can: () => false } })({ args: {} });
  assert.deepEqual(denied.structuredContent.data, { documentId: data.documentId });
  assert.doesNotMatch(JSON.stringify(denied), /costPrice|costChangedAt/);
});

describe("supplier watch types on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let admin;
  let apiToken;
  let mcpToken;
  let costBlindToken;
  let fixtures;

  const documents = (uid) => strapi.documents(uid);

  const call = async (path, { token, method = "GET", body } = {}) => {
    const response = await fetch(`${app.url}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, body: json };
  };

  const mcp = async (method, params, token = mcpToken) => {
    const response = await fetch(`${app.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method, params }),
    });
    const text = await response.text();
    const payload =
      text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5))
        .join("") || text;
    return { status: response.status, body: payload ? JSON.parse(payload) : null };
  };

  const callTool = async (name, args, token = mcpToken) => {
    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "supplier", version: "0" } }, token);
    const { body } = await mcp("tools/call", { name, arguments: args }, token);
    return body.result;
  };

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_schema", listen: true, env: { MCP_ENABLED: "true" } });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    admin = await adminClient(strapi, app.url);
    ({ accessKey: apiToken } = await strapi
      .service("admin::api-token")
      .create({ name: `supplier ${randomUUID()}`, type: "full-access", lifespan: null }));
    const owner = await strapi.db.query("admin::user").findOne({ where: { email: { $startsWith: "admin-" } } });
    const superAdmin = await strapi.service("admin::role").getSuperAdmin();
    const granted = await strapi.db.query("admin::permission").findMany({
      where: { role: superAdmin.id, subject: { $in: [...SUPPLIER_WATCH_UIDS, PRODUCT_UID] } },
    });
    ({ accessKey: mcpToken } = await strapi.service("admin::api-token-admin").create(
      {
        name: `mcp ${randomUUID()}`,
        description: "",
        lifespan: null,
        adminPermissions: granted
          .filter(({ action, subject }) => /explorer\.(read|create|update)$/.test(action) ||
            (subject === SUPPLIER_ITEM_UID && action.endsWith(".delete")))
          .map(({ action, subject, properties }) => ({ action, subject, properties, conditions: [] })),
      },
      owner
    ));
    ({ accessKey: costBlindToken } = await strapi.service("admin::api-token-admin").create(
      {
        name: `mcp ${randomUUID()}`,
        description: "",
        lifespan: null,
        adminPermissions: granted
          .filter(({ subject, action }) => subject === SUPPLIER_ITEM_UID && /explorer\.(read|delete)$/.test(action))
          .map(({ action, subject, properties }) => ({ action, subject, properties, conditions: [] })),
      },
      owner
    ));
  });

  after(() => app?.stop());

  test("a supplier item id is unique per supplier", async () => {
    const first = await documents(SUPPLIER_UID).create({ data: { name: "First", baseUrl: "https://one.example/" } });
    const second = await documents(SUPPLIER_UID).create({ data: { name: "Second", baseUrl: "https://two.example/" } });
    assert.equal(first.mode, "report");
    assert.equal(first.enabled, false);
    assert.equal(first.adapter, "kalyanchik-opt");

    const item = await documents(SUPPLIER_ITEM_UID).create({
      data: { supplier: first.documentId, externalId: "10277", name: "Wing" },
    });
    assert.equal(item.state, "new");
    assert.equal(item.missedRuns, 0);
    await assert.rejects(
      documents(SUPPLIER_ITEM_UID).create({ data: { supplier: first.documentId, externalId: "10277" } }),
      /already has an item with the id "10277"/
    );
    const other = await documents(SUPPLIER_ITEM_UID).create({
      data: { supplier: { connect: [{ documentId: second.documentId }] }, externalId: "10277" },
    });

    await documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data: { name: "Wing 2", inStock: true } });
    await assert.rejects(
      documents(SUPPLIER_ITEM_UID).update({ documentId: other.documentId, data: { supplier: first.documentId } }),
      /already has an item/
    );
    const moved = await documents(SUPPLIER_ITEM_UID).create({ data: { supplier: first.documentId, externalId: "1" } });
    await assert.rejects(
      documents(SUPPLIER_ITEM_UID).update({ documentId: moved.documentId, data: { externalId: "10277" } }),
      /already has an item/
    );
    await assert.rejects(documents(SUPPLIER_ITEM_UID).clone({ documentId: item.documentId, data: {} }), /already has an item/);
    await assert.rejects(
      documents(SUPPLIER_ITEM_UID).create({ data: { supplier: first.documentId } }),
      /needs the supplier product id/
    );
    await assert.rejects(
      documents(SUPPLIER_ITEM_UID).update({ documentId: moved.documentId, data: { externalId: " " } }),
      /needs the supplier product id/
    );

    const indexes = await strapi.db.connection("pg_indexes").where({ tablename: "supplier_items" }).pluck("indexname");
    assert.ok(indexes.includes("supplier_items_external_id_idx"), indexes.join(", "));

    const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({
      where: { externalId: "10277" },
      populate: { supplier: { select: ["name"] } },
    });
    assert.deepEqual(rows.map((row) => row.supplier.name).sort(), ["First", "Second"]);
  });

  test("the supplier key is maintained and enforced by the database", async () => {
    const supplier = await documents(SUPPLIER_UID).create({ data: { name: "Keyed", baseUrl: "https://keyed.example/" } });
    const other = await documents(SUPPLIER_UID).create({ data: { name: "Keyed 2", baseUrl: "https://keyed2.example/" } });
    const item = await documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: " 5 " } });
    const stored = () => strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { documentId: item.documentId } });
    assert.equal((await stored()).externalId, "5");
    assert.equal((await stored()).supplierKey, `${supplier.documentId}:5`);

    await assert.rejects(
      documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "5" } }),
      /already has an item with the id "5"/
    );
    await documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data: { name: "Renamed" } });
    assert.equal((await stored()).supplierKey, `${supplier.documentId}:5`);
    await documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data: { supplier: { connect: [{ id: other.id }] } } });
    assert.equal((await stored()).supplierKey, `${other.documentId}:5`);
    await documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data: { externalId: "6", supplierKey: "forged" } });
    assert.equal((await stored()).supplierKey, `${other.documentId}:6`);

    for (const externalId of [null, "", "  "]) {
      await assert.rejects(
        documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data: { externalId } }),
        /needs the supplier product id/,
        String(externalId)
      );
    }
    assert.equal((await stored()).externalId, "6");

    const { id: rowId } = await strapi.db.query(SUPPLIER_ITEM_UID).create({ data: { supplierKey: "raw:1" } });
    await assert.rejects(strapi.db.query(SUPPLIER_ITEM_UID).create({ data: { supplierKey: "raw:1" } }), (error) => error.code === "23505");
    await strapi.db.query(SUPPLIER_ITEM_UID).delete({ where: { id: rowId } });
  });

  test("parallel creates of the same supplier item leave one row and fail with a validation error", async () => {
    const supplier = await documents(SUPPLIER_UID).create({ data: { name: "Racing", baseUrl: "https://race.example/" } });
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "321" } })
      )
    );
    assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
    for (const { reason } of results.filter(({ status }) => status === "rejected")) {
      assert.equal(reason.name, "ValidationError", reason.stack);
      assert.match(reason.message, /already has an item with the id "321"/);
    }
    const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({ where: { supplier: { documentId: supplier.documentId } } });
    assert.equal(rows.length, 1);
  });

  test("a supplier with items cannot be deleted", async () => {
    const supplier = await documents(SUPPLIER_UID).create({ data: { name: "Kept", baseUrl: "https://kept.example/" } });
    const item = await documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "1" } });
    await assert.rejects(documents(SUPPLIER_UID).delete({ documentId: supplier.documentId }), (error) => {
      assert.equal(error.name, "ValidationError");
      assert.match(error.message, /still has 1 supplier items/);
      return true;
    });
    assert.ok(await documents(SUPPLIER_UID).findOne({ documentId: supplier.documentId }));

    const viaAdmin = await admin("DELETE", `/content-manager/collection-types/${SUPPLIER_UID}/${supplier.documentId}`);
    assert.equal(viaAdmin.status, 400, JSON.stringify(viaAdmin.body));
    assert.ok(await documents(SUPPLIER_UID).findOne({ documentId: supplier.documentId }));

    await documents(SUPPLIER_ITEM_UID).delete({ documentId: item.documentId });
    await documents(SUPPLIER_UID).delete({ documentId: supplier.documentId });
    assert.equal(await documents(SUPPLIER_UID).findOne({ documentId: supplier.documentId }), null);
  });

  test("the new types have no content API, even for a full-access token", async () => {
    for (const path of ["/api/suppliers", "/api/supplier-watches", "/api/supplier-items", "/api/supplier-watch-settings", "/api/supplier-links", "/api/supplier-own-stocks", "/api/supplier-price-rules"]) {
      assert.equal((await call(path)).status, 401, path);
      assert.equal((await call(path, { token: apiToken })).status, 404, path);
    }
    for (const query of [
      "{ suppliers { data { id } } }",
      "{ supplierItems { data { id } } }",
      "{ supplierWatches { data { id } } }",
      "{ supplierWatchSetting { data { id } } }",
      "{ supplierLinks { data { id } } }",
      "{ supplierOwnStocks { data { id } } }",
      "{ supplierPriceRules { data { id } } }",
    ]) {
      const { body } = await call("/graphql", { token: apiToken, method: "POST", body: { query } });
      assert.match(body.errors[0].message, /Cannot query field/, query);
    }
  });

  test("the product fields stay out of the storefront responses but are kept in the database", async () => {
    const product = await fixtures.createProduct({ name: "Supplier linked", ruName: "Привязан" });
    const supplier = await documents(SUPPLIER_UID).create({ data: { name: "Linked", baseUrl: "https://three.example/" } });
    const item = await documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "42" } });
    for (const locale of ["uk", "ru"]) {
      await documents(PRODUCT_UID).update({
        documentId: product.documentId,
        locale,
        data: { supplierItem: item.documentId, supplierOption: "Red/Black" },
        status: "published",
      });
    }

    const stored = await documents(PRODUCT_UID).findOne({
      documentId: product.documentId,
      locale: "ru",
      status: "published",
      populate: { supplierItem: true },
    });
    assert.equal(stored.supplierOption, "Red/Black");
    assert.equal(stored.supplierItem.documentId, item.documentId);

    for (const status of ["draft", "published"]) {
      const { status: code, body } = await call(`/api/products/${product.documentId}?status=${status}&populate=*`, {
        token: apiToken,
      });
      assert.equal(code, 200);
      assert.equal(body.data.documentId, product.documentId);
      assert.ok(!Object.hasOwn(body.data, "supplierItem"));
      assert.ok(!Object.hasOwn(body.data, "supplierOption"));
    }
    for (const field of ["supplierOption", "supplierItem { documentId }"]) {
      const { body } = await call("/graphql", {
        token: apiToken,
        method: "POST",
        body: { query: `{ products { data { attributes { ${field} } } } }` },
      });
      assert.match(body.errors[0].message, /Cannot query field "supplier(Option|Item)"/);
    }

    const form = await admin("GET", `/content-manager/collection-types/${PRODUCT_UID}/${product.documentId}?locale=uk`);
    assert.equal(form.status, 200);
    assert.equal(form.body.data.supplierOption, "Red/Black");
    assert.equal(form.body.data.supplierItem.count, 1);
    const layout = await admin("GET", `/content-manager/content-types/${PRODUCT_UID}/configuration`);
    for (const field of ["supplierItem", "supplierOption"]) {
      assert.equal(layout.body.data.contentType.metadatas[field].edit.editable, false, `${field} is read-only in the admin`);
    }
  });

  test("supplier links are listed in the admin and through MCP, and a supplier's priority defaults to 100", async () => {
    const supplier = await documents(SUPPLIER_UID).create({ data: { name: "Prioritised", baseUrl: "https://five.example/" } });
    assert.equal(supplier.priority, 100);
    const item = await documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "9", name: "Linked in admin" } });
    const product = await fixtures.createProduct({ name: "Admin link" });
    const link = await documents(SUPPLIER_LINK_UID).create({ data: { product: ` ${product.documentId} `, supplierItem: item.documentId, supplierOption: " " } });
    assert.equal(link.product, product.documentId);
    assert.equal(link.supplierOption, null);
    assert.equal((await strapi.db.query(SUPPLIER_LINK_UID).findOne({ where: { id: link.id } })).linkKey, `${product.documentId}:${item.documentId}`);
    await assert.rejects(documents(SUPPLIER_LINK_UID).create({ data: { product: "missing", supplierItem: item.documentId } }), /Product missing not found/);
    await assert.rejects(documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId } }), /needs an existing supplier item/);

    const listed = await admin("GET", `/content-manager/collection-types/${SUPPLIER_LINK_UID}?filters[product][$eq]=${product.documentId}`);
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.deepEqual(listed.body.results.map((row) => row.documentId), [link.documentId]);
    const edited = await admin("PUT", `/content-manager/collection-types/${SUPPLIER_LINK_UID}/${link.documentId}`, { supplierOption: "Синій" });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal((await documents(SUPPLIER_LINK_UID).findOne({ documentId: link.documentId })).supplierOption, "Синій");

    const viaMcp = await callTool("list_supplier-link", {});
    assert.equal(viaMcp.isError, undefined, JSON.stringify(viaMcp));
    const listedByMcp = viaMcp.structuredContent.results.find((row) => row.documentId === link.documentId);
    assert.equal(listedByMcp.product, product.documentId);
    assert.equal(listedByMcp.supplierItem.documentId, item.documentId);
    const raised = await callTool("update_supplier", { documentId: supplier.documentId, data: { priority: 1 } });
    assert.equal(raised.isError, undefined, JSON.stringify(raised));
    assert.equal(raised.structuredContent.data.priority, 1);
  });

  test("MCP lists the new types for a token and refuses calls without one", async () => {
    const { status } = await mcp("tools/list", {}, null);
    assert.equal(status, 401);

    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "supplier", version: "0" } });
    const { body } = await mcp("tools/list", {});
    const names = body.result.tools.map((tool) => tool.name);
    for (const name of [
      "list_supplier",
      "create_supplier",
      "update_supplier",
      "list_supplier-watch",
      "create_supplier-watch",
      "list_supplier-item",
      "update_supplier-item",
      "get_supplier-watch-settings",
      "list_supplier-link",
      "get_supplier-link",
      "list_supplier-own-stock",
      "create_supplier-own-stock",
      "list_supplier-price-rule",
      "create_supplier-price-rule",
    ]) {
      assert.ok(names.includes(name), `${name} in ${names.filter((n) => n.includes("supplier")).join(", ")}`);
    }

    const created = await callTool("create_supplier", {
      data: { name: "Through MCP", baseUrl: "https://four.example/", mode: "apply" },
    });
    assert.equal(created.isError, undefined, JSON.stringify(created));
    assert.equal(created.structuredContent.data.mode, "apply");
    assert.equal(created.structuredContent.data.enabled, false);
    assert.equal(created.structuredContent.data.intervalDays, 7);

    const item = await documents(SUPPLIER_ITEM_UID).create({
      data: { supplier: created.structuredContent.data.documentId, externalId: "777" },
    });
    const drafted = await callTool("update_supplier-item", { documentId: item.documentId, data: { state: "drafted" } });
    assert.equal(drafted.isError, undefined, JSON.stringify(drafted));
    assert.equal(drafted.structuredContent.data.state, "drafted");
    const read = await callTool("get_supplier-item", { documentId: item.documentId });
    assert.equal(read.structuredContent.data.state, "drafted");
    assert.equal(read.structuredContent.data.externalId, "777");
    assert.equal(read.structuredContent.data.supplier.documentId, created.structuredContent.data.documentId);
    const form = await admin("GET", `/content-manager/collection-types/${SUPPLIER_ITEM_UID}/${item.documentId}`);
    assert.equal(form.body.data.state, "drafted");

    const clash = await callTool("create_supplier-item", {
      data: { supplier: created.structuredContent.data.documentId, externalId: "777" },
    });
    assert.equal(clash.isError, true);
    assert.match(JSON.stringify(clash.content), /already has an item/);
  });

  test("supplier item cost writes, queries and delete responses respect MCP permissions", async () => {
    const supplier = await documents(SUPPLIER_UID).create({ data: { name: "Cost visibility", baseUrl: "https://supplier.example/" } });
    const createItem = async (externalId, costPrice, costChangedAt) => {
      const response = await callTool("create_supplier-item", {
        data: { supplier: supplier.documentId, externalId, costPrice, costChangedAt },
      });
      assert.equal(response.isError, undefined, JSON.stringify(response));
      assert.equal(Number(response.structuredContent.data.costPrice), costPrice);
      assert.equal(response.structuredContent.data.costChangedAt, costChangedAt);
      return response.structuredContent.data.documentId;
    };
    const stamp = "2026-12-10T00:00:00.000Z";
    const item = await createItem("cost-visibility-1", 825, stamp);
    const secondItem = await createItem("cost-visibility-2", 1000, stamp);
    const changedAt = "2026-12-11T00:00:00.000Z";
    const updated = await callTool("update_supplier-item", { documentId: item, data: { costPrice: 850, costChangedAt: changedAt } });
    assert.equal(updated.isError, undefined, JSON.stringify(updated));
    assert.equal(Number(updated.structuredContent.data.costPrice), 850);
    assert.equal(updated.structuredContent.data.costChangedAt, changedAt);

    const calls = [
      ["get_supplier-item", { documentId: item }, (body) => body.data],
      ["list_supplier-item", { filters: { externalId: "cost-visibility-1" } }, (body) => body.results[0]],
    ];
    for (const [name, args, rowOf] of calls) {
      const allowed = await callTool(name, args);
      const denied = await callTool(name, args, costBlindToken);
      assert.equal(allowed.isError, undefined, JSON.stringify(allowed));
      assert.equal(denied.isError, undefined, JSON.stringify(denied));
      assert.equal(Number(rowOf(allowed.structuredContent).costPrice), 850);
      assert.equal(rowOf(allowed.structuredContent).costChangedAt, changedAt);
      assert.equal(rowOf(denied.structuredContent).documentId, item);
      assert.doesNotMatch(JSON.stringify(denied), /costPrice|costChangedAt/);
    }

    const filtered = await callTool("list_supplier-item", { filters: { $and: [{ costPrice: { $lt: 1000 } }, { costChangedAt: changedAt }] } });
    assert.equal(filtered.isError, undefined, JSON.stringify(filtered));
    assert.deepEqual(filtered.structuredContent.results.map(({ documentId }) => documentId), [item]);
    const byExternalId = { externalId: { $startsWith: "cost-visibility-" } };
    for (const sort of ["costPrice:desc", ["costPrice:desc"], { costPrice: "desc" }, [{ costPrice: "desc" }]]) {
      const args = { filters: byExternalId, sort };
      const allowed = await callTool("list_supplier-item", args);
      assert.equal(allowed.isError, undefined, JSON.stringify(allowed));
      assert.deepEqual(allowed.structuredContent.results.map(({ documentId }) => documentId), [secondItem, item]);
      const denied = await callTool("list_supplier-item", args, costBlindToken);
      assert.equal(denied.isError, true);
    }
    for (const query of [
      { filters: { costPrice: 850 } },
      { filters: { $or: [byExternalId, { $not: { costChangedAt: changedAt } }] } },
      { sort: "costChangedAt:desc" },
    ]) {
      const denied = await callTool("list_supplier-item", query, costBlindToken);
      assert.equal(denied.isError, true);
    }
    const allowedDelete = await callTool("delete_supplier-item", { documentId: secondItem });
    assert.equal(allowedDelete.isError, undefined, JSON.stringify(allowedDelete));
    assert.equal(await documents(SUPPLIER_ITEM_UID).findOne({ documentId: secondItem }), null);
    const deniedDelete = await callTool("delete_supplier-item", { documentId: item }, costBlindToken);
    assert.equal(deniedDelete.isError, undefined, JSON.stringify(deniedDelete));
    assert.equal(await documents(SUPPLIER_ITEM_UID).findOne({ documentId: item }), null);
    assert.doesNotMatch(JSON.stringify(deniedDelete), /costPrice|costChangedAt/);
  });

  test("dealer evidence schema is stored as JSON and hidden in the Content Manager", async () => {
    const supplier = await documents(SUPPLIER_UID).create({ data: { name: "Evidence storage", baseUrl: "https://evidence.example/" } });
    const evidence = { externalId: "evidence-1", checkedCostKop: 13000, colors: [{ name: "Синий", colorSku: "00817-B" }], stormSku: null };
    const old = await documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "evidence-0" } });
    const item = await documents(SUPPLIER_ITEM_UID).create({
      data: { supplier: supplier.documentId, externalId: "evidence-1", dealerEvidence: evidence },
    });
    const stored = async ({ id }) => (await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { id } })).dealerEvidence;
    assert.equal(await stored(old), null);
    assert.deepEqual(await stored(item), evidence);

    const form = await admin("GET", `/content-manager/content-types/${SUPPLIER_ITEM_UID}/configuration`);
    assert.equal(form.status, 200, JSON.stringify(form.body));
    const { metadatas, layouts } = form.body.data.contentType;
    const unlabelled = ({ label, ...meta }) => meta;
    assert.deepEqual(unlabelled(metadatas.dealerEvidence.edit), unlabelled(metadatas.supplierKey.edit));
    assert.deepEqual([metadatas.dealerEvidence.edit.visible, metadatas.dealerEvidence.edit.editable], [false, false]);
    assert.deepEqual(unlabelled(metadatas.dealerEvidence.list), unlabelled(metadatas.supplierKey.list));
    assert.deepEqual([metadatas.dealerEvidence.list.searchable, metadatas.dealerEvidence.list.sortable], [false, false]);
    assert.equal(layouts.list.includes("dealerEvidence"), false);
    assert.equal(JSON.stringify(layouts.edit).includes("dealerEvidence"), JSON.stringify(layouts.edit).includes("supplierKey"));
  });

  test("MCP returns the private product fields but cannot write them", async () => {
    const product = await fixtures.createProduct({ name: "Mcp private" });
    await documents(PRODUCT_UID).update({
      documentId: product.documentId,
      locale: "uk",
      data: { supplierOption: "Blue" },
      status: "published",
    });

    const write = await callTool("update_product", {
      documentId: product.documentId,
      locale: "uk",
      data: { supplierOption: "Green" },
    });
    assert.equal(write.isError, true, JSON.stringify(write));
    assert.match(JSON.stringify(write.content), /Unrecognized key: \\"supplierOption\\"/);

    const read = await callTool("get_product", { documentId: product.documentId, locale: "uk", status: "draft" });
    assert.equal(read.isError, undefined, JSON.stringify(read));
    assert.equal(read.structuredContent.data.supplierOption, "Blue");
    assert.ok(Object.hasOwn(read.structuredContent.data, "supplierItem"));

    const stored = await documents(PRODUCT_UID).findOne({ documentId: product.documentId, locale: "uk" });
    assert.equal(stored.supplierOption, "Blue");
  });

  test("the settings single type can be written and read", async () => {
    await documents(SUPPLIER_WATCH_SETTINGS_UID).create({
      data: { telegramChatId: "-100123", telegramThreadId: 7, reviewsThreadId: 9, bannedBrands: ["Banned"], bannedCategoryUrls: ["https://opt.kalyanchik.ua/accessories/nakladki-dlja-kaljana/"] },
    });
    const settings = await documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
    assert.equal(settings.telegramChatId, "-100123");
    assert.equal(settings.telegramThreadId, 7);
    assert.equal(settings.reviewsThreadId, 9);
    assert.deepEqual(settings.bannedBrands, ["Banned"]);

    const margin = await callTool("write_supplier-watch-settings", { data: { minMarginPercent: 20 } });
    assert.equal(margin.isError, undefined, JSON.stringify(margin));
    const stamped = await documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
    assert.deepEqual([Number(stamped.minMarginPercent), Boolean(stamped.minMarginChangedAt), stamped.telegramChatId], [20, true, "-100123"]);
    const refused = await callTool("write_supplier-watch-settings", { data: { minMarginPercent: 100 } });
    assert.equal(refused.isError, true, JSON.stringify(refused));
    const off = await callTool("write_supplier-watch-settings", { data: { minMarginPercent: 0 } });
    assert.equal(off.isError, undefined, JSON.stringify(off));
    assert.equal((await documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst()).minMarginPercent, null);

    const watch = await documents(SUPPLIER_WATCH_UID).create({
      data: { title: "Hornet hookahs", listingUrl: "https://opt.kalyanchik.ua/kaljany/kalny-hornet/" },
    });
    assert.equal(watch.enabled, true);
    assert.equal(watch.trackNew, true);
    assert.equal(watch.requireInStock, false);
  });
});
