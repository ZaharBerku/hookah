import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { backfillWeights } = require("../scripts/backfill-tobacco-weights.js");
const { reportPairs } = require("../scripts/report-tobacco-weight-pairs.js");
const { mergeGroups } = require("../scripts/merge-tobacco-weight-pairs.js");

const PRODUCT = "api::product.product";
const TOBACCO = "api::tobacco.tobacco";
const WEIGHT = "api::weight.weight";

describe("tobacco weights on Strapi 5", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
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
    const created = await strapi.documents(TOBACCO).create({
      locale: "uk",
      data: { name, weights: weightSizes.map((size) => weights[size].documentId), ...extra },
      status: "published",
    });
    await strapi.documents(TOBACCO).update({
      documentId: created.documentId,
      locale: "ru",
      data: { name: `${name} ru`, weights: weightSizes.map((size) => weights[size].documentId), ...extra },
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

  /** A product published in uk and ru, as the owner creates them. */
  const createTobaccoProduct = async (name, tobacco, weight, { category = tobaccoCategory, brand } = {}) => {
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
      data: { name: `${name} ru`, slug: slugOf(`${name} ru`), product: tobaccoZone(tobacco, weight, "ru") },
      status: "published",
    });
    return created;
  };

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
    await adminClient(strapi, app.url);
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
      assert.deepEqual(
        [...new Set((await rowsOf(big.documentId)).map((row) => row.weight))],
        [100],
        "every row keeps its own weight"
      );
    });

    test("the tobacco stays the group target when the category name matches no field", async () => {
      for (const name of ["Тютюн", "weight"]) {
        const category = await strapi
          .documents("api::category.category")
          .create({ locale: "uk", data: { name }, status: "published" });
        const flavour = await createTobacco(`Fallback ${name}`, [50]);
        const first = await createTobaccoProduct(`Fallback ${name} 50`, flavour, 50, { category });
        const second = await createTobaccoProduct(`Fallback ${name} 100`, flavour, 100, { category });
        const sameWeight = await createTobaccoProduct(`Other ${name} 50`, await createTobacco(`O ${name}`, [50]), 50, {
          category,
        });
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
                      tobacco { data { attributes { name weights: weights_connection { data { attributes { size } } } } } }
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

    test("the MCP create_product and update_product tools take the weight inside the tobacco component", async () => {
      const owner = await strapi.db.query("admin::user").findOne({ where: { email: { $startsWith: "admin-" } } });
      const superAdmin = await strapi.service("admin::role").getSuperAdmin();
      const granted = await strapi.db.query("admin::permission").findMany({ where: { role: superAdmin.id, subject: PRODUCT } });
      const actions = ["create", "read", "update"].map((name) => `plugin::content-manager.explorer.${name}`);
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
      const call = async (name, args) => {
        const response = await fetch(`${app.url}/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${accessKey}`,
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

      const flavour = await createTobacco("Mcp flavour", [50]);
      const created = await call("create_product", {
        locale: "uk",
        data: {
          name: "Mcp 50",
          slug: slugOf("Mcp 50"),
          likes: 0,
          price: 10,
          numberOf: 2,
          category: tobaccoCategory.documentId,
          product: [{ __component: "products.tobacco", tobacco: flavour.documentId, weight: weights[50].documentId }],
        },
      });
      assert.notEqual(created.result?.isError, true, JSON.stringify(created));
      const documentId = created.result.structuredContent?.data?.documentId ?? created.result.structuredContent?.documentId;
      assert.ok(documentId, JSON.stringify(created.result.structuredContent));
      assert.deepEqual(
        (await rowsOf(documentId)).map(({ tobacco, weight }) => ({ tobacco, weight })),
        [{ tobacco: flavour.documentId, weight: 50 }]
      );

      const updated = await call("update_product", {
        documentId,
        locale: "uk",
        data: {
          name: "Mcp 100",
          slug: slugOf("Mcp 100"),
          likes: 0,
          price: 12,
          numberOf: 2,
          product: [{ __component: "products.tobacco", tobacco: flavour.documentId, weight: weights[100].documentId }],
        },
      });
      assert.notEqual(updated.result?.isError, true, JSON.stringify(updated));
      assert.deepEqual(
        (await rowsOf(documentId)).map(({ weight }) => weight),
        [100]
      );
    });
  });

  describe("scripts", () => {
    let brand;
    let small;
    let big;
    let tobacco50;
    let tobacco100;

    before(async () => {
      brand = await strapi.documents("api::brand.brand").create({ data: { name: "Swipe", slug: "swipe" }, status: "published" });
      const apple = await strapi
        .documents("api::taste.taste")
        .create({ locale: "uk", data: { name: "Apple" }, status: "published" });
      tobacco50 = await createTobacco("Swipe Apple Tart 50", [50], { strength: "light" });
      tobacco100 = await createTobacco("Swipe Apple Tart 100", [100], {
        strength: "medium",
        tasteChart: { sweet: 3 },
      });
      await strapi.documents(TOBACCO).update({
        documentId: tobacco100.documentId,
        locale: "uk",
        data: { tastes: [apple.documentId] },
        status: "published",
      });
      small = await createTobaccoProduct("Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр.", tobacco50, 50, {
        brand,
      });
      big = await createTobaccoProduct("Безнікотинова суміш Swipe Apple Tart (Яблуко Тарт) 100 гр.", tobacco100, 100, {
        brand,
      });
    });

    test("the backfill sets the weight of the same status on every row, once", async () => {
      const expected = await rowsOf(small.documentId);
      assert.equal(expected.length, 4);
      const twoWeights = await createTobacco("Two weights", [50, 100]);
      const ambiguous = await createTobaccoProduct("Two weights product", twoWeights, null);
      await dropWeights(small.documentId);
      await dropWeights(big.documentId);
      assert.deepEqual(
        (await rowsOf(small.documentId)).map((row) => row.weight),
        [null, null, null, null]
      );

      logs = [];
      const dry = await backfillWeights({ db, schema: "public", log });
      assert.ok(dry.set >= 8, JSON.stringify(dry));
      assert.equal(dry.written, 0);
      assert.match(logs.join("\n"), new RegExp(`${ambiguous.documentId}.*tobacco has 2 weights \\(50, 100\\)`));
      assert.deepEqual(
        (await rowsOf(small.documentId)).map((row) => row.weight),
        [null, null, null, null],
        "a dry run writes nothing"
      );

      logs = [];
      const applied = await backfillWeights({ db, schema: "public", apply: true, log });
      assert.equal(applied.written, dry.set);
      const after = await rowsOf(small.documentId);
      assert.deepEqual(
        after.map(({ id, weight, publishedAt, updatedAt, weightPublished }) => ({
          id,
          weight,
          publishedAt,
          updatedAt,
          sameStatus: Boolean(weightPublished) === Boolean(publishedAt),
        })),
        expected.map(({ id, publishedAt, updatedAt }) => ({ id, weight: 50, publishedAt, updatedAt, sameStatus: true }))
      );
      assert.deepEqual(
        (await rowsOf(big.documentId)).map((row) => row.weight),
        [100, 100, 100, 100]
      );
      assert.deepEqual(
        (await rowsOf(ambiguous.documentId)).map((row) => row.weight),
        [null, null, null, null]
      );

      const again = await backfillWeights({ db, schema: "public", apply: true, log });
      assert.equal(again.written, 0, "a second run changes nothing");
    });

    test("the pair report finds the two weights of the flavour", async () => {
      const groups = await reportPairs({ db, schema: "public" });
      const group = groups.find((entry) => entry.brand === "Swipe" && entry.flavourKey === "apple tart");
      assert.ok(group, JSON.stringify(groups.map((entry) => [entry.brand, entry.flavourKey])));
      assert.deepEqual(
        group.products.map((product) => [product.documentId, product.weight, product.weightSource, product.tobaccoDocumentId]),
        [
          [small.documentId, 50, "product", tobacco50.documentId],
          [big.documentId, 100, "product", tobacco100.documentId],
        ]
      );
      assert.deepEqual(group.differences, ["tasteChart", "tastes", "strength"]);
      assert.equal(group.survivor, tobacco100.documentId);
    });

    test("the merge moves both products to one tobacco entry and unpublishes the other", async () => {
      const list = [{ label: "Swipe / apple tart", survivor: tobacco100.documentId, products: [small.documentId, big.documentId] }];
      const before = [...(await rowsOf(small.documentId)), ...(await rowsOf(big.documentId))];

      logs = [];
      const dry = await mergeGroups({ db, schema: "public", list, log });
      assert.deepEqual(dry, { merged: 1, failed: 0, errors: [] }, logs.join("\n"));
      assert.match(logs.join("\n"), new RegExp(`unpublish tobacco ${tobacco50.documentId}`));
      assert.deepEqual([...(await rowsOf(small.documentId)), ...(await rowsOf(big.documentId))], before);

      logs = [];
      const applied = await mergeGroups({ db, schema: "public", list, apply: true, log });
      assert.deepEqual(applied, { merged: 1, failed: 0, errors: [] }, logs.join("\n"));

      const after = [...(await rowsOf(small.documentId)), ...(await rowsOf(big.documentId))];
      const kept = ({ id, odId, compositeId, slug, numberOf, likes, publishedAt, weight, locale }) => ({
        id,
        odId,
        compositeId,
        slug,
        numberOf,
        likes,
        publishedAt,
        weight,
        locale,
      });
      assert.deepEqual(after.map(kept), before.map(kept));
      for (const row of after) {
        assert.equal(row.tobacco, tobacco100.documentId);
        assert.equal(row.tobaccoLocale, row.locale);
        assert.equal(Boolean(row.tobaccoPublished), Boolean(row.publishedAt));
      }
      for (const locale of ["uk", "ru"]) {
        const [key] = await keysOf(big.documentId, locale);
        assert.deepEqual(await keysOf(small.documentId, locale), [key], locale);
      }

      const oldPublished = await strapi.documents(TOBACCO).findMany({
        locale: "*",
        status: "published",
        filters: { documentId: tobacco50.documentId },
      });
      assert.deepEqual(oldPublished, []);
      const oldDraft = await strapi.documents(TOBACCO).findOne({ documentId: tobacco50.documentId, locale: "uk" });
      assert.equal(oldDraft.name, "Swipe Apple Tart 50", "the old entry is kept as a draft");

      const third = await createTobaccoProduct("Swipe Apple Tart 250 гр.", tobacco100, 250, { brand });
      assert.deepEqual(await keysOf(third.documentId, "uk"), await keysOf(big.documentId, "uk"));

      const again = await mergeGroups({ db, schema: "public", list, apply: true, log });
      assert.deepEqual(again, { merged: 1, failed: 0, errors: [] }, "a merged group merges again without changes");
    });

    test("the merge refuses a group with a product without weight and writes nothing", async () => {
      const flavour = await createTobacco("No weight yet", [50]);
      const target = await createTobacco("No weight target", [100]);
      const product = await createTobaccoProduct("No weight yet 50", flavour, null);
      const withWeight = await createTobaccoProduct("No weight target 100", target, 100);
      const before = await rowsOf(product.documentId);
      logs = [];
      const result = await mergeGroups({
        db,
        schema: "public",
        list: [{ survivor: target.documentId, products: [product.documentId, withWeight.documentId] }],
        apply: true,
        log,
      });
      assert.equal(result.failed, 1);
      assert.match(result.errors.join("\n"), /run the weight backfill first/);
      assert.deepEqual(await rowsOf(product.documentId), before);
      const published = await strapi.documents(TOBACCO).findMany({
        locale: "uk",
        status: "published",
        filters: { documentId: flavour.documentId },
      });
      assert.equal(published.length, 1);
    });
  });
});
