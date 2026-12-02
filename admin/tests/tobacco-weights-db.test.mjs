import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { backfillWeights, BusyError } = require("../scripts/backfill-tobacco-weights.js");
const { reportPairs } = require("../scripts/report-tobacco-weight-pairs.js");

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

    test("pointing a product at another flavour moves it to that group in that locale only", async () => {
      const first = await createTobacco("Move from", [50]);
      const second = await createTobacco("Move to", [100]);
      const stays = await createTobaccoProduct("Move stays 50", first, 50);
      const moves = await createTobaccoProduct("Move moves 100", first, 100);
      const target = await createTobaccoProduct("Move target 100", second, 100);
      const [fromUk] = await keysOf(stays.documentId, "uk");
      const [fromRu] = await keysOf(stays.documentId, "ru");
      const [toUk] = await keysOf(target.documentId, "uk");
      const [toRu] = await keysOf(target.documentId, "ru");
      assert.deepEqual(await keysOf(moves.documentId, "uk"), [fromUk]);

      await repoint(moves, second, 100, "uk");
      assert.deepEqual(await keysOf(moves.documentId, "uk"), [toUk], "draft and published uk rows join the new group");
      assert.deepEqual(await keysOf(moves.documentId, "ru"), [fromRu], "ru keeps its group until ru is changed");
      assert.deepEqual(await keysOf(stays.documentId, "uk"), [fromUk]);
      assert.equal((await rowsOf(moves.documentId)).filter((row) => row.locale === "uk").length, 2);

      await repoint(moves, second, 100, "ru");
      assert.deepEqual(await keysOf(moves.documentId, "ru"), [toRu]);
      assert.deepEqual(await keysOf(stays.documentId, "ru"), [fromRu]);
    });

    test("clearing the tobacco clears the key and an unchanged tobacco keeps it", async () => {
      const flavour = await createTobacco("Clear flavour", [50]);
      const kept = await createTobaccoProduct("Clear kept 50", flavour, 50);
      const cleared = await createTobaccoProduct("Clear cleared 100", flavour, 100);
      const [key] = await keysOf(kept.documentId, "uk");

      await products().update({ documentId: kept.documentId, locale: "uk", data: { name: "Clear kept renamed" }, status: "published" });
      await repoint(kept, flavour, 100, "uk");
      assert.deepEqual(await keysOf(kept.documentId, "uk"), [key], "a new weight is no new group");

      await db("products").where("document_id", kept.documentId).where("locale", "uk").update({ product_od_id: 919191 });
      await products().update({ documentId: kept.documentId, locale: "uk", data: { name: "Clear kept again" }, status: "published" });
      assert.deepEqual(await keysOf(kept.documentId, "uk"), [919191], "an unchanged target keeps even an odd key");

      await repoint(cleared, null, 100, "uk");
      assert.deepEqual(await keysOf(cleared.documentId, "uk"), [null]);
      assert.equal((await rowsOf(cleared.documentId)).filter((row) => row.locale === "uk").length, 2);
      assert.ok(Number.isInteger((await keysOf(cleared.documentId, "ru"))[0]));
    });

    test("an admin duplicate keeps the key of its tobacco and takes the new one when repointed", async () => {
      const flavour = await createTobacco("Duplicate flavour", [50]);
      const other = await createTobacco("Duplicate other", [100]);
      const source = await createTobaccoProduct("Duplicate source 50", flavour, 50);
      const otherProduct = await createTobaccoProduct("Duplicate other 100", other, 100);
      const [sourceKey] = await keysOf(source.documentId, "uk");
      const [otherKey] = await keysOf(otherProduct.documentId, "uk");
      const base = `/content-manager/collection-types/${PRODUCT}`;

      const cloned = await admin("POST", `${base}/clone/${source.documentId}?locale=uk`, {
        name: "Duplicate copy 100",
        slug: slugOf("Duplicate copy"),
        productOdId: sourceKey,
      });
      assert.equal(cloned.status, 200, JSON.stringify(cloned.body));
      const copy = cloned.body.data;
      assert.deepEqual(await keysOf(copy.documentId, "uk"), [sourceKey]);

      const repointed = await admin("PUT", `${base}/${copy.documentId}?locale=uk`, {
        product: [
          {
            __component: "products.tobacco",
            tobacco: { connect: [{ documentId: other.documentId, locale: "uk" }] },
            weight: { connect: [{ documentId: weights[100].documentId }] },
          },
        ],
      });
      assert.equal(repointed.status, 200, JSON.stringify(repointed.body));
      assert.deepEqual(await keysOf(copy.documentId, "uk"), [otherKey]);
      assert.deepEqual(await keysOf(source.documentId, "uk"), [sourceKey]);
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

    test("MCP create_product and update_product take the weight and regroup a repointed product", async () => {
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
      assert.deepEqual(await keysOf(documentId, "uk"), await keysOf(otherProduct.documentId, "uk"));
    });
  });

  describe("row keys", () => {
    const createProductWith = async (name, zone) => {
      const created = await products().create({
        locale: "uk",
        data: { name, slug: slugOf(name), price: 1, numberOf: 3, previewImage: image.id, product: zone("uk") },
        status: "published",
      });
      await products().update({
        documentId: created.documentId,
        locale: "ru",
        data: { name: `${name} ru`, slug: slugOf(`${name} ru`), product: zone("ru") },
        status: "published",
      });
      return created;
    };
    const createHookah = async (name) => {
      const created = await strapi.documents("api::hookah.hookah").create({ locale: "uk", data: { name }, status: "published" });
      await strapi.documents("api::hookah.hookah").update({ documentId: created.documentId, locale: "ru", data: { name: `${name} ru` }, status: "published" });
      return created;
    };
    const kinds = {
      tobacco: {
        entry: (name) => createTobacco(name, [50]),
        zone: (entry) => (locale) => tobaccoZone(entry, 50, locale),
      },
      hookah: {
        entry: createHookah,
        zone: (entry) => (locale) => [{ __component: "products.hookah", hookah: { documentId: entry.documentId, locale } }],
      },
    };

    for (const [kind, { entry, zone }] of Object.entries(kinds)) {
      for (const locale of ["uk", "ru"]) {
        test(`${kind} ${locale}: a draft on another entry, discard, publish and a new product keep every row's key on its own target`, async () => {
          const other = locale === "uk" ? "ru" : "uk";
          const a = await entry(`Row ${kind} ${locale} A`);
          const b = await entry(`Row ${kind} ${locale} B`);
          const anchor = await createProductWith(`Row ${kind} ${locale} anchor`, zone(b));
          const moving = await createProductWith(`Row ${kind} ${locale} moving`, zone(a));
          const keyA = (await targetsOf(moving.documentId))[`${locale}/published`].key;
          const keyB = (await targetsOf(anchor.documentId))[`${locale}/published`].key;
          const otherA = (await targetsOf(moving.documentId))[`${other}/published`].key;
          assert.notEqual(keyA, keyB);
          const expect = async (draft, published) =>
            assert.deepEqual(await targetsOf(moving.documentId), {
              [`${other}/draft`]: { target: a.documentId, key: otherA },
              [`${other}/published`]: { target: a.documentId, key: otherA },
              [`${locale}/draft`]: draft,
              [`${locale}/published`]: published,
            });

          await products().update({ documentId: moving.documentId, locale, data: { product: zone(b)(locale) } });
          await expect({ target: b.documentId, key: keyB }, { target: a.documentId, key: keyA });

          const fresh = await createProductWith(`Row ${kind} ${locale} fresh`, zone(a));
          const freshRows = await targetsOf(fresh.documentId);
          assert.deepEqual(freshRows[`${locale}/draft`], { target: a.documentId, key: keyA }, "a new product joins the published rows on A");
          assert.deepEqual(freshRows[`${locale}/published`], { target: a.documentId, key: keyA });

          await products().discardDraft({ documentId: moving.documentId, locale });
          await expect({ target: a.documentId, key: keyA }, { target: a.documentId, key: keyA });

          await products().update({ documentId: moving.documentId, locale, data: { product: zone(b)(locale) } });
          await products().publish({ documentId: moving.documentId, locale });
          await expect({ target: b.documentId, key: keyB }, { target: b.documentId, key: keyB });
          assert.deepEqual((await targetsOf(anchor.documentId))[`${locale}/draft`], { target: b.documentId, key: keyB });
        });
      }
    }

    test("an unchanged target keeps a hookah colour group, and unpublish leaves the draft on its own key", async () => {
      const hookah = await createHookah("Row colour hookah");
      const red = await createProductWith("Row colour red", kinds.hookah.zone(hookah));
      const blue = await createProductWith("Row colour blue", kinds.hookah.zone(hookah));
      const before = await targetsOf(blue.documentId);
      await products().update({ documentId: blue.documentId, locale: "uk", data: { name: "Row colour blue renamed" }, status: "published" });
      assert.deepEqual(await targetsOf(blue.documentId), before);
      assert.equal(before["uk/draft"].key, (await targetsOf(red.documentId))["uk/draft"].key);
      await products().unpublish({ documentId: blue.documentId, locale: "uk" });
      assert.deepEqual((await targetsOf(blue.documentId))["uk/draft"], before["uk/draft"]);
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

    test("moves every locale onto the tobacco, joins its group and keeps the protected fields", async () => {
      const t50 = await createTobacco("Tool Plum 50", [50]);
      const t100 = await createTobacco("Tool Plum 100", [100]);
      const small = await createTobaccoProduct("Tool Plum 50 гр.", t50, 50);
      const big = await createTobaccoProduct("Tool Plum 100 гр.", t100, 100);
      await db("products").where("document_id", small.documentId).update({ likes: 7 });
      const before = await rowsOf(small.documentId);
      const bigKeys = { uk: (await keysOf(big.documentId, "uk"))[0], ru: (await keysOf(big.documentId, "ru"))[0] };

      const reply = await call({ productDocumentId: small.documentId, tobaccoDocumentId: t100.documentId });
      assert.notEqual(reply.result?.isError, true, JSON.stringify(reply));
      const result = reply.result.structuredContent;
      assert.equal(result.ok, true);
      assert.equal(result.changed, true);
      assert.deepEqual(
        result.locales.map(({ locale, published, before: b, after }) => [locale, published, b.tobacco, b.weight, after.tobacco, after.weight, after.productOdId]),
        [
          ["ru", true, t50.documentId, 50, t100.documentId, 50, bigKeys.ru],
          ["uk", true, t50.documentId, 50, t100.documentId, 50, bigKeys.uk],
        ]
      );

      const afterRows = await rowsOf(small.documentId);
      assert.deepEqual(kept(afterRows), kept(before));
      for (const row of afterRows) {
        assert.equal(row.tobacco, t100.documentId);
        assert.equal(row.productOdId, bigKeys[row.locale]);
        assert.equal(Boolean(row.tobaccoPublished), Boolean(row.publishedAt));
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
          variables: { key: bigKeys.uk },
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
        ].sort((a, b) => a[0] - b[0])
      );

      const again = await call({ productDocumentId: small.documentId, tobaccoDocumentId: t100.documentId, weightDocumentId: weights[50].documentId });
      assert.equal(again.result.structuredContent.changed, false);
      assert.match(again.result.structuredContent.message, /nothing changed/);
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

    test("a token that cannot publish is refused before anything is written", async () => {
      const readOnly = await mcpToken(["read", "update"]);
      const t1 = await createTobacco("Tool Pear 1", [50]);
      const t2 = await createTobacco("Tool Pear 2", [50]);
      const product = await createTobaccoProduct("Tool Pear 50 гр.", t1, 50);
      const before = await rowsOf(product.documentId);
      const reply = await call({ productDocumentId: product.documentId, tobaccoDocumentId: t2.documentId }, readOnly);
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.structuredContent.message, /cannot publish/);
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
