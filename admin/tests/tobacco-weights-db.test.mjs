import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { backfillWeights, BusyError } = require("../scripts/backfill-tobacco-weights.js");
const { reportPairs } = require("../scripts/report-tobacco-weight-pairs.js");
const routes = require("../src/storefront/product-routes.js");

const PRODUCT = "api::product.product";
const TOBACCO = "api::tobacco.tobacco";
const WEIGHT = "api::weight.weight";
const SCHEMA = "public";

describe("tobacco weights on Strapi 5", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let admin;
  let image;
  let tobaccoCategory;
  let weights;
  let db;
  let logs;

  const log = (line) => logs.push(line);
  const products = () => strapi.documents(PRODUCT);
  const slugOf = (name) =>
    `${name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")}-${randomUUID().slice(0, 6)}`;

  const createTobacco = async (name, weightSizes = [], extra = {}) => {
    const data = { weights: weightSizes.map((size) => weights[size].documentId), ...extra };
    const created = await strapi
      .documents(TOBACCO)
      .create({ locale: "uk", data: { name, ...data }, status: "published" });
    await strapi.documents(TOBACCO).update({
      documentId: created.documentId,
      locale: "ru",
      data: { name: `${name} ru`, ...data },
      status: "published",
    });
    return created;
  };

  const tobaccoZone = (tobacco, weight, locale = "uk") => [
    {
      __component: "products.tobacco",
      ...(tobacco ? { tobacco: { documentId: tobacco.documentId, locale } } : {}),
      ...(weight ? { weight: weights[weight].documentId } : {}),
    },
  ];

  const createTobaccoProduct = async (name, tobacco, weight, { category = tobaccoCategory, brand, ruName } = {}) => {
    const created = await products().create({
      locale: "uk",
      data: {
        name,
        slug: slugOf(name),
        price: 100,
        numberOf: 4,
        previewImage: image.id,
        category: category.documentId,
        ...(brand ? { brand: brand.documentId } : {}),
        product: tobaccoZone(tobacco, weight),
      },
      status: "published",
    });
    await products().update({
      documentId: created.documentId,
      locale: "ru",
      data: { name: ruName ?? `${name} ru`, slug: slugOf(`${name} ru`), product: tobaccoZone(tobacco, weight, "ru") },
      status: "published",
    });
    return created;
  };

  const repoint = (product, tobacco, weight, locale = "uk") =>
    products().update({
      documentId: product.documentId,
      locale,
      data: { product: tobaccoZone(tobacco, weight, locale) },
      status: "published",
    });

  const rowsOf = (documentId) =>
    db("products as p")
      .leftJoin("products_cmps as z", function joinZone() {
        this.on("z.entity_id", "p.id").andOnVal("z.field", "product");
      })
      .leftJoin("components_products_tobaccos_tobacco_lnk as tl", "tl.tobacco_id", "z.cmp_id")
      .leftJoin("tobaccos as t", "t.id", "tl.inv_tobacco_id")
      .leftJoin("components_products_tobaccos_weight_lnk as wl", "wl.tobacco_id", "z.cmp_id")
      .leftJoin("weights as w", "w.id", "wl.weight_id")
      .where("p.document_id", documentId)
      .orderBy([{ column: "p.locale" }, { column: "p.id" }])
      .select({
        id: "p.id",
        locale: "p.locale",
        publishedAt: "p.published_at",
        updatedAt: "p.updated_at",
        odId: "p.od_id",
        compositeId: "p.composite_id",
        slug: "p.slug",
        numberOf: "p.number_of",
        stockBase: "p.stock_base",
        likes: "p.likes",
        productOdId: "p.product_od_id",
        tobacco: "t.document_id",
        tobaccoLocale: "t.locale",
        tobaccoPublished: "t.published_at",
        weight: "w.size",
        weightPublished: "w.published_at",
      });

  const keysOf = async (documentId, locale) => [
    ...new Set((await rowsOf(documentId)).filter((row) => row.locale === locale).map((row) => row.productOdId)),
  ];

  const targetsOf = async (documentId) => {
    const rows = await strapi.db.query(PRODUCT).findMany({
      where: { documentId },
      populate: {
        product: {
          on: {
            "products.tobacco": { populate: { tobacco: { select: ["documentId"] } } },
            "products.hookah": { populate: { hookah: { select: ["documentId"] } } },
          },
        },
      },
    });
    return Object.fromEntries(
      rows
        .map((row) => {
          const component = row.product?.[0];
          return [
            `${row.locale}/${row.publishedAt ? "published" : "draft"}`,
            { target: component?.tobacco?.documentId ?? component?.hookah?.documentId ?? null, key: row.productOdId },
          ];
        })
        .sort(([a], [b]) => a.localeCompare(b))
    );
  };

  const mcpToken = async (names) => {
    const owner = await strapi.db.query("admin::user").findOne({ where: { email: { $startsWith: "admin-" } } });
    const superAdmin = await strapi.service("admin::role").getSuperAdmin();
    const granted = await strapi.db.query("admin::permission").findMany({ where: { role: superAdmin.id, subject: PRODUCT } });
    const actions = names.map((name) => `plugin::content-manager.explorer.${name}`);
    const { accessKey } = await strapi.service("admin::api-token-admin").create(
      {
        name: `mcp ${randomUUID()}`,
        description: "",
        lifespan: null,
        adminPermissions: actions.map((action) => ({
          action,
          subject: PRODUCT,
          properties: granted.find((permission) => permission.action === action)?.properties ?? {},
          conditions: [],
        })),
      },
      owner
    );
    return accessKey;
  };

  const callTool = async (token, name, args) => {
    const response = await fetch(`${app.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const text = await response.text();
    const payload =
      text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5))
        .join("") || text;
    return JSON.parse(payload);
  };

  const lockWaiters = async (count) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const { rows } = await db.raw(
        "select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()"
      );
      if (rows[0].waiting >= count) return;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error(`fewer than ${count} statements waited for a row lock`);
  };

  const dropWeights = async (documentId) => {
    const cmpIds = await db("products as p")
      .join("products_cmps as z", "z.entity_id", "p.id")
      .where("p.document_id", documentId)
      .pluck("z.cmp_id");
    await db("components_products_tobaccos_weight_lnk").whereIn("tobacco_id", cmpIds).del();
  };

  before(async () => {
    app = await startStrapi({ name: "tobacco_weights", listen: true, env: { MCP_ENABLED: "true" } });
    strapi = app.strapi;
    db = strapi.db.connection;
    admin = await adminClient(strapi, app.url);
    image = await createTestImage(strapi);
    tobaccoCategory = await strapi
      .documents("api::category.category")
      .create({ locale: "uk", data: { name: "tobacco" }, status: "published" });
    weights = {};
    for (const size of [50, 100, 250]) {
      weights[size] = await strapi.documents(WEIGHT).create({ data: { size }, status: "published" });
    }
  });

  after(async () => {
    await app?.stop();
  });

  describe("grouping", () => {
    test("weights of one flavour share productOdId per locale and other flavours do not", async () => {
      const flavour = await createTobacco("Group flavour", [50]);
      const other = await createTobacco("Other flavour", [100]);
      const small = await createTobaccoProduct("Group 50", flavour, 50);
      const big = await createTobaccoProduct("Group 100", flavour, 100);
      const unrelated = await createTobaccoProduct("Other 100", other, 100);

      const [uk] = await keysOf(small.documentId, "uk");
      const [ru] = await keysOf(small.documentId, "ru");
      assert.ok(Number.isInteger(uk) && Number.isInteger(ru));
      assert.deepEqual(await keysOf(big.documentId, "uk"), [uk]);
      assert.deepEqual(await keysOf(big.documentId, "ru"), [ru]);
      assert.notDeepEqual(await keysOf(unrelated.documentId, "uk"), [uk]);
      assert.deepEqual([...new Set((await rowsOf(big.documentId)).map((row) => row.weight))], [100]);
    });

    test("the tobacco stays the group target when the category name matches no field", async () => {
      for (const name of ["Тютюн", "weight"]) {
        const category = await strapi
          .documents("api::category.category")
          .create({ locale: "uk", data: { name }, status: "published" });
        const flavour = await createTobacco(`Fallback ${name}`, [50]);
        const first = await createTobaccoProduct(`Fallback ${name} 50`, flavour, 50, { category });
        const second = await createTobaccoProduct(`Fallback ${name} 100`, flavour, 100, { category });
        const sameWeight = await createTobaccoProduct(`Other ${name} 50`, await createTobacco(`O ${name}`, [50]), 50, { category });
        const [key] = await keysOf(first.documentId, "uk");
        assert.ok(Number.isInteger(key), name);
        assert.deepEqual(await keysOf(second.documentId, "uk"), [key], name);
        assert.notDeepEqual(await keysOf(sameWeight.documentId, "uk"), [key], `${name}: a shared weight is no group`);
      }
    });

    test("a product with a weight but no tobacco gets no group key", async () => {
      const lone = await products().create({
        locale: "uk",
        data: {
          name: "Weight only",
          slug: slugOf("Weight only"),
          price: 1,
          numberOf: 1,
          category: tobaccoCategory.documentId,
          product: tobaccoZone(null, 50),
        },
      });
      assert.equal(lone.productOdId, null);
      assert.deepEqual(await keysOf(lone.documentId, "uk"), [null]);
    });

    test("an ordinary save keeps the key as before, also when the tobacco or the weight changes", async () => {
      const first = await createTobacco("Save first", [50]);
      const second = await createTobacco("Save second", [100]);
      const product = await createTobaccoProduct("Save product", first, 50);
      const keys = { uk: await keysOf(product.documentId, "uk"), ru: await keysOf(product.documentId, "ru") };
      await repoint(product, first, 100, "uk");
      await repoint(product, second, 100, "uk");
      await repoint(product, null, 100, "ru");
      assert.deepEqual(await keysOf(product.documentId, "uk"), keys.uk);
      assert.deepEqual(await keysOf(product.documentId, "ru"), keys.ru);
    });

    test("an admin duplicate gets the key of its tobacco", async () => {
      const flavour = await createTobacco("Duplicate flavour", [50]);
      const source = await createTobaccoProduct("Duplicate source 50", flavour, 50);
      const [sourceKey] = await keysOf(source.documentId, "uk");
      const base = `/content-manager/collection-types/${PRODUCT}`;

      const cloned = await admin("POST", `${base}/clone/${source.documentId}?locale=uk`, {
        name: "Duplicate copy 100",
        slug: slugOf("Duplicate copy"),
        productOdId: sourceKey,
      });
      assert.equal(cloned.status, 200, JSON.stringify(cloned.body));
      const copy = cloned.body.data;
      assert.deepEqual(await keysOf(copy.documentId, "uk"), [sourceKey]);
    });
  });

  describe("APIs", () => {
    test("GraphQL returns the weight of a tobacco product in the v4 shape", async () => {
      const flavour = await createTobacco("Graphql flavour", [250]);
      const created = await createTobaccoProduct("Graphql 250", flavour, 250);
      const { accessKey } = await strapi.service("admin::api-token").create({
        name: `read only ${randomUUID()}`,
        type: "read-only",
        lifespan: null,
      });
      const response = await fetch(`${app.url}/graphql`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          query: `query Product($odId: Int) {
            products: products_connection(locale: "uk", filters: { odId: { eq: $odId } }) {
              data {
                attributes {
                  product {
                    ... on ComponentProductsTobacco {
                      weight { data { attributes { size } } }
                      tobacco { data { attributes { name } } }
                    }
                  }
                }
              }
            }
          }`,
          variables: { odId: created.odId },
        }),
      });
      const body = await response.json();
      assert.equal(body.errors, undefined, JSON.stringify(body.errors));
      assert.equal(body.data?.products?.data?.length, 1, JSON.stringify(body));
      const [component] = body.data.products.data[0].attributes.product;
      assert.deepEqual(component.weight, { data: { attributes: { size: 250 } } });
      assert.equal(component.tobacco.data.attributes.name, "Graphql flavour");
    });

    test("MCP create_product and update_product take the weight and update_product never regroups", async () => {
      const token = await mcpToken(["create", "read", "update"]);
      const call = (name, args) => callTool(token, name, args);

      const flavour = await createTobacco("Mcp flavour", [50]);
      const other = await createTobacco("Mcp other", [100]);
      const otherProduct = await createTobaccoProduct("Mcp other 100", other, 100);
      const component = (tobacco, weight) => [
        { __component: "products.tobacco", tobacco: tobacco.documentId, weight: weights[weight].documentId },
      ];
      const fields = (name) => ({ name, slug: slugOf(name), likes: 0, price: 10, numberOf: 2 });
      const created = await call("create_product", {
        locale: "uk",
        data: { ...fields("Mcp 50"), category: tobaccoCategory.documentId, product: component(flavour, 50) },
      });
      assert.notEqual(created.result?.isError, true, JSON.stringify(created));
      const documentId = created.result.structuredContent?.data?.documentId ?? created.result.structuredContent?.documentId;
      assert.ok(documentId, JSON.stringify(created.result.structuredContent));
      assert.deepEqual(
        (await rowsOf(documentId)).map(({ tobacco, weight }) => ({ tobacco, weight })),
        [{ tobacco: flavour.documentId, weight: 50 }]
      );
      const [ownKey] = await keysOf(documentId, "uk");

      const reweighed = await call("update_product", {
        documentId,
        locale: "uk",
        data: { ...fields("Mcp 100"), product: component(flavour, 100) },
      });
      assert.notEqual(reweighed.result?.isError, true, JSON.stringify(reweighed));
      assert.deepEqual((await rowsOf(documentId)).map(({ weight }) => weight), [100]);
      assert.deepEqual(await keysOf(documentId, "uk"), [ownKey]);

      const moved = await call("update_product", {
        documentId,
        locale: "uk",
        data: { ...fields("Mcp moved"), product: component(other, 100) },
      });
      assert.notEqual(moved.result?.isError, true, JSON.stringify(moved));
      assert.deepEqual(await keysOf(documentId, "uk"), [ownKey], "update_product does not regroup");
      assert.notDeepEqual(await keysOf(otherProduct.documentId, "uk"), [ownKey]);
    });
  });

  describe("set_product_tobacco", () => {
    let token;
    const call = (args, as = token) => callTool(as, "set_product_tobacco", args);
    const kept = (rows) =>
      rows.map(({ locale, odId, compositeId, slug, numberOf, stockBase, likes, publishedAt, weight }) => ({
        locale, published: Boolean(publishedAt), odId, compositeId, slug, numberOf, stockBase, likes, weight,
      }));

    before(async () => {
      token = await mcpToken(["read", "update", "publish"]);
    });

    const keyPair = async (documentId) => ({
      uk: (await keysOf(documentId, "uk"))[0],
      ru: (await keysOf(documentId, "ru"))[0],
    });

    test("moves every locale onto the tobacco, gives the group one key and keeps the protected fields", async () => {
      const t50 = await createTobacco("Tool Plum 50", [50]);
      const t100 = await createTobacco("Tool Plum 100", [100]);
      const small = await createTobaccoProduct("Tool Plum 50 гр.", t50, 50);
      const big = await createTobaccoProduct("Tool Plum 100 гр.", t100, 100);
      await db("products").where("document_id", small.documentId).update({ likes: 7 });
      const before = await rowsOf(small.documentId);
      const smallKeys = await keyPair(small.documentId);
      const bigKeys = await keyPair(big.documentId);
      const chosen = { uk: Math.min(smallKeys.uk, bigKeys.uk), ru: Math.min(smallKeys.ru, bigKeys.ru) };

      const reply = await call({ productDocumentId: small.documentId, tobaccoDocumentId: t100.documentId });
      assert.notEqual(reply.result?.isError, true, JSON.stringify(reply));
      const result = reply.result.structuredContent;
      assert.equal(result.ok, true);
      assert.equal(result.changed, true);
      assert.deepEqual(
        result.locales.map(({ locale, published, before: b, after, otherProductsRekeyed }) => [
          locale, published, b.tobacco, b.weight, b.productOdId, after.tobacco, after.weight, after.productOdId, otherProductsRekeyed,
        ]),
        ["ru", "uk"].map((locale) => [
          locale, true, t50.documentId, 50, smallKeys[locale], t100.documentId, 50, chosen[locale],
          bigKeys[locale] === chosen[locale] ? [] : [big.documentId],
        ])
      );

      const afterRows = await rowsOf(small.documentId);
      assert.deepEqual(kept(afterRows), kept(before));
      for (const row of afterRows) {
        assert.equal(row.tobacco, t100.documentId);
        assert.equal(row.productOdId, chosen[row.locale]);
        assert.equal(Boolean(row.tobaccoPublished), Boolean(row.publishedAt));
      }
      for (const row of await rowsOf(big.documentId)) {
        assert.equal(row.productOdId, chosen[row.locale]);
      }

      const { accessKey } = await strapi.service("admin::api-token").create({ name: `read ${randomUUID()}`, type: "read-only", lifespan: null });
      const response = await fetch(`${app.url}/graphql`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          query: `query Group($key: Int) {
            products: products_connection(locale: "uk", filters: { productOdId: { eq: $key } }, sort: "odId:asc") {
              data { attributes { odId product { ... on ComponentProductsTobacco { weight { data { attributes { size } } } tobacco { data { attributes { name } } } } } } }
            }
          }`,
          variables: { key: chosen.uk },
        }),
      });
      const body = await response.json();
      assert.equal(body.errors, undefined, JSON.stringify(body.errors));
      assert.deepEqual(
        body.data.products.data.map(({ attributes }) => [
          attributes.odId,
          attributes.product[0].weight.data.attributes.size,
          attributes.product[0].tobacco.data.attributes.name,
        ]),
        [
          [small.odId, 50, "Tool Plum 100"],
          [big.odId, 100, "Tool Plum 100"],
        ].sort((x, y) => x[0] - y[0])
      );

      const again = await call({ productDocumentId: small.documentId, tobaccoDocumentId: t100.documentId, weightDocumentId: weights[50].documentId });
      assert.equal(again.result.structuredContent.changed, false);
      assert.match(again.result.structuredContent.message, /nothing changed/);
    });

    test("a call on a product that is already linked repairs a stale group key", async () => {
      const tobacco = await createTobacco("Tool Stale", [50]);
      const first = await createTobaccoProduct("Tool Stale 50 гр.", tobacco, 50);
      const second = await createTobaccoProduct("Tool Stale 100 гр.", tobacco, 100);
      const keys = await keyPair(first.documentId);
      await db("products").where({ document_id: second.documentId, locale: "uk" }).update({ product_od_id: 990001 });
      const reply = await call({ productDocumentId: second.documentId, tobaccoDocumentId: tobacco.documentId });
      const result = reply.result.structuredContent;
      assert.equal(result.changed, true, "a key repair is a change");
      assert.match(result.message, /group keys were repaired/);
      const uk = result.locales.find((entry) => entry.locale === "uk");
      assert.deepEqual([uk.before.productOdId, uk.after.productOdId], [990001, keys.uk]);
      assert.deepEqual(await keyPair(second.documentId), keys);
      assert.deepEqual(await keyPair(first.documentId), keys);
    });

    test("a key held by a product on anything else is never taken, and a fresh one comes from the counter", async () => {
      const from = await createTobacco("Tool Kiwi from", [50]);
      const to = await createTobacco("Tool Kiwi to", [100]);
      const moving = await createTobaccoProduct("Tool Kiwi 50 гр.", from, 50);
      const staying = await createTobaccoProduct("Tool Kiwi 100 гр.", to, 100);
      const movingKeys = await keyPair(moving.documentId);
      const stayingKeys = await keyPair(staying.documentId);
      const hookah = await strapi.documents("api::hookah.hookah").create({ locale: "uk", data: { name: "Tool Kiwi hookah" }, status: "published" });
      const outsider = await products().create({
        locale: "uk",
        data: { name: "Tool Kiwi outsider", slug: slugOf("Tool Kiwi outsider"), price: 1, numberOf: 1, product: [{ __component: "products.hookah", hookah: hookah.documentId }] },
      });
      const outsiderKeys = await keysOf(outsider.documentId, "uk");
      await db("products").where({ document_id: outsider.documentId }).update({ product_od_id: movingKeys.uk });
      const other = await createTobaccoProduct("Tool Kiwi other", await createTobacco("Tool Kiwi other", [50]), 50);
      await db("products").where({ document_id: other.documentId, locale: "uk" }).update({ product_od_id: stayingKeys.uk });
      const issued = Number(await strapi.store.get({ type: "api", name: "product", key: "last-productOdId" }));

      const reply = await call({ productDocumentId: moving.documentId, tobaccoDocumentId: to.documentId });
      assert.notEqual(reply.result?.isError, true, JSON.stringify(reply));
      const fresh = (await keysOf(moving.documentId, "uk"))[0];
      assert.ok(fresh > issued, `${fresh} is a new key after ${issued}`);
      assert.equal(Number(await strapi.store.get({ type: "api", name: "product", key: "last-productOdId" })), fresh);
      assert.deepEqual(await keysOf(staying.documentId, "uk"), [fresh]);
      assert.deepEqual(await keysOf(outsider.documentId, "uk"), [movingKeys.uk]);
      assert.deepEqual(await keysOf(other.documentId, "uk"), [stayingKeys.uk]);
      assert.notDeepEqual(outsiderKeys, [fresh]);
      const ru = Math.min(movingKeys.ru, stayingKeys.ru);
      assert.deepEqual([await keysOf(moving.documentId, "ru"), await keysOf(staying.documentId, "ru")], [[ru], [ru]]);
    });

    test("refuses a draft whose content differs from the published version even with equal timestamps", async () => {
      const t1 = await createTobacco("Tool Price 1", [50]);
      const t2 = await createTobacco("Tool Price 2", [50]);
      const product = await createTobaccoProduct("Tool Price 50 гр.", t1, 50);
      await db("products").where({ document_id: product.documentId, locale: "uk" }).whereNull("published_at").update({ price: 555 });
      const before = await rowsOf(product.documentId);
      const reply = await call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId });
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.structuredContent.message, /\(uk\) has unpublished changes \(price\)/);
      assert.deepEqual(await rowsOf(product.documentId), before);
    });

    const withTrigger = async (name, body, action) => {
      await db.raw(`create or replace function ${name}() returns trigger language plpgsql as $$ begin ${body} return new; end $$`);
      await db.raw(`create trigger ${name} before insert or update on products for each row execute function ${name}()`);
      try {
        return await action();
      } finally {
        await db.raw(`drop trigger if exists ${name} on products`);
        await db.raw(`drop function if exists ${name}()`);
      }
    };

    test("a failed publish of the second locale leaves both locales untouched", async () => {
      const t1 = await createTobacco("Tool Fail 1", [50]);
      const t2 = await createTobacco("Tool Fail 2", [50]);
      const product = await createTobaccoProduct("Tool Fail 50 гр.", t1, 50);
      const before = await rowsOf(product.documentId);
      const reply = await withTrigger(
        "fail_uk_publish",
        `if new.document_id = '${product.documentId}' and new.locale = 'uk' and new.published_at is not null and tg_op = 'INSERT' then raise exception 'forced publish failure'; end if;`,
        () => call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId })
      );
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.structuredContent.message, /Nothing was changed: the update failed \(.*forced publish failure/);
      assert.deepEqual(await rowsOf(product.documentId), before);
    });

    test("a result that does not check out is rolled back", async () => {
      const t1 = await createTobacco("Tool Verify 1", [50]);
      const t2 = await createTobacco("Tool Verify 2", [50]);
      const product = await createTobaccoProduct("Tool Verify 50 гр.", t1, 50);
      const before = await rowsOf(product.documentId);
      const reply = await withTrigger(
        "bump_price",
        `if new.document_id = '${product.documentId}' and tg_op = 'UPDATE' and new.locale = 'ru' then new.price := new.price + 1; end if;`,
        () => call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId })
      );
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.structuredContent.message, /did not check out .*ru\/draft: price changed/);
      assert.deepEqual(await rowsOf(product.documentId), before);
    });

    test("without an ability object the tool refuses to publish", async () => {
      const { z } = require("@strapi/utils");
      const { buildTool } = require("../src/api/product/mcp/set-product-tobacco.js");
      const t1 = await createTobacco("Tool Closed 1", [50]);
      const t2 = await createTobacco("Tool Closed 2", [50]);
      const product = await createTobaccoProduct("Tool Closed 50 гр.", t1, 50);
      const before = await rowsOf(product.documentId);
      const handler = buildTool(z).createHandler(strapi, {});
      const result = await handler({ args: { productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId } });
      assert.equal(result.isError, true);
      assert.match(result.structuredContent.message, /needs both the update and the publish permission/);
      assert.deepEqual(await rowsOf(product.documentId), before);
    });

    test("refuses a product with unpublished changes and writes nothing", async () => {
      const t1 = await createTobacco("Tool Fig 1", [50]);
      const t2 = await createTobacco("Tool Fig 2", [50]);
      const product = await createTobaccoProduct("Tool Fig 50 гр.", t1, 50);
      await products().update({ documentId: product.documentId, locale: "ru", data: { name: "Tool Fig ru draft edit" } });
      const before = await rowsOf(product.documentId);
      const reply = await call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId });
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.structuredContent.message, /\(ru\) has unpublished changes/);
      assert.deepEqual(await rowsOf(product.documentId), before);
    });

    test("refuses a product that is not a tobacco product, a tobacco without a published locale and a missing weight", async () => {
      const hookah = await strapi.documents("api::hookah.hookah").create({ locale: "uk", data: { name: "Tool hookah" }, status: "published" });
      const hookahProduct = await products().create({
        locale: "uk",
        data: { name: "Tool hookah product", slug: slugOf("Tool hookah product"), price: 1, numberOf: 1, previewImage: image.id, product: [{ __component: "products.hookah", hookah: hookah.documentId }] },
        status: "published",
      });
      const target = await createTobacco("Tool target", [50]);
      const refused = await call({ productDocumentId: hookahProduct.documentId, tobaccoDocumentId: target.documentId });
      assert.equal(refused.result.isError, true);
      assert.match(refused.result.structuredContent.message, /is not a tobacco product/);

      const ukOnly = await strapi.documents(TOBACCO).create({ locale: "uk", data: { name: "Tool uk only" }, status: "published" });
      const product = await createTobaccoProduct("Tool Lime 50 гр.", await createTobacco("Tool Lime", [50]), 50);
      const missing = await call({ productDocumentId: product.documentId, tobaccoDocumentId: ukOnly.documentId });
      assert.match(missing.result.structuredContent.message, /has no published ru version/);

      const noWeight = await createTobaccoProduct("Tool No weight", await createTobacco("Tool No weight", [50]), null);
      const weightless = await call({ productDocumentId: noWeight.documentId, tobaccoDocumentId: target.documentId });
      assert.match(weightless.result.structuredContent.message, /has no weight; pass weightDocumentId/);
      assert.ok((await rowsOf(noWeight.documentId)).every((row) => row.tobacco !== target.documentId));
    });

    test("an order reserving stock during the call loses no decrement", async () => {
      const orders = createOrderFixtures(strapi);
      const from = await createTobacco("Tool Race from", [50]);
      const to = await createTobacco("Tool Race to", [50]);
      const product = await createTobaccoProduct("Tool Race 50 гр.", from, 50);
      const [{ compositeId }] = await rowsOf(product.documentId);
      const holder = await db.transaction();
      await holder("products").where("document_id", product.documentId).forUpdate().select("id");
      const tool = call({ productDocumentId: product.documentId, tobaccoDocumentId: to.documentId });
      await lockWaiters(1);
      const order = orders.createOrder([{ compositeId, quantity: 1 }]);
      await lockWaiters(2);
      await holder.rollback();
      const [reply] = await Promise.all([tool, order]);
      assert.notEqual(reply.result?.isError, true, JSON.stringify(reply));
      const rows = await rowsOf(product.documentId);
      assert.deepEqual([...new Set(rows.map((row) => row.numberOf))], [3]);
      assert.deepEqual([...new Set(rows.map((row) => row.stockBase))], [3]);
      assert.deepEqual([...new Set(rows.map((row) => row.tobacco))], [to.documentId]);
    });

    test("the tool gives up with busy when another transaction holds the product, and that transaction keeps its stock change", async () => {
      const t1 = await createTobacco("Tool Busy 1", [50]);
      const t2 = await createTobacco("Tool Busy 2", [50]);
      const product = await createTobaccoProduct("Tool Busy 50 гр.", t1, 50);
      const holder = await db.transaction();
      await holder("products").where("document_id", product.documentId).update({ number_of: 3, stock_base: 3 });
      const started = Date.now();
      const reply = await call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId });
      const waited = Date.now() - started;
      await holder.commit();
      assert.equal(reply.result.isError, true, JSON.stringify(reply));
      assert.match(reply.result.structuredContent.message, /^Busy: .*Nothing was written; try again/);
      assert.ok(waited >= 2500 && waited < 9000, `${waited} ms`);
      const rows = await rowsOf(product.documentId);
      assert.deepEqual([...new Set(rows.map((row) => row.numberOf))], [3]);
      assert.deepEqual([...new Set(rows.map((row) => row.tobacco))], [t1.documentId]);
    });

    const commitWaitsForRouteLock = async () => {
      const deadline = Date.now() + 10000;
      for (;;) {
        const { rows } = await db.raw(
          "select count(*)::int as waiting from pg_stat_activity where wait_event = 'advisory' and query ilike 'commit%' and datname = current_database()"
        );
        if (rows[0].waiting > 0) return;
        assert.ok(Date.now() < deadline, "the tool's commit waits for the route lock");
        await new Promise((done) => setTimeout(done, 10));
      }
    };

    test("waits for its turn at the route lock and writes the change it reports", async () => {
      const t1 = await createTobacco("Tool Queue 1", [50]);
      const t2 = await createTobacco("Tool Queue 2", [50]);
      const product = await createTobaccoProduct("Tool Queue 50 гр.", t1, 50);
      const holder = await db.transaction();
      await holder.raw("select pg_advisory_xact_lock(?, 0)", [routes.LOCK_KEY]);
      const tool = call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId });
      await commitWaitsForRouteLock();
      await new Promise((done) => setTimeout(done, 1000));
      await holder.commit();
      const reply = await tool;
      assert.notEqual(reply.result?.isError, true, JSON.stringify(reply));
      assert.equal(reply.result.structuredContent.changed, true);
      assert.deepEqual([...new Set((await rowsOf(product.documentId)).map((row) => row.tobacco))], [t2.documentId]);
    });

    test("gives up with busy and writes nothing when the route lock is not released", async () => {
      const t1 = await createTobacco("Tool Stuck 1", [50]);
      const t2 = await createTobacco("Tool Stuck 2", [50]);
      const product = await createTobaccoProduct("Tool Stuck 50 гр.", t1, 50);
      const before = await rowsOf(product.documentId);
      const holder = await db.transaction();
      await holder.raw("select pg_advisory_xact_lock(?, 0)", [routes.LOCK_KEY]);
      const started = Date.now();
      const tool = call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId });
      let reply;
      let waited;
      try {
        reply = await Promise.race([tool, new Promise((done) => setTimeout(() => done("still waiting"), 8000))]);
        waited = Date.now() - started;
      } finally {
        await holder.commit();
        await tool;
      }
      assert.equal(reply.result?.isError, true, JSON.stringify(reply));
      assert.match(reply.result.structuredContent.message, /^Busy: .*Nothing was written; try again/);
      assert.ok(waited < 3000, `${waited} ms`);
      assert.deepEqual(await rowsOf(product.documentId), before);
    });

    test("reports a failure and writes nothing when the route update at commit fails", async () => {
      const t1 = await createTobacco("Tool Flush 1", [50]);
      const t2 = await createTobacco("Tool Flush 2", [50]);
      const product = await createTobaccoProduct("Tool Flush 50 гр.", t1, 50);
      const before = await rowsOf(product.documentId);
      await db.raw(
        `create or replace function ${routes.FLUSH}() returns trigger language plpgsql as $$ begin raise exception 'route update failed'; end $$`
      );
      let reply;
      try {
        reply = await call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId });
      } finally {
        assert.equal(await routes.installProductRoutes(strapi), true);
      }
      assert.equal(reply.result.isError, true, JSON.stringify(reply));
      assert.match(reply.result.structuredContent.message, /^Nothing was changed: the update failed \(.*route update failed/);
      assert.deepEqual(await rowsOf(product.documentId), before);
    });

    test("every locale the regroup touches is reported, also one where the product has no row", async () => {
      const target = await createTobacco("Tool Locale target", [100]);
      const sibling = await createTobaccoProduct("Tool Locale sibling 100 гр.", target, 100);
      const stale = await createTobaccoProduct("Tool Locale stale 100 гр.", target, 100);
      await db("products").where({ document_id: stale.documentId, locale: "ru" }).update({ product_od_id: 990002 });
      const ukOnly = await products().create({
        locale: "uk",
        data: {
          name: "Tool Locale uk only 50 гр.",
          slug: slugOf("Tool Locale uk only"),
          price: 1,
          numberOf: 2,
          previewImage: image.id,
          category: tobaccoCategory.documentId,
          product: tobaccoZone(await createTobacco("Tool Locale source", [50]), 50),
        },
        status: "published",
      });
      const siblingKeys = await keyPair(sibling.documentId);
      const reply = await call({ productDocumentId: ukOnly.documentId, tobaccoDocumentId: target.documentId });
      assert.notEqual(reply.result?.isError, true, JSON.stringify(reply));
      const ru = reply.result.structuredContent.locales.find((entry) => entry.locale === "ru");
      assert.deepEqual(ru, {
        locale: "ru",
        published: false,
        before: null,
        after: null,
        groupKey: siblingKeys.ru,
        otherProductsRekeyed: [stale.documentId],
      });
      assert.deepEqual(await keysOf(stale.documentId, "ru"), [siblingKeys.ru]);
      const uk = reply.result.structuredContent.locales.find((entry) => entry.locale === "uk");
      assert.equal(uk.after.tobacco, target.documentId);
      assert.equal(uk.groupKey, Math.min(siblingKeys.uk, uk.before.productOdId));
    });

    test("a token that cannot publish is refused before anything is written", async () => {
      const readOnly = await mcpToken(["read", "update"]);
      const t1 = await createTobacco("Tool Pear 1", [50]);
      const t2 = await createTobacco("Tool Pear 2", [50]);
      const product = await createTobaccoProduct("Tool Pear 50 гр.", t1, 50);
      const before = await rowsOf(product.documentId);
      const reply = await call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId }, readOnly);
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.structuredContent.message, /needs both the update and the publish permission/);
      assert.deepEqual(await rowsOf(product.documentId), before);
    });
  });

  describe("backfill", () => {
    test("sets the weight of the same status on every row, once, and reports what it cannot set", async () => {
      const flavour = await createTobacco("Backfill flavour", [50]);
      const product = await createTobaccoProduct("Backfill flavour 50 гр.", flavour, 50);
      const expected = await rowsOf(product.documentId);
      assert.equal(expected.length, 4);

      const shared = await createTobacco("Backfill shared", [100]);
      const sharedA = await createTobaccoProduct("Backfill shared A", shared, null);
      const sharedB = await createTobaccoProduct("Backfill shared B", shared, null);
      const misnamed = await createTobaccoProduct("Backfill misnamed 250 гр.", await createTobacco("Backfill misnamed", [100]), null);
      const twoWeights = await createTobaccoProduct("Backfill two", await createTobacco("Backfill two", [50, 100]), null);
      const split = await createTobacco("Backfill split", [50]);
      const splitProduct = await createTobaccoProduct("Backfill split product", split, null);
      await strapi.documents(TOBACCO).update({
        documentId: split.documentId,
        locale: "ru",
        data: { weights: [weights[100].documentId] },
        status: "published",
      });
      const doubledTobacco = await createTobacco("Backfill doubled", [50]);
      const doubled = await products().create({
        locale: "uk",
        data: {
          name: "Backfill doubled",
          slug: slugOf("Backfill doubled"),
          price: 1,
          numberOf: 1,
          category: tobaccoCategory.documentId,
          product: [...tobaccoZone(doubledTobacco, null), ...tobaccoZone(doubledTobacco, null)],
        },
      });
      await dropWeights(product.documentId);

      logs = [];
      const dry = await backfillWeights({ db, schema: SCHEMA, log });
      assert.equal(dry.written, 0);
      const output = logs.join("\n");
      const reported = (doc, reason) => assert.match(output, new RegExp(`${doc.documentId} .*${reason}`), reason);
      reported(sharedA, `tobacco ${shared.documentId} is also used by ${sharedB.documentId}`);
      reported(misnamed, "name says 250 g, tobacco says 100 g");
      reported(twoWeights, "tobacco has 2 weights \\(50, 100\\)");
      reported(splitProduct, "rows would have different weights");
      reported(doubled, "dynamic zone has 2 components");
      assert.deepEqual((await rowsOf(product.documentId)).map((row) => row.weight), [null, null, null, null], "a dry run writes nothing");

      logs = [];
      const applied = await backfillWeights({ db, schema: SCHEMA, apply: true, log });
      assert.equal(applied.written, dry.set);
      assert.ok(applied.written >= 4);
      const afterRows = await rowsOf(product.documentId);
      assert.deepEqual(
        afterRows.map(({ id, weight, publishedAt, updatedAt, weightPublished }) => ({
          id,
          weight,
          publishedAt,
          updatedAt,
          sameStatus: Boolean(weightPublished) === Boolean(publishedAt),
        })),
        expected.map(({ id, publishedAt, updatedAt }) => ({ id, weight: 50, publishedAt, updatedAt, sameStatus: true }))
      );
      assert.deepEqual(
        await db("products").where("document_id", product.documentId).pluck("pack_weight"),
        afterRows.map(() => 50)
      );
      for (const doc of [sharedA, sharedB, misnamed, twoWeights, splitProduct]) {
        assert.ok((await rowsOf(doc.documentId)).every((row) => row.weight === null), doc.documentId);
      }

      const again = await backfillWeights({ db, schema: SCHEMA, apply: true, log });
      assert.equal(again.written, 0, "a second run changes nothing");
    });

    test("reports a weight that contradicts the name and a name with two weights, and fills neither", async () => {
      const contradicted = await createTobaccoProduct("Backfill contra 100 гр.", await createTobacco("Backfill contra", [100]), null);
      const [draftUk] = (await rowsOf(contradicted.documentId)).filter((row) => row.locale === "uk" && !row.publishedAt);
      const cmp = await db("products_cmps").where({ entity_id: draftUk.id, field: "product" }).first("cmp_id");
      const draftWeight = await db("weights").where("document_id", weights[50].documentId).whereNull("published_at").first("id");
      await db("components_products_tobaccos_weight_lnk").insert({ tobacco_id: cmp.cmp_id, weight_id: draftWeight.id });
      const ambiguous = await createTobaccoProduct("Backfill twice 50 g / 100 g", await createTobacco("Backfill twice", [50]), null);

      logs = [];
      await backfillWeights({ db, schema: SCHEMA, apply: true, log });
      const output = logs.join("\n");
      assert.match(output, new RegExp(`${contradicted.documentId} .*uk/draft: name says 100 g, product has 50 g`));
      assert.match(output, new RegExp(`${ambiguous.documentId} .*name has several weights \\(50/100\\)`));
      assert.deepEqual((await rowsOf(contradicted.documentId)).map((row) => row.weight), [null, null, 50, null]);
      assert.ok((await rowsOf(ambiguous.documentId)).every((row) => row.weight === null));
    });

    test("gives up after the lock timeout without writing anything", async () => {
      const waiting = await createTobaccoProduct("Backfill waiting", await createTobacco("Backfill waiting", [50]), null);
      const holder = await db.transaction();
      try {
        await holder("products").where("document_id", waiting.documentId).forUpdate().select("id");
        const started = Date.now();
        await assert.rejects(backfillWeights({ db, schema: SCHEMA, apply: true, log: () => {} }), BusyError);
        assert.ok(Date.now() - started < 9000, `${Date.now() - started} ms`);
      } finally {
        await holder.rollback();
      }
      assert.ok((await rowsOf(waiting.documentId)).every((row) => row.weight === null));
    });
  });

  describe("report", () => {
    let brand;

    before(async () => {
      brand = await strapi.documents("api::brand.brand").create({ data: { name: "Swipe", slug: "swipe" }, status: "published" });
    });

    const pair = async (flavour, { tobacco100Extra = {}, small100 = false } = {}) => {
      const apple = await strapi.documents("api::taste.taste").create({ locale: "uk", data: { name: `${flavour} taste` }, status: "published" });
      const tobacco50 = await createTobacco(`Swipe ${flavour} 50`, [50], { strength: "light" });
      const tobacco100 = await createTobacco(`Swipe ${flavour} 100`, [100], { strength: "medium", tasteChart: { sweet: 3 }, ...tobacco100Extra });
      await strapi.documents(TOBACCO).update({
        documentId: tobacco100.documentId,
        locale: "uk",
        data: { tastes: [apple.documentId] },
        status: "published",
      });
      const small = await createTobaccoProduct(`Безтютюнова суміш SWIPE ${flavour.toUpperCase()} (Переклад) 50 гр.`, tobacco50, small100 ? 100 : 50, { brand });
      const big = await createTobaccoProduct(`Безнікотинова суміш Swipe ${flavour} (Інший переклад) 100 гр.`, tobacco100, 100, { brand });
      return { tobacco50, tobacco100, small, big };
    };

    test("the report finds the pair with the values that differ, the names and unpublished changes", async () => {
      const { tobacco50, tobacco100, small, big } = await pair("Apple Tart");
      const report = await reportPairs({ db, schema: SCHEMA });
      const group = report.groups.find((entry) => entry.brand === "Swipe" && entry.flavourKey === "apple tart");
      assert.ok(group, JSON.stringify(report.groups.map((entry) => [entry.brand, entry.flavourKey])));
      assert.deepEqual(
        group.products.map((product) => [product.documentId, product.weight, product.weightSource, product.tobaccoDocumentId]),
        [
          [small.documentId, 50, "product", tobacco50.documentId],
          [big.documentId, 100, "product", tobacco100.documentId],
        ]
      );
      assert.deepEqual(group.differences.map(({ field }) => field), ["tasteChart", "tastes", "strength"]);
      assert.deepEqual(group.differences[2].values, [
        { id: tobacco50.documentId, value: "light" },
        { id: tobacco100.documentId, value: "medium" },
      ]);
      assert.equal(group.survivor, tobacco100.documentId);
      assert.ok(group.warnings.some((warning) => warning.startsWith("names differ: ")), JSON.stringify(group.warnings));
      assert.deepEqual(group.products.map((product) => product.modified), [[], []]);

      await products().update({ documentId: big.documentId, locale: "ru", data: { name: "Swipe Apple Tart ru edited" } });
      const edited = (await reportPairs({ db, schema: SCHEMA })).groups.find((entry) => entry.flavourKey === "apple tart");
      assert.deepEqual(edited.products.map((product) => product.modified), [[], ["ru"]]);
      assert.ok(edited.warnings.includes(`${big.documentId}: unpublished changes in ru`));
    });

    test("a row without a locale and products without a brand end up in the skipped list", async () => {
      const lost = await createTobaccoProduct("Report lost 50 гр.", await createTobacco("Report lost", [50]), 50, { brand });
      const [row] = (await rowsOf(lost.documentId)).filter((entry) => entry.locale === "ru" && !entry.publishedAt);
      await db("products").where("id", row.id).update({ locale: null });
      const unbranded = await createTobaccoProduct("Unbranded Mint 50 гр.", await createTobacco("Unbranded Mint", [50]), 50);
      const { skipped } = await reportPairs({ db, schema: SCHEMA });
      const reasons = new Map(skipped.map((entry) => [entry.documentId, entry.problems.join("; ")]));
      assert.match(reasons.get(lost.documentId), /row has no locale/);
      assert.equal(reasons.get(unbranded.documentId), "no brand, not matched");
    });

    test("the report lists stale group keys", async () => {
      const { small, big } = await pair("Stale Mint");
      const [key] = await keysOf(big.documentId, "uk");
      await db("products").where({ document_id: small.documentId, locale: "uk" }).update({ product_od_id: key });
      const { stale } = await reportPairs({ db, schema: SCHEMA });
      assert.ok(
        stale.some((entry) => entry.kind === "key spans several tobaccos" && entry.locale === "uk" && Number(entry.key) === key),
        JSON.stringify(stale)
      );
    });
  });
});
