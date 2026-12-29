import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_OWN_STOCK_UID,
  SUPPLIER_PRICE_RULE_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_WATCH_UIDS,
  BRAND_UID,
} = require("../src/supplier-watch/content-types.js");
const { MCP_LIST_CAP, capLists, restrictSupplierItemMcpCosts } = require("../src/supplier-watch/mcp-tools.js");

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

describe("supplier item cost sort permissions", () => {
  test("checks every field in string, array and object sorts", async () => {
    let registered;
    const strapi = {
      ai: { mcp: { isEnabled: () => true, registerTool: (tool) => { registered = tool; } } },
    };
    restrictSupplierItemMcpCosts(strapi);
    const accepted = { structuredContent: { ok: true } };
    strapi.ai.mcp.registerTool({ name: "list_supplier-item", createHandler: () => async () => accepted });
    const limited = registered.createHandler(strapi, { userAbility: { can: () => false } });
    const allowed = registered.createHandler(strapi, { userAbility: { can: () => true } });

    for (const sort of [
      "name:asc,costPrice:desc",
      "name:asc, costChangedAt :asc",
      ["name:asc", "price:asc, costPrice:desc"],
      ["name:asc", "costChangedAt:asc"],
      { name: "asc", costPrice: "desc" },
      [{ name: "asc" }, { costChangedAt: "asc" }],
    ]) {
      const args = { sort };
      assert.equal((await limited({ args })).isError, true, JSON.stringify(sort));
      assert.equal(await allowed({ args }), accepted);
    }
    assert.deepEqual((await limited({ args: { sort: "name:asc,price:desc" } })).structuredContent, { ok: true });
  });
});

describe("supplier item dealer evidence", () => {
  const evidence = { checkedCostKop: 13000, colors: [{ name: "Синий", colorSku: "00817-B" }], stormSku: "ST-07" };
  const row = (documentId) => ({ documentId, costPrice: 130, costChangedAt: "2026-12-10T00:00:00.000Z", dealerEvidence: evidence });
  const wrap = (name, body) => {
    let registered;
    const strapi = { ai: { mcp: { isEnabled: () => true, registerTool: (tool) => { registered = tool; } } } };
    restrictSupplierItemMcpCosts(strapi);
    const calls = [];
    strapi.ai.mcp.registerTool({
      name,
      createHandler: () => async (request) => {
        calls.push(request);
        return { structuredContent: body, content: [{ type: "text", text: JSON.stringify(body) }] };
      },
    });
    const handlerFor = (canReadCost) => registered.createHandler(strapi, { userAbility: { can: () => canReadCost } });
    return { calls, handlerFor };
  };
  const leaks = (result) => /dealerEvidence|00817-B|ST-07/.test(JSON.stringify(result));

  test("dealer evidence stays internal in generic handler results for every role", async () => {
    const bodies = {
      "get_supplier-item": { data: row("a"), meta: {} },
      "list_supplier-item": { results: [row("a"), row("b")], pagination: { page: 1, pageSize: 25, pageCount: 1, total: 2 } },
      "create_supplier-item": { data: row("a") },
      "update_supplier-item": { data: row("a") },
      "delete_supplier-item": { data: row("a") },
    };
    for (const [name, body] of Object.entries(bodies)) {
      const { handlerFor } = wrap(name, body);
      const full = await handlerFor(true)({ args: {} });
      const limited = await handlerFor(false)({ args: {} });
      assert.equal(leaks(full), false, name);
      assert.equal(leaks(limited), false, name);
      const rowOf = (result) => result.structuredContent.data ?? result.structuredContent.results[0];
      assert.deepEqual(rowOf(full), { documentId: "a", costPrice: 130, costChangedAt: "2026-12-10T00:00:00.000Z" }, name);
      assert.deepEqual(rowOf(limited), { documentId: "a" }, name);
      assert.equal(full.content[0].text, JSON.stringify(full.structuredContent), name);
      assert.equal(limited.content[0].text, JSON.stringify(limited.structuredContent), name);
    }

    const textOnly = { content: [{ type: "text", text: JSON.stringify({ data: row("a") }) }] };
    let registered;
    const strapi = { ai: { mcp: { isEnabled: () => true, registerTool: (tool) => { registered = tool; } } } };
    restrictSupplierItemMcpCosts(strapi);
    strapi.ai.mcp.registerTool({ name: "get_supplier-item", createHandler: () => async () => textOnly });
    const hidden = await registered.createHandler(strapi, { userAbility: { can: () => true } })({ args: {} });
    assert.equal(hidden.isError, true);
    assert.equal(leaks(hidden), false);
  });

  test("dealer evidence stays internal in filters, sorts and written data before the generic handler runs", async () => {
    const requests = [
      ["list_supplier-item", { filters: { dealerEvidence: { $notNull: true } } }],
      ["list_supplier-item", { filters: { $or: [{ name: "x" }, { $not: { dealerEvidence: { $null: true } } }] } }],
      ["list_supplier-item", { filters: { $and: [{ "dealerEvidence.stormSku": "ST-07" }] } }],
      ["list_supplier-item", { sort: "dealerEvidence:desc" }],
      ["list_supplier-item", { sort: "name:asc, dealerEvidence :desc" }],
      ["list_supplier-item", { sort: "dealerEvidence" }],
      ["list_supplier-item", { sort: ["name:asc", "dealerEvidence.stormSku:asc"] }],
      ["list_supplier-item", { sort: { dealerEvidence: "asc" } }],
      ["list_supplier-item", { sort: [{ name: "asc" }, { dealerEvidence: "desc" }] }],
      ["create_supplier-item", { data: { externalId: "1", dealerEvidence: evidence } }],
      ["update_supplier-item", { documentId: "a", data: { name: "x", dealerEvidence: null } }],
    ];
    for (const [name, args] of requests) {
      const { calls, handlerFor } = wrap(name, { data: row("a") });
      for (const canReadCost of [true, false]) {
        const refused = await handlerFor(canReadCost)({ args });
        assert.equal(refused.isError, true, JSON.stringify(args));
        assert.equal(leaks(refused), false);
      }
      assert.deepEqual(calls, [], JSON.stringify(args));
    }

    const { calls, handlerFor } = wrap("update_supplier-item", { data: row("a") });
    const args = { documentId: "a", data: { name: "dealerEvidence" }, filters: { name: "dealerEvidence" }, sort: "name:asc" };
    assert.equal((await handlerFor(true)({ args })).isError, undefined);
    assert.equal(calls.length, 1, "a value that only spells the field name is not a reference to it");

    const other = wrap("list_supplier", { results: [{ documentId: "s", dealerEvidence: "kept" }] });
    assert.deepEqual((await other.handlerFor(false)({ args: { sort: "dealerEvidence:asc" } })).structuredContent, { results: [{ documentId: "s", dealerEvidence: "kept" }] });
  });
});

