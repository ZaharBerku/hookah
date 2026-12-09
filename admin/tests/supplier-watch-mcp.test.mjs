import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_UIDS } = require("../src/supplier-watch/content-types.js");
const { MCP_LIST_CAP, capLists } = require("../src/supplier-watch/mcp-tools.js");

describe("supplier watch MCP run output", () => {
  test("every list is cut to the cap and the cut is counted", () => {
    const items = (count) => Array.from({ length: count }, (_, index) => ({ externalId: String(index), options: [{ name: "x" }] }));
    const result = {
      status: "ok",
      startedAt: "2026-12-09T03:00:00.000Z",
      crawl: { bannedListings: [], watches: [{ watch: { documentId: "w1" }, newItems: items(320), goneItems: items(3), errors: items(51) }] },
      apply: { changes: items(MCP_LIST_CAP), warnings: items(75), heldBack: [], excluded: items(200) },
      telegram: { sent: true },
    };
    const capped = capLists(result);
    assert.equal(MCP_LIST_CAP, 50);
    assert.equal(capped.crawl.watches[0].newItems.length, 50);
    assert.equal(capped.crawl.watches[0].goneItems.length, 3);
    assert.equal(capped.apply.changes.length, 50);
    assert.deepEqual(capped.truncated, {
      "crawl.watches.0.newItems": 270,
      "crawl.watches.0.errors": 1,
      "apply.warnings": 25,
      "apply.excluded": 150,
    });
    assert.equal(capped.listCap, 50);
    assert.equal(capped.status, "ok");
    assert.deepEqual(capped.telegram, { sent: true });
    assert.equal(result.crawl.watches[0].newItems.length, 320, "the run result itself is not changed");
    assert.ok(JSON.stringify(capped).length < 20_000);
  });
});