describe("supplier full-run ID", () => {
  const fullRunId = "3f0c2a52-7d1b-4a58-9f2e-6f0f6d0a9b11";
  const row = (documentId) => ({ documentId, name: "Dealer", runOwner: "kept", dealerFullRunId: fullRunId });
  const wrap = (name, body) => {
    let registered;
    const strapi = { ai: { mcp: { isEnabled: () => true, registerTool: (tool) => { registered = tool; } } } };
    restrictSupplierItemMcpCosts(strapi);
    const calls = [];
    strapi.ai.mcp.registerTool({
      name,
      createHandler: () => async (request) => {
        calls.push(request);
        return { structuredContent: body, content: [{ type: "text", text: JSON.stringify(body) }] };
      },
    });
    const handlerFor = (canReadCost) => registered.createHandler(strapi, { userAbility: { can: () => canReadCost } });
    return { calls, handlerFor };
  };
  const leaks = (result) => /dealer_?full_?run_?id|3f0c2a52/i.test(JSON.stringify(result));

  test("the full-run ID stays internal in generic supplier results for every role", async () => {
    const bodies = {
      get_supplier: { data: row("a"), meta: {} },
      list_supplier: { results: [row("a"), row("b")], pagination: { page: 1, pageSize: 25, pageCount: 1, total: 2 } },
      create_supplier: { data: row("a") },
      update_supplier: { data: row("a") },
      delete_supplier: { data: row("a") },
    };
    for (const [name, body] of Object.entries(bodies)) {
      const { handlerFor } = wrap(name, body);
      for (const canReadCost of [true, false]) {
        const shown = await handlerFor(canReadCost)({ args: {} });
        assert.equal(leaks(shown), false, name);
        assert.deepEqual(shown.structuredContent.data ?? shown.structuredContent.results[0], { documentId: "a", name: "Dealer", runOwner: "kept" }, name);
        assert.equal(shown.content[0].text, JSON.stringify(shown.structuredContent), name);
      }
    }

    const plain = { data: { documentId: "a", name: "Dealer" } };
    const untouched = wrap("get_supplier", plain);
    const passed = await untouched.handlerFor(false)({ args: {} });
    assert.deepEqual([passed.structuredContent, passed.content[0].text], [plain, JSON.stringify(plain)], "a result without the ID passes as it is");

    let registered;
    const strapi = { ai: { mcp: { isEnabled: () => true, registerTool: (tool) => { registered = tool; } } } };
    restrictSupplierItemMcpCosts(strapi);
    strapi.ai.mcp.registerTool({ name: "get_supplier", createHandler: () => async () => ({ content: [{ type: "text", text: JSON.stringify({ data: row("a") }) }] }) });
    const hidden = await registered.createHandler(strapi, { userAbility: { can: () => true } })({ args: {} });
    assert.equal(hidden.isError, true);
    assert.equal(leaks(hidden), false);
  });

  test("the full-run ID stays internal in filters, sorts and written data before the generic handler runs", async () => {
    const requests = [
      ["list_supplier", { filters: { dealerFullRunId: { $notNull: true } } }],
      ["list_supplier", { filters: { dealerFullRunId: fullRunId } }],
      ["list_supplier", { filters: { $or: [{ name: "x" }, { $not: { dealerFullRunId: { $startsWith: "3" } } }] } }],
      ["list_supplier", { filters: { $and: [{ dealer_full_run_id: { $null: true } }] } }],
      ["list_supplier", { sort: "dealerFullRunId:desc" }],
      ["list_supplier", { sort: "name:asc, dealerFullRunId :desc" }],
      ["list_supplier", { sort: "DealerFullRunId" }],
      ["list_supplier", { sort: ["name:asc", "dealer_full_run_id:asc"] }],
      ["list_supplier", { sort: { dealerFullRunId: "asc" } }],
      ["list_supplier", { sort: [{ name: "asc" }, { dealerFullRunId: "desc" }] }],
      ["create_supplier", { data: { name: "x", dealerFullRunId: fullRunId } }],
      ["update_supplier", { documentId: "a", data: { name: "x", dealerFullRunId: null } }],
    ];
    for (const [name, args] of requests) {
      const { calls, handlerFor } = wrap(name, { data: row("a") });
      for (const canReadCost of [true, false]) {
        const refused = await handlerFor(canReadCost)({ args });
        assert.equal(refused.isError, true, JSON.stringify(args));
        assert.equal(leaks(refused), false);
      }
      assert.deepEqual(calls, [], JSON.stringify(args));
    }

    const { calls, handlerFor } = wrap("update_supplier", { data: { documentId: "a" } });
    const args = { documentId: "a", data: { name: "dealerFullRunId" }, filters: { name: "dealerFullRunId" }, sort: "name:asc,runHour:desc" };
    assert.equal((await handlerFor(false)({ args })).isError, undefined);
    assert.equal(calls.length, 1, "a value that only spells the field name is not a reference to it");

    const watch = wrap("list_supplier-watch", { results: [{ documentId: "w", dealerFullRunId: "kept" }] });
    assert.deepEqual(
      (await watch.handlerFor(false)({ args: { sort: "dealerFullRunId:asc" } })).structuredContent,
      { results: [{ documentId: "w", dealerFullRunId: "kept" }] },
      "the tools of other content types are left as they are"
    );
  });
});