describe("supplier watch MCP tools", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let fullToken;
  let supplierOnlyToken;
  let productOnlyToken;

  const mcp = async (method, params, token) => {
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

  const initialize = (token) =>
    mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "supplier", version: "0" } }, token);

  const callTool = async (name, args, token = fullToken) => {
    await initialize(token);
    const { body } = await mcp("tools/call", { name, arguments: args }, token);
    return body.result ?? body.error;
  };

  const tokenFor = async (subjects, owner) => {
    const superAdmin = await strapi.service("admin::role").getSuperAdmin();
    const granted = await strapi.db.query("admin::permission").findMany({
      where: { role: superAdmin.id, subject: { $in: subjects } },
    });
    const { accessKey } = await strapi.service("admin::api-token-admin").create(
      {
        name: `mcp ${randomUUID()}`,
        description: "",
        lifespan: null,
        adminPermissions: granted
          .filter(({ action }) => /explorer\.(read|create|update)$/.test(action))
          .map(({ action, subject, properties }) => ({ action, subject, properties, conditions: [] })),
      },
      owner
    );
    return accessKey;
  };

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_mcp", listen: true, env: { MCP_ENABLED: "true", TELEGRAM_BOT_TOKEN: "" } });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    const superAdmin = await strapi.service("admin::role").getSuperAdmin();
    const owner = await strapi.service("admin::user").create({
      email: `owner-${randomUUID()}@example.com`,
      firstname: "Owner",
      lastname: "Test",
      password: "Test-password-1",
      isActive: true,
      roles: [superAdmin.id],
    });
    fullToken = await tokenFor([...SUPPLIER_WATCH_UIDS, PRODUCT_UID], owner);
    supplierOnlyToken = await tokenFor([SUPPLIER_UID], owner);
    productOnlyToken = await tokenFor([PRODUCT_UID], owner);
  });

  after(() => app?.stop());

  const rows = (product) =>
    fixtures
      .products()
      .where("document_id", product.documentId)
      .orderBy("id")
      .select("id", "locale", "published_at", "name", "supplier_option", "updated_at");

  const linkedItems = async (product) => {
    const found = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["id"],
      where: { documentId: product.documentId },
      populate: { supplierItem: { select: ["documentId"] } },
      orderBy: { id: "asc" },
    });
    return found.map((row) => row.supplierItem?.documentId ?? null);
  };

  test("the tools need a token with the right permissions", async () => {
    assert.equal((await mcp("tools/list", {}, null)).status, 401);

    await initialize(fullToken);
    const names = (await mcp("tools/list", {}, fullToken)).body.result.tools.map((tool) => tool.name);
    assert.ok(names.includes("supplier_watch_run"));
    assert.ok(names.includes("supplier_watch_link"));

    await initialize(productOnlyToken);
    const productNames = (await mcp("tools/list", {}, productOnlyToken)).body.result.tools.map((tool) => tool.name);
    assert.equal(productNames.includes("supplier_watch_run"), false, "running needs the supplier permission");
    const refused = await callTool("supplier_watch_run", { supplier: "x", mode: "report" }, productOnlyToken);
    assert.match(refused.message, /supplier_watch_run disabled/);

    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp gate", enabled: true, mode: "apply" } });
    const applying = await callTool("supplier_watch_run", { supplier: supplier.documentId }, supplierOnlyToken);
    assert.equal(applying.isError, true);
    assert.match(applying.content[0].text, /needs the update permission on products/);
    const reporting = await callTool("supplier_watch_run", { supplier: supplier.documentId, mode: "report" }, supplierOnlyToken);
    assert.equal(reporting.isError, undefined, JSON.stringify(reporting));
    assert.equal(reporting.structuredContent.mode, "report");

    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "1" } });
    const product = await fixtures.createProduct({ name: "Gate product" });
    const linkWithoutItemRight = await callTool(
      "supplier_watch_link",
      { product: product.documentId, supplierItem: item.documentId },
      productOnlyToken
    );
    assert.equal(linkWithoutItemRight.isError, true);
    assert.deepEqual(await linkedItems(product), [null, null]);
  });

  test("a run cannot raise the mode and reports without Telegram config", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp report", enabled: true, mode: "report" } });

    const result = await callTool("supplier_watch_run", { supplier: supplier.documentId, mode: "apply" });

    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.equal(result.structuredContent.mode, "report");
    assert.equal(result.structuredContent.requestedMode, "apply");
    assert.equal(result.structuredContent.status, "skipped");
    assert.equal(result.structuredContent.reason.code, "no-watches");
    assert.deepEqual(result.structuredContent.telegram, { sent: false, reason: "not-configured", messages: 0 });
    assert.equal(result.structuredContent.listCap, 50);
    assert.deepEqual(result.structuredContent.truncated, {});
    assert.match(result.content[0].text, /Обхід пропущено: немає увімкнених правил/);
    assert.equal((await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } })).lastRunStatus, "skipped");

    const invalid = await callTool("supplier_watch_run", { supplier: supplier.documentId, mode: "turbo" });
    assert.ok(invalid.isError || invalid.code, JSON.stringify(invalid));
  });

  test("linking writes every row of the product without publishing, and unlinking clears them", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp link" } });
    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "10277", name: "Hornet Wing" } });
    const product = await fixtures.createProduct({ name: "Wing red", ruName: "Винг красный" });
    await strapi.documents(PRODUCT_UID).update({ documentId: product.documentId, locale: "uk", data: { name: "Draft only edit" } });
    const before = await rows(product);
    assert.equal(before.length, 4);

    const linked = await callTool("supplier_watch_link", {
      product: product.documentId,
      supplierItem: item.documentId,
      supplierOption: " Червоний ",
    });

    assert.equal(linked.isError, undefined, JSON.stringify(linked));
    assert.equal(linked.structuredContent.rows, 4);
    assert.deepEqual(linked.structuredContent.supplierItem, { documentId: item.documentId, name: "Hornet Wing", state: "linked" });
    assert.equal(linked.structuredContent.supplierOption, "Червоний");
    assert.deepEqual(await linkedItems(product), [item.documentId, item.documentId, item.documentId, item.documentId]);
    const after = await rows(product);
    assert.deepEqual(after.map((row) => row.supplier_option), ["Червоний", "Червоний", "Червоний", "Червоний"]);
    assert.deepEqual(
      after.map((row) => [row.id, row.locale, Boolean(row.published_at), row.name]),
      before.map((row) => [row.id, row.locale, Boolean(row.published_at), row.name]),
      "nothing is published"
    );
    assert.deepEqual(
      after.map((row) => new Date(row.updated_at).getTime()),
      before.map((row) => new Date(row.updated_at).getTime()),
      "the draft and published versions keep their modification state"
    );
    assert.equal((await strapi.documents(SUPPLIER_ITEM_UID).findOne({ documentId: item.documentId })).state, "linked");

    const unlinked = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: null });
    assert.equal(unlinked.isError, undefined, JSON.stringify(unlinked));
    assert.equal(unlinked.structuredContent.supplierItem, null);
    assert.deepEqual(unlinked.structuredContent.previousSupplierItems, [item.documentId]);
    assert.deepEqual(await linkedItems(product), [null, null, null, null]);
    assert.deepEqual((await rows(product)).map((row) => row.supplier_option), [null, null, null, null]);

    const missing = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: "nope" });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /Supplier item nope not found/);
    const noProduct = await callTool("supplier_watch_link", { product: "nope", supplierItem: item.documentId });
    assert.equal(noProduct.isError, true);
    assert.match(noProduct.content[0].text, /Product nope not found/);
  });

  test("a drafted or ignored item keeps its state when linked", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp drafted" } });
    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "5", state: "drafted" } });
    const product = await fixtures.createProduct({ name: "Drafted link", publish: false });
    const linked = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: item.documentId });
    assert.equal(linked.structuredContent.supplierItem.state, "drafted");
    assert.equal(linked.structuredContent.supplierOption, null);
    assert.deepEqual(await linkedItems(product), [item.documentId]);
  });
});