describe("supplier watch MCP tools", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let fullToken;
  let supplierOnlyToken;
  let productOnlyToken;
  let ukOnlyToken;
  let restrictedSampleTokens;
  let linkOnlyToken;
  let ownStockOnlyToken;
  let priceRuleOnlyToken;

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

  const tokenFor = async (subjects, owner, adjust = (permission) => permission) => {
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
          .map(({ action, subject, properties }) => adjust({ action, subject, properties, conditions: [] })),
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
    linkOnlyToken = await tokenFor([SUPPLIER_LINK_UID, SUPPLIER_ITEM_UID], owner);
    ownStockOnlyToken = await tokenFor([SUPPLIER_OWN_STOCK_UID, SUPPLIER_ITEM_UID], owner);
    priceRuleOnlyToken = await tokenFor([SUPPLIER_PRICE_RULE_UID, SUPPLIER_ITEM_UID], owner);
    ukOnlyToken = await tokenFor([...SUPPLIER_WATCH_UIDS, PRODUCT_UID], owner, (permission) =>
      permission.subject === PRODUCT_UID && permission.action.endsWith(".update")
        ? { ...permission, properties: { ...permission.properties, locales: ["uk"] } }
        : permission
    );
    restrictedSampleTokens = await Promise.all([
      tokenFor([SUPPLIER_UID, PRODUCT_UID], owner, (permission) =>
        permission.subject === PRODUCT_UID && permission.action.endsWith(".read")
          ? { ...permission, properties: { ...permission.properties, locales: ["uk"] } }
          : permission
      ),
      tokenFor([SUPPLIER_UID, PRODUCT_UID], owner, (permission) =>
        permission.subject === PRODUCT_UID && permission.action.endsWith(".read")
          ? { ...permission, conditions: ["admin::is-creator"] }
          : permission
      ),
    ]);
  });

  after(() => app?.stop());

  const rows = (product) =>
    fixtures
      .products()
      .where("document_id", product.documentId)
      .orderBy("id")
      .select("id", "locale", "published_at", "name", "supplier_option", "updated_at");

  const linkedItems = async (product) => {
    const found = await strapi.db.query(SUPPLIER_LINK_UID).findMany({
      select: ["supplierOption"],
      where: { product: product.documentId },
      populate: { supplierItem: { select: ["documentId"] } },
      orderBy: { id: "asc" },
    });
    return found.map((row) => [row.supplierItem?.documentId ?? null, row.supplierOption ?? null]);
  };

  test("the dealer sample accepts full locale access and refuses restricted read permissions", async () => {
    const args = { supplier: "nonexistent-supplier" };
    const full = await callTool("supplier_watch_dealer_sample", args);
    assert.match(full.structuredContent.message, /Select a kalyanchik-opt supplier/);

    for (const token of restrictedSampleTokens) {
      const restricted = await callTool("supplier_watch_dealer_sample", args, token);
      assert.equal(restricted.isError, true);
      assert.match(restricted.structuredContent.message, /unconditional read access to product purchase prices/);
    }
  });

  test("the tools need a token with the right permissions", async () => {
    assert.equal((await mcp("tools/list", {}, null)).status, 401);

    await initialize(fullToken);
    const tools = (await mcp("tools/list", {}, fullToken)).body.result.tools;
    const names = tools.map((tool) => tool.name);
    assert.match(tools.find((tool) => tool.name === "supplier_watch_price_rules").description, /supplier, markup and fixed prices/);
    assert.ok(names.includes("supplier_watch_run"));
    assert.ok(names.includes("supplier_watch_link"));
    assert.ok(names.includes("supplier_watch_unlink"));
    assert.ok(names.includes("supplier_watch_own_stock"));
    assert.ok(names.includes("supplier_watch_price_rule"));
    assert.ok(names.includes("supplier_watch_price_rules"));
    assert.ok(names.includes("supplier_watch_dealer_sample"));

    const dealerSample = await callTool("supplier_watch_dealer_sample", { supplier: "x" }, supplierOnlyToken);
    assert.equal(dealerSample.isError, true);
    assert.match(dealerSample.structuredContent.message, /read access to product purchase prices/);

    await initialize(productOnlyToken);
    const productNames = (await mcp("tools/list", {}, productOnlyToken)).body.result.tools.map((tool) => tool.name);
    assert.equal(productNames.includes("supplier_watch_run"), false, "running needs the supplier permission");
    assert.equal(productNames.includes("supplier_watch_dealer_sample"), false);
    const productOnlySample = await callTool("supplier_watch_dealer_sample", { supplier: "x" }, productOnlyToken);
    assert.match(productOnlySample.message, /supplier_watch_dealer_sample disabled/);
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
    assert.deepEqual(await linkedItems(product), []);

    await strapi.documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId, supplierItem: item.documentId } });
    const unlinkWithoutItemRight = await callTool(
      "supplier_watch_unlink",
      { product: product.documentId, supplierItem: item.documentId },
      productOnlyToken
    );
    assert.equal(unlinkWithoutItemRight.isError, true);
    assert.match(unlinkWithoutItemRight.content[0].text, /Nothing was unlinked: this needs the update permission on supplier items/);
    assert.deepEqual(await linkedItems(product), [[item.documentId, null]]);
  });

  test("dealer evidence stays internal for both roles through list_supplier-item and get_supplier-item", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp evidence" } });
    const evidence = { externalId: "evidence-1", checkedCostKop: 13000, colors: [{ name: "Синий", colorSku: "00817-B" }], stormSku: "ST-07" };
    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({
      data: { supplier: supplier.documentId, externalId: "evidence-1", name: "Evidence", costPrice: 130, dealerEvidence: evidence },
    });
    const stored = async () => (await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { id: item.id } })).dealerEvidence;
    assert.deepEqual(await stored(), evidence);
    const leaks = (result) => /dealerEvidence|00817-B|ST-07/.test(JSON.stringify(result));

    for (const [token, readsCost] of [[fullToken, true], [linkOnlyToken, false]]) {
      const read = await callTool("get_supplier-item", { documentId: item.documentId }, token);
      assert.equal(read.isError, undefined, JSON.stringify(read));
      assert.equal(read.structuredContent.data.documentId, item.documentId);
      assert.equal(leaks(read), false);
      assert.equal(read.content[0].text, JSON.stringify(read.structuredContent));
      assert.equal(Object.hasOwn(read.structuredContent.data, "costPrice"), readsCost);
      if (readsCost) assert.equal(Number(read.structuredContent.data.costPrice), 130);

      const listed = await callTool("list_supplier-item", { filters: { externalId: "evidence-1" } }, token);
      assert.equal(listed.isError, undefined, JSON.stringify(listed));
      assert.deepEqual(listed.structuredContent.results.map(({ documentId }) => documentId), [item.documentId]);
      assert.equal(leaks(listed), false);
      assert.equal(Object.hasOwn(listed.structuredContent.results[0], "costPrice"), readsCost);

      for (const query of [
        { filters: { dealerEvidence: { $notNull: true } } },
        { filters: { $or: [{ externalId: "evidence-1" }, { $not: { dealerEvidence: { $null: true } } }] } },
        { sort: "dealerEvidence:desc" },
        { sort: "externalId:asc,dealerEvidence:desc" },
        { sort: { dealerEvidence: "asc" } },
      ]) {
        const refused = await callTool("list_supplier-item", query, token);
        assert.ok(refused.isError || refused.code, JSON.stringify(query));
        assert.equal(/00817-B|ST-07/.test(JSON.stringify(refused)), false);
      }

      const forged = await callTool("update_supplier-item", { documentId: item.documentId, data: { name: "Forged", dealerEvidence: { stormSku: "FORGED" } } }, token);
      assert.ok(forged.isError || forged.code, JSON.stringify(forged));
      const created = await callTool("create_supplier-item", {
        data: { supplier: supplier.documentId, externalId: "evidence-2", dealerEvidence: { stormSku: "FORGED" } },
      }, token);
      assert.ok(created.isError || created.code, JSON.stringify(created));
      assert.deepEqual(await stored(), evidence);
      assert.equal(await strapi.db.query(SUPPLIER_ITEM_UID).count({ where: { externalId: "evidence-2" } }), 0);

      const renamed = await callTool("update_supplier-item", { documentId: item.documentId, data: { name: `Renamed ${readsCost}` } }, token);
      assert.equal(renamed.isError, undefined, JSON.stringify(renamed));
      assert.equal(renamed.structuredContent.data.name, `Renamed ${readsCost}`);
      assert.equal(leaks(renamed), false);
      assert.deepEqual(await stored(), evidence, "an ordinary write keeps the stored evidence");
    }
  });

  test("the full-run ID of a supplier stays internal through the generic supplier tools", async () => {
    const fullRunId = randomUUID();
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp full run", dealerFullRunId: "sent-at-creation" } });
    const stored = async () => (await strapi.db.query(SUPPLIER_UID).findOne({ where: { id: supplier.id } })).dealerFullRunId;
    assert.equal(await stored(), null, "a supplier is created without the ID, whatever was sent");
    await strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { dealerFullRunId: fullRunId } });
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { priority: 7, dealerFullRunId: "sent-in-an-update" } });
    assert.equal(await stored(), fullRunId, "an update through the documents keeps the ID the watch stored");
    const leaks = (result) => new RegExp(`dealer_?full_?run_?id|${fullRunId}`, "i").test(JSON.stringify(result));

    for (const token of [fullToken, supplierOnlyToken]) {
      const read = await callTool("get_supplier", { documentId: supplier.documentId }, token);
      assert.equal(read.isError, undefined, JSON.stringify(read));
      assert.deepEqual([read.structuredContent.data.documentId, read.structuredContent.data.priority], [supplier.documentId, 7]);
      assert.equal(leaks(read), false);
      assert.equal(read.content[0].text, JSON.stringify(read.structuredContent));

      const listed = await callTool("list_supplier", { filters: { name: "Mcp full run" } }, token);
      assert.equal(listed.isError, undefined, JSON.stringify(listed));
      assert.deepEqual(listed.structuredContent.results.map(({ documentId }) => documentId), [supplier.documentId]);
      assert.equal(leaks(listed), false);

      for (const query of [
        { filters: { dealerFullRunId: fullRunId } },
        { filters: { dealerFullRunId: { $notNull: true } } },
        { filters: { $or: [{ name: "Mcp full run" }, { $not: { dealerFullRunId: { $null: true } } }] } },
        { sort: "dealerFullRunId:desc" },
        { sort: "name:asc,dealerFullRunId:desc" },
        { sort: { dealerFullRunId: "asc" } },
      ]) {
        const refused = await callTool("list_supplier", query, token);
        assert.ok(refused.isError || refused.code, JSON.stringify(query));
        assert.equal(JSON.stringify(refused).includes(fullRunId), false);
      }

      const forged = await callTool("update_supplier", { documentId: supplier.documentId, data: { name: "Forged", dealerFullRunId: randomUUID() } }, token);
      assert.ok(forged.isError || forged.code, JSON.stringify(forged));
      const created = await callTool("create_supplier", { data: { name: "Mcp forged full run", dealerFullRunId: randomUUID() } }, token);
      assert.ok(created.isError || created.code, JSON.stringify(created));
      assert.equal(await stored(), fullRunId);
      assert.equal(await strapi.db.query(SUPPLIER_UID).count({ where: { name: "Mcp forged full run" } }), 0);

      const changed = await callTool("update_supplier", { documentId: supplier.documentId, data: { priority: 8 } }, token);
      assert.equal(changed.isError, undefined, JSON.stringify(changed));
      assert.equal(changed.structuredContent.data.priority, 8);
      assert.equal(leaks(changed), false);
      assert.equal(await stored(), fullRunId, "an ordinary write keeps the stored ID");
      await strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { priority: 7 } });
    }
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

  test("links to items of several suppliers live side by side, without touching or publishing the product", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp link" } });
    const other = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp link 2" } });
    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "10277", name: "Hornet Wing" } });
    const otherItem = await strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: other.documentId, externalId: "s-1", name: "Wing at Storm" } });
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
    assert.equal(linked.structuredContent.created, true);
    assert.deepEqual(linked.structuredContent.supplierItem, { documentId: item.documentId, name: "Hornet Wing", state: "linked", supplier: supplier.documentId });
    assert.equal(linked.structuredContent.supplierOption, "Червоний");
    assert.deepEqual(await linkedItems(product), [[item.documentId, "Червоний"]]);
    assert.equal((await strapi.documents(SUPPLIER_ITEM_UID).findOne({ documentId: item.documentId })).state, "linked");

    const second = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: otherItem.documentId, supplierOption: "Red" });
    assert.equal(second.isError, undefined, JSON.stringify(second));
    assert.deepEqual(
      second.structuredContent.links.map((link) => [link.supplierItem, link.supplier.name, link.supplierOption]),
      [
        [item.documentId, "Mcp link", "Червоний"],
        [otherItem.documentId, "Mcp link 2", "Red"],
      ]
    );
    assert.match(second.content[0].text, /Its links now: Mcp link .*; Mcp link 2 .*\(Red\)/);

    const recoloured = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: item.documentId, supplierOption: "Синій" });
    assert.equal(recoloured.structuredContent.created, false);
    assert.equal(recoloured.structuredContent.previousOption, "Червоний");
    assert.deepEqual(await linkedItems(product), [
      [item.documentId, "Синій"],
      [otherItem.documentId, "Red"],
    ]);

    const after = await rows(product);
    assert.deepEqual(after.map((row) => row.supplier_option), ["Синій", "Синій", "Синій", "Синій"], "the legacy field mirrors the best-ranked link");
    assert.deepEqual(
      after.map((row) => [row.id, row.locale, Boolean(row.published_at), row.name, new Date(row.updated_at).getTime()]),
      before.map((row) => [row.id, row.locale, Boolean(row.published_at), row.name, new Date(row.updated_at).getTime()]),
      "no product row is renamed, published, unpublished or marked modified"
    );

    const unlinked = await callTool("supplier_watch_unlink", { product: product.documentId, supplierItem: item.documentId });
    assert.equal(unlinked.isError, undefined, JSON.stringify(unlinked));
    assert.equal(unlinked.structuredContent.removed, true);
    assert.deepEqual(unlinked.structuredContent.links.map((link) => link.supplierItem), [otherItem.documentId]);
    assert.deepEqual(await linkedItems(product), [[otherItem.documentId, "Red"]]);
    const again = await callTool("supplier_watch_unlink", { product: product.documentId, supplierItem: item.documentId });
    assert.equal(again.structuredContent.removed, false);
    assert.match(again.content[0].text, /was not linked to supplier item/);

    const noNull = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: null });
    assert.ok(noNull.isError || noNull.code, JSON.stringify(noNull));
    assert.deepEqual(await linkedItems(product), [[otherItem.documentId, "Red"]]);
    const missing = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: "nope" });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /Supplier item nope not found/);
    const noProduct = await callTool("supplier_watch_link", { product: "nope", supplierItem: item.documentId });
    assert.equal(noProduct.isError, true);
    assert.match(noProduct.content[0].text, /Product nope not found/);

    await assert.rejects(strapi.documents(SUPPLIER_ITEM_UID).delete({ documentId: otherItem.documentId }), /linked to 1 products/);
    await assert.rejects(
      strapi.documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId, supplierItem: otherItem.documentId } }),
      /already linked to this supplier item/
    );
    for (const locale of ["uk", "ru"]) await strapi.documents(PRODUCT_UID).delete({ documentId: product.documentId, locale });
    assert.deepEqual(await linkedItems(product), [], "the links of a deleted product go with it");
  });

  test("a drafted or ignored item keeps its state when linked", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp drafted" } });
    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "5", state: "drafted" } });
    const product = await fixtures.createProduct({ name: "Drafted link", publish: false });
    const linked = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: item.documentId });
    assert.equal(linked.structuredContent.supplierItem.state, "drafted");
    assert.equal(linked.structuredContent.supplierOption, null);
    assert.deepEqual(await linkedItems(product), [[item.documentId, null]]);
  });

  test("linking needs the update permission on the product in every locale it has", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp locale gate" } });
    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "77" } });
    const both = await fixtures.createProduct({ name: "Both locales", ruName: "Обе локали" });
    const ukOnly = await fixtures.createProduct({ name: "Uk locale only" });

    const refused = await callTool("supplier_watch_link", { product: both.documentId, supplierItem: item.documentId }, ukOnlyToken);
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /cannot update product .* in every locale/);
    assert.deepEqual(await linkedItems(both), []);
    const refusedUnlink = await callTool("supplier_watch_unlink", { product: both.documentId, supplierItem: item.documentId }, ukOnlyToken);
    assert.match(refusedUnlink.content[0].text, /Nothing was unlinked: this token cannot update product/);

    const allowed = await callTool("supplier_watch_link", { product: ukOnly.documentId, supplierItem: item.documentId }, ukOnlyToken);
    assert.equal(allowed.isError, undefined, JSON.stringify(allowed));
    assert.deepEqual(await linkedItems(ukOnly), [[item.documentId, null]]);
  });

  test("a colour the supplier item does not list is linked with a warning", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp colours" } });
    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({
      data: { supplier: supplier.documentId, externalId: "88", options: [{ name: "Червоний", id: "1" }, { name: "Синій", id: "2" }] },
    });
    const product = await fixtures.createProduct({ name: "Colour check" });

    const known = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: item.documentId, supplierOption: " червоний  " });
    assert.equal(known.structuredContent.warning, null, "case and spaces do not matter");

    const unknown = await callTool("supplier_watch_link", { product: product.documentId, supplierItem: item.documentId, supplierOption: "Зелений" });
    assert.equal(unknown.isError, undefined, JSON.stringify(unknown));
    assert.equal(unknown.structuredContent.supplierOption, "Зелений");
    assert.equal(unknown.structuredContent.warning.code, "option-not-listed");
    assert.deepEqual(unknown.structuredContent.warning.knownOptions, ["Червоний", "Синій"]);
    assert.match(unknown.content[0].text, /Warning: .*known colours: Червоний, Синій/);
    assert.deepEqual(await linkedItems(product), [[item.documentId, "Зелений"]]);
  });

  test("only a token that can update products may put a supplier in apply mode or edit one", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp mode gate", mode: "report" } });
    const mode = async () => (await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } })).mode;

    const raised = await callTool("update_supplier", { documentId: supplier.documentId, data: { mode: "apply" } }, supplierOnlyToken);
    assert.equal(raised.isError, true, JSON.stringify(raised));
    assert.match(JSON.stringify(raised), /needs the update permission on products/);
    assert.equal(await mode(), "report");
    const created = await callTool("create_supplier", { data: { name: "Mcp apply create", mode: "apply" } }, supplierOnlyToken);
    assert.equal(created.isError, true, JSON.stringify(created));
    assert.match(JSON.stringify(created), /needs the update permission on products/);

    const renamed = await callTool("update_supplier", { documentId: supplier.documentId, data: { name: "Mcp mode gate 2" } }, supplierOnlyToken);
    assert.equal(renamed.isError, undefined, JSON.stringify(renamed));

    const byOwner = await callTool("update_supplier", { documentId: supplier.documentId, data: { mode: "apply" } });
    assert.equal(byOwner.isError, undefined, JSON.stringify(byOwner));
    assert.equal(await mode(), "apply");

    const enabled = await callTool("update_supplier", { documentId: supplier.documentId, data: { enabled: true } }, supplierOnlyToken);
    assert.equal(enabled.isError, true, "a supplier already in apply mode cannot be switched on without the product right");
    assert.match(JSON.stringify(enabled), /needs the update permission on products/);
    assert.equal((await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } })).enabled, false);
  });

  test("creating or editing a supplier link directly needs the update permission on its product in every locale", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Mcp generic link" } });
    const item = await strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, externalId: "g1" } });
    const product = await fixtures.createProduct({ name: "Generic link", ruName: "Прямая связь" });

    for (const token of [linkOnlyToken, ukOnlyToken]) {
      const refused = await callTool("create_supplier-link", { data: { product: product.documentId, supplierItem: item.documentId } }, token);
      assert.equal(refused.isError, true, JSON.stringify(refused));
      assert.match(JSON.stringify(refused), /needs the update permission on that product in every locale/);
    }
    assert.deepEqual(await linkedItems(product), []);

    const created = await callTool("create_supplier-link", { data: { product: product.documentId, supplierItem: item.documentId } });
    assert.equal(created.isError, undefined, JSON.stringify(created));
    assert.deepEqual(await linkedItems(product), [[item.documentId, null]]);

    const [link] = await strapi.db.query(SUPPLIER_LINK_UID).findMany({ where: { product: product.documentId } });
    const edited = await callTool("update_supplier-link", { documentId: link.documentId, data: { supplierOption: "Red" } }, linkOnlyToken);
    assert.equal(edited.isError, true, JSON.stringify(edited));
    assert.deepEqual(await linkedItems(product), [[item.documentId, null]]);
  });

  const isOwnStock = async (product) => (await strapi.db.query(SUPPLIER_OWN_STOCK_UID).count({ where: { product: product.documentId } })) > 0;

  test("marking a product as own stock needs the update permission on supplier items and on the product in every locale", async () => {
    const both = await fixtures.createProduct({ name: "Own stock both", ruName: "Свой склад" });
    const ukOnly = await fixtures.createProduct({ name: "Own stock uk" });

    const withoutItemRight = await callTool("supplier_watch_own_stock", { product: both.documentId, ownStock: true }, productOnlyToken);
    assert.equal(withoutItemRight.isError, true);
    assert.match(withoutItemRight.content[0].text, /Nothing was changed: this needs the update permission on supplier items/);
    const withoutProductRight = await callTool("supplier_watch_own_stock", { product: both.documentId, ownStock: true }, ownStockOnlyToken);
    assert.ok(withoutProductRight.isError === true || /disabled/.test(withoutProductRight.message ?? ""), JSON.stringify(withoutProductRight));
    const oneLocale = await callTool("supplier_watch_own_stock", { product: both.documentId, ownStock: true }, ukOnlyToken);
    assert.equal(oneLocale.isError, true);
    assert.match(oneLocale.content[0].text, /cannot update product .* in every locale/);
    assert.equal(await isOwnStock(both), false);

    const marked = await callTool("supplier_watch_own_stock", { product: both.documentId, ownStock: true, note: "Наш склад" });
    assert.equal(marked.isError, undefined, JSON.stringify(marked));
    assert.deepEqual(
      [marked.structuredContent.ownStock, marked.structuredContent.changed, marked.structuredContent.note, marked.structuredContent.productName],
      [true, true, "Наш склад", "Own stock both"]
    );
    assert.match(marked.content[0].text, /is now marked as our own stock: the supplier watch no longer changes its price or stock/);
    assert.equal(await isOwnStock(both), true);
    const repeated = await callTool("supplier_watch_own_stock", { product: both.documentId, ownStock: true });
    assert.equal(repeated.structuredContent.changed, false);
    assert.equal(repeated.structuredContent.note, "Наш склад", "leaving the note out keeps it");

    const refusedUnmark = await callTool("supplier_watch_own_stock", { product: both.documentId, ownStock: false }, ukOnlyToken);
    assert.equal(refusedUnmark.isError, true);
    assert.equal(await isOwnStock(both), true);
    const unmarked = await callTool("supplier_watch_own_stock", { product: both.documentId, ownStock: false });
    assert.deepEqual([unmarked.structuredContent.ownStock, unmarked.structuredContent.changed], [false, true]);
    assert.match(unmarked.content[0].text, /is back under supplier control from the next run/);
    assert.equal(await isOwnStock(both), false);

    const allowed = await callTool("supplier_watch_own_stock", { product: ukOnly.documentId, ownStock: true }, ukOnlyToken);
    assert.equal(allowed.isError, undefined, JSON.stringify(allowed));
    assert.equal(await isOwnStock(ukOnly), true);

    const missing = await callTool("supplier_watch_own_stock", { product: "missing", ownStock: true });
    assert.equal(missing.isError, true);
  });

  test("an own stock mark written directly needs the update permission on its product in every locale", async () => {
    const product = await fixtures.createProduct({ name: "Own stock generic", ruName: "Прямая отметка" });

    for (const token of [ownStockOnlyToken, ukOnlyToken]) {
      const refused = await callTool("create_supplier-own-stock", { data: { product: product.documentId } }, token);
      assert.equal(refused.isError, true, JSON.stringify(refused));
      assert.match(JSON.stringify(refused), /needs the update permission on that product in every locale/);
    }
    assert.equal(await isOwnStock(product), false);

    const created = await callTool("create_supplier-own-stock", { data: { product: product.documentId } });
    assert.equal(created.isError, undefined, JSON.stringify(created));
    assert.equal(created.structuredContent.data.productName, "Own stock generic");
    const listed = await callTool("list_supplier-own-stock", {});
    assert.ok(listed.structuredContent.results.some((row) => row.product === product.documentId));

    const removed = await callTool("delete_supplier-own-stock", { documentId: created.structuredContent.data.documentId }, ownStockOnlyToken);
    assert.ok(removed.isError === true || /disabled/.test(removed.message ?? ""), JSON.stringify(removed));
    assert.equal(await isOwnStock(product), true);
  });

  test("the product edit screen reads and sets the mark for admins with the rights", async () => {
    const product = await fixtures.createProduct({ name: "Own stock panel", ruName: "Панель" });
    const owner = await adminClient(strapi, app.url);

    const read = await owner("GET", `/supplier-watch/own-stock/${product.documentId}`);
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual(read.body.data, { ownStock: false, note: null, canChange: true }, "the panel gets no product or link details");
    const marked = await owner("PUT", `/supplier-watch/own-stock/${product.documentId}`, { ownStock: true, note: "Склад" });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    assert.deepEqual(marked.body.data, { ownStock: true, note: "Склад", changed: true, canChange: true });
    assert.equal(await isOwnStock(product), true);
    const invalid = await owner("PUT", `/supplier-watch/own-stock/${product.documentId}`, { ownStock: "yes" });
    assert.deepEqual([invalid.status, invalid.body.error.code], [400, "INVALID"]);
    const missing = await owner("GET", "/supplier-watch/own-stock/missing");
    assert.deepEqual([missing.status, missing.body.error.code], [404, "NOT_FOUND"]);

    const role = await strapi.service("admin::role").create({ name: `Products only ${randomUUID()}`, description: "" });
    await strapi.service("admin::role").assignPermissions(
      role.id,
      ["read", "update"].map((action) => ({ action: `plugin::content-manager.explorer.${action}`, subject: PRODUCT_UID, properties: { locales: ["uk", "ru"] }, conditions: [] }))
    );
    const editor = await adminClient(strapi, app.url, { role: role.id });
    const seen = await editor("GET", `/supplier-watch/own-stock/${product.documentId}`);
    assert.equal(seen.status, 200, JSON.stringify(seen.body));
    assert.deepEqual(seen.body.data, { ownStock: true, note: "Склад", canChange: false });
    const refused = await editor("PUT", `/supplier-watch/own-stock/${product.documentId}`, { ownStock: false });
    assert.deepEqual([refused.status, refused.body.error.code], [403, "FORBIDDEN"]);
    assert.equal(await isOwnStock(product), true);
  });

  const ruleOf = (target, documentId) => strapi.db.query(SUPPLIER_PRICE_RULE_UID).findOne({ where: { target, targetDocumentId: documentId } });

  test("setting a price rule needs the rights of the own stock mark, a brand rule the update permission on products", async () => {
    const both = await fixtures.createProduct({ name: "Rule both", ruName: "Правило" });
    const brand = await strapi.documents(BRAND_UID).create({ data: { name: `Mcp rule brand ${randomUUID().slice(0, 6)}`, slug: `mcp-rule-${randomUUID().slice(0, 8)}` } });
    const rule = { kind: "markup", markupPercent: 10, rounding: "up5" };

    const withoutItemRight = await callTool("supplier_watch_price_rule", { documentId: both.documentId, rule }, productOnlyToken);
    assert.equal(withoutItemRight.isError, true);
    assert.match(withoutItemRight.content[0].text, /Nothing was changed: this needs the update permission on supplier items/);
    const oneLocale = await callTool("supplier_watch_price_rule", { documentId: both.documentId, rule }, ukOnlyToken);
    assert.equal(oneLocale.isError, true);
    assert.match(oneLocale.content[0].text, /cannot update product .* in every locale/);
    const withoutProducts = await callTool("supplier_watch_price_rule", { documentId: both.documentId, rule }, priceRuleOnlyToken);
    assert.ok(withoutProducts.isError === true || /disabled/.test(withoutProducts.message ?? ""), JSON.stringify(withoutProducts));
    assert.equal(await ruleOf("product", both.documentId), null);

    const set = await callTool("supplier_watch_price_rule", { documentId: both.documentId, rule, note: "Наша ціна" });
    assert.equal(set.isError, undefined, JSON.stringify(set));
    assert.deepEqual(
      [set.structuredContent.changed, set.structuredContent.targetName, set.structuredContent.rule.markupPercent, set.structuredContent.rule.rounding, set.structuredContent.note],
      [true, "Rule both", 10, "up5", "Наша ціна"]
    );
    assert.match(set.content[0].text, /now has the price rule: supplier price \+ 10%, rounded up to 5 UAH\. Nothing is written now/);

    const brandRule = await callTool("supplier_watch_price_rule", { target: "brand", documentId: brand.documentId, rule: { kind: "fixed", fixedPrice: 450 } });
    assert.equal(brandRule.isError, undefined, JSON.stringify(brandRule));
    const direct = await callTool("create_supplier-price-rule", { data: { target: "type", targetDocumentId: "missing", kind: "fixed", fixedPrice: 1 } }, priceRuleOnlyToken);
    assert.equal(direct.isError, true, JSON.stringify(direct));
    assert.match(JSON.stringify(direct), /needs the update permission on products/);
    const directProduct = await callTool("create_supplier-price-rule", { data: { target: "product", targetDocumentId: both.documentId, kind: "fixed", fixedPrice: 1 } }, ukOnlyToken);
    assert.equal(directProduct.isError, true, JSON.stringify(directProduct));
    assert.match(JSON.stringify(directProduct), /needs the update permission on that product in every locale/);

    const listed = await callTool("supplier_watch_price_rules", { target: "brand", product: both.documentId }, priceRuleOnlyToken);
    assert.equal(listed.isError, undefined, JSON.stringify(listed));
    assert.ok(listed.structuredContent.rules.some((entry) => entry.targetDocumentId === brand.documentId && entry.fixedPrice === 450));
    assert.ok(listed.structuredContent.rules.every((entry) => entry.target === "brand"));
    assert.equal(listed.structuredContent.product.effective.target, "product");
    assert.match(listed.content[0].text, /is priced by: product rule, supplier price \+ 10%/);
    assert.equal(listed.structuredContent.product.minMargin, undefined, "a token that cannot read purchase prices sees no floor");

    const settings = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ select: ["documentId"] });
    if (settings) await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({ documentId: settings.documentId, data: { minMarginPercent: 20 } });
    else await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { minMarginPercent: 20 } });
    const noCost = await callTool("supplier_watch_price_rules", { product: both.documentId });
    assert.match(noCost.content[0].text, /minimum margin floor \(20%\) is on, but the product has no purchase price yet/);
    await fixtures.products().where("document_id", both.documentId).update({ purchase_price: 378 });
    const floored = await callTool("supplier_watch_price_rules", { product: both.documentId });
    assert.equal(floored.isError, undefined, JSON.stringify(floored));
    assert.deepEqual(floored.structuredContent.product.minMargin, { minMarginPercent: 20, cost: 378, discount: 0, price: 100, floorPrice: 480 });
    assert.match(floored.content[0].text, /at least a 20% margin \(cost 378 UAH\)\. It raises supplier, markup and fixed prices that miss the margin to 480 UAH\. Its price now: 100 UAH\./);
    await callTool("supplier_watch_price_rule", { documentId: both.documentId, rule: { kind: "fixed", fixedPrice: 565 } });
    await fixtures.products().where("document_id", both.documentId).update({ price: 565, purchase_price: 450 });
    const aboveMargin = await callTool("supplier_watch_price_rules", { product: both.documentId });
    assert.deepEqual(aboveMargin.structuredContent.product.minMargin, { minMarginPercent: 20, cost: 450, discount: 0, price: 565, floorPrice: 570 });
    assert.match(aboveMargin.content[0].text, /at least a 20% margin \(cost 450 UAH\)\. It raises supplier, markup and fixed prices that miss the margin to 570 UAH\. Its price now: 565 UAH\./);
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({ documentId: (await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ select: ["documentId"] })).documentId, data: { minMarginPercent: null } });

    const cleared = await callTool("supplier_watch_price_rule", { documentId: both.documentId, rule: null });
    assert.deepEqual([cleared.structuredContent.changed, cleared.structuredContent.rule], [true, null]);
    assert.match(cleared.content[0].text, /no longer has price rule\. Without a rule the watch sets the supplier price/);
    const refused = await callTool("supplier_watch_price_rule", { documentId: both.documentId, rule: { kind: "fixed" } });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /fixedPrice must be a positive number/);
    assert.equal((await callTool("supplier_watch_price_rule", { documentId: "missing", rule: null })).isError, true);
  });

  test("the product edit screen reads and sets the price rule for admins with the rights", async () => {
    const product = await fixtures.createProduct({ name: "Rule panel", ruName: "Панель правила" });
    const owner = await adminClient(strapi, app.url);

    const read = await owner("GET", `/supplier-watch/price-rule/${product.documentId}`);
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual(read.body.data, { rule: null, note: null, inherited: null, canChange: true });
    const set = await owner("PUT", `/supplier-watch/price-rule/${product.documentId}`, { rule: { kind: "fixed", fixedPrice: "450" }, note: "Порошок" });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.deepEqual(set.body.data, {
      rule: { target: "product", targetDocumentId: product.documentId, targetName: "Rule panel", kind: "fixed", markupPercent: null, markupAmount: null, fixedPrice: 450, rounding: "whole" },
      note: "Порошок",
      inherited: null,
      changed: true,
      canChange: true,
    });
    const invalid = await owner("PUT", `/supplier-watch/price-rule/${product.documentId}`, { rule: { kind: "markup" } });
    assert.deepEqual([invalid.status, invalid.body.error.code], [400, "INVALID"]);
    const missing = await owner("GET", "/supplier-watch/price-rule/missing");
    assert.deepEqual([missing.status, missing.body.error.code], [404, "NOT_FOUND"]);

    const role = await strapi.service("admin::role").create({ name: `Products only rules ${randomUUID()}`, description: "" });
    await strapi.service("admin::role").assignPermissions(
      role.id,
      ["read", "update"].map((action) => ({ action: `plugin::content-manager.explorer.${action}`, subject: PRODUCT_UID, properties: { locales: ["uk", "ru"] }, conditions: [] }))
    );
    const editor = await adminClient(strapi, app.url, { role: role.id });
    const seen = await editor("GET", `/supplier-watch/price-rule/${product.documentId}`);
    assert.equal(seen.status, 200, JSON.stringify(seen.body));
    assert.deepEqual([seen.body.data.rule.fixedPrice, seen.body.data.canChange], [450, false]);
    const refused = await editor("PUT", `/supplier-watch/price-rule/${product.documentId}`, { rule: null });
    assert.deepEqual([refused.status, refused.body.error.code], [403, "FORBIDDEN"]);
    assert.notEqual(await ruleOf("product", product.documentId), null);
    const cleared = await owner("PUT", `/supplier-watch/price-rule/${product.documentId}`, { rule: null });
    assert.deepEqual([cleared.status, cleared.body.data.rule, cleared.body.data.changed], [200, null, true]);
  });
});
