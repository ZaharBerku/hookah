import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { backfillWeights } = require("../scripts/backfill-tobacco-weights.js");
const { reportPairs } = require("../scripts/report-tobacco-weight-pairs.js");
const { mergePlan } = require("../scripts/merge-tobacco-weight-pairs.js");
const { buildPlan } = require("../scripts/lib/tobacco-weights.js");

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

  const snapshotOf = async (documentId) =>
    Object.fromEntries(
      (await rowsOf(documentId)).map((row) => [`${row.locale}/${row.publishedAt ? "published" : "draft"}`, row.tobacco ?? null])
    );

  const planOf = async (groups) => ({
    version: 1,
    groups: await Promise.all(
      groups.map(async ({ survivor, products: members, confirmed = true }) => ({
        label: `group ${survivor.documentId}`,
        confirmed,
        survivor: survivor.documentId,
        products: await Promise.all(
          members.map(async (member) => ({ documentId: member.documentId, tobacco: await snapshotOf(member.documentId) }))
        ),
      }))
    ),
  });

  const dropWeights = async (documentId) => {
    const cmpIds = await db("products as p")
      .join("products_cmps as z", "z.entity_id", "p.id")
      .where("p.document_id", documentId)
      .pluck("z.cmp_id");
    await db("components_products_tobaccos_weight_lnk").whereIn("tobacco_id", cmpIds).del();
  };

  const tobaccoShape = async (documentId) => {
    const rows = await db("tobaccos").where("document_id", documentId).orderBy(["locale", "id"]).select("id", "locale", "published_at", "updated_at");
    return Promise.all(
      rows.map(async (row) => ({
        version: `${row.locale}/${row.published_at ? "published" : "draft"}`,
        updatedAt: row.updated_at.toISOString(),
        weights: Number((await db("tobaccos_weights_lnk").where("tobacco_id", row.id).count({ n: "*" }))[0].n),
        tastes: Number((await db("tobaccos_tastes_lnk").where("tobacco_id", row.id).count({ n: "*" }))[0].n),
      }))
    );
  };

  const orphanLinks = async () => {
    const count = async (table, column) =>
      Number(
        (
          await db(`${table} as l`)
            .leftJoin("tobaccos as t", "t.id", `l.${column}`)
            .whereNull("t.id")
            .count({ n: "*" })
        )[0].n
      );
    return (
      (await count("tobaccos_weights_lnk", "tobacco_id")) +
      (await count("tobaccos_tastes_lnk", "tobacco_id")) +
      (await count("components_products_tobaccos_tobacco_lnk", "inv_tobacco_id"))
    );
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
      reported(splitProduct, "rows would get different weights");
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
  });

  describe("report and merge", () => {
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

    test("the report finds the pair, shows the differing values and writes an unconfirmed plan with snapshots", async () => {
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
      const [planned] = buildPlan([group]).groups;
      assert.equal(planned.confirmed, false);
      assert.equal(planned.survivor, tobacco100.documentId);
      assert.deepEqual(planned.products[0].tobacco, {
        "ru/draft": tobacco50.documentId,
        "ru/published": tobacco50.documentId,
        "uk/draft": tobacco50.documentId,
        "uk/published": tobacco50.documentId,
      });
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

    test("an unconfirmed group is skipped and a confirmed one is merged with every protected field kept", async () => {
      const { tobacco50, tobacco100, small, big } = await pair("Merge Plum");
      const twin = await createTobacco("Swipe Merge Plum twin", [50], { strength: "light" });
      const plan = await planOf([{ survivor: tobacco100, products: [small, big] }]);

      logs = [];
      const skipped = await mergePlan({ db, schema: SCHEMA, plan: { ...plan, groups: plan.groups.map((g) => ({ ...g, confirmed: false })) }, apply: true, log });
      assert.deepEqual([skipped.merged, skipped.unconfirmed], [0, 1]);

      const before = [...(await rowsOf(small.documentId)), ...(await rowsOf(big.documentId))];
      logs = [];
      const dry = await mergePlan({ db, schema: SCHEMA, plan, log });
      assert.equal(dry.merged, 1, logs.join("\n"));
      assert.match(logs.join("\n"), new RegExp(`uk/published \\(row \\d+\\): tobacco ${tobacco50.documentId} \\(row \\d+\\) -> ${tobacco100.documentId}`));
      assert.deepEqual([...(await rowsOf(small.documentId)), ...(await rowsOf(big.documentId))], before, "a dry run writes nothing");

      logs = [];
      const applied = await mergePlan({ db, schema: SCHEMA, plan, apply: true, log });
      assert.deepEqual(applied.errors, [], logs.join("\n"));
      assert.equal(applied.merged, 1);
      const output = logs.join("\n");
      assert.match(output, /(ru|uk)\/(draft|published) \(row \d+\): productOdId \d+ -> \d+/);

      const afterRows = [...(await rowsOf(small.documentId)), ...(await rowsOf(big.documentId))];
      const kept = ({ id, odId, compositeId, slug, numberOf, stockBase, likes, publishedAt, updatedAt, weight, locale }) => ({
        id, odId, compositeId, slug, numberOf, stockBase, likes, publishedAt, updatedAt, weight, locale,
      });
      assert.deepEqual(afterRows.map(kept), before.map(kept));
      for (const row of afterRows) {
        assert.equal(row.tobacco, tobacco100.documentId);
        assert.equal(row.tobaccoLocale, row.locale);
        assert.equal(Boolean(row.tobaccoPublished), Boolean(row.publishedAt));
      }
      for (const locale of ["uk", "ru"]) {
        assert.deepEqual(await keysOf(small.documentId, locale), await keysOf(big.documentId, locale), locale);
      }

      await strapi.documents(TOBACCO).unpublish({ documentId: twin.documentId, locale: "*" });
      const strip = (shape) => shape.map(({ version, weights: w, tastes }) => ({ version, weights: w, tastes }));
      assert.deepEqual(strip(await tobaccoShape(tobacco50.documentId)), strip(await tobaccoShape(twin.documentId)), "the same rows and links as Strapi's own unpublish");
      assert.deepEqual(await tobaccoShape(tobacco50.documentId).then((shape) => shape.map((entry) => entry.version)), ["ru/draft", "uk/draft"]);
      assert.equal(await orphanLinks(), 0);
      assert.equal((await strapi.documents(TOBACCO).findOne({ documentId: tobacco50.documentId, locale: "uk" })).name, "Swipe Merge Plum 50");

      const third = await createTobaccoProduct("Swipe Merge Plum 250 гр.", tobacco100, 250, { brand });
      assert.deepEqual(await keysOf(third.documentId, "uk"), await keysOf(big.documentId, "uk"));
    });

    test("an incomplete group is rejected and lists the missing product", async () => {
      const { tobacco100, small, big } = await pair("Partial Kiwi");
      const extra = await createTobaccoProduct("Swipe Partial Kiwi 250 гр.", tobacco100, 250, { brand });
      logs = [];
      const result = await mergePlan({ db, schema: SCHEMA, plan: await planOf([{ survivor: tobacco100, products: [small, big] }]), apply: true, log });
      assert.equal(result.failed, 1);
      assert.match(result.errors.join(), new RegExp(`incomplete.*${extra.documentId}`));
      assert.equal((await rowsOf(small.documentId))[0].tobacco !== tobacco100.documentId, true);
    });

    test("a key held by a product outside the group is not reused and a fresh one comes from the counter", async () => {
      const { tobacco100, small, big } = await pair("Collide Lime");
      const keys = {};
      for (const locale of ["uk", "ru"]) {
        const [smallKey] = await keysOf(small.documentId, locale);
        const [bigKey] = await keysOf(big.documentId, locale);
        keys[locale] = [smallKey, bigKey];
      }
      const outsider = await createTobaccoProduct("Outsider", await createTobacco("Outsider", [50]), 50);
      await db("products").where({ document_id: outsider.documentId, locale: "uk" }).update({ product_od_id: keys.uk[0] });
      const hookahProduct = await products().create({
        locale: "uk",
        data: {
          name: "Collide hookah",
          slug: slugOf("Collide hookah"),
          price: 1,
          numberOf: 1,
          product: [{ __component: "products.hookah", hookah: (await strapi.documents("api::hookah.hookah").create({ locale: "uk", data: { name: "Collide hookah" }, status: "published" })).documentId }],
        },
      });
      await db("products").where({ document_id: hookahProduct.documentId, locale: "uk" }).update({ product_od_id: keys.uk[1] });
      const counter = async () => Number(JSON.parse((await db("strapi_core_store_settings").where("key", "api_product_last-productOdId").first("value")).value));
      const issued = await counter();

      logs = [];
      const result = await mergePlan({ db, schema: SCHEMA, plan: await planOf([{ survivor: tobacco100, products: [small, big] }]), apply: true, log });
      assert.deepEqual(result.errors, [], logs.join("\n"));
      const [fresh] = await keysOf(small.documentId, "uk");
      assert.ok(!keys.uk.includes(fresh), `${fresh} is a fresh key`);
      assert.equal(fresh, (await counter()));
      assert.ok(fresh > issued);
      assert.deepEqual(await keysOf(big.documentId, "uk"), [fresh]);
      assert.deepEqual(await keysOf(outsider.documentId, "uk"), [keys.uk[0]]);
      assert.match(logs.join("\n"), new RegExp(`new productOdId ${fresh} for uk`));
      assert.ok(keys.ru.includes((await keysOf(small.documentId, "ru"))[0]), "ru reuses a free key of the group");
    });

    test("draft and published versions pointing at different tobaccos abort the group", async () => {
      const { tobacco50, tobacco100, small, big } = await pair("Split Pear");
      const other = await createTobacco("Swipe Split Pear other", [50]);
      const [draftRow] = (await rowsOf(small.documentId)).filter((row) => row.locale === "uk" && !row.publishedAt);
      const otherDraft = await db("tobaccos").where({ document_id: other.documentId, locale: "uk" }).whereNull("published_at").first("id");
      const cmp = await db("products_cmps").where({ entity_id: draftRow.id, field: "product" }).first("cmp_id");
      await db("components_products_tobaccos_tobacco_lnk").where("tobacco_id", cmp.cmp_id).update({ inv_tobacco_id: otherDraft.id });
      const result = await mergePlan({ db, schema: SCHEMA, plan: await planOf([{ survivor: tobacco100, products: [small, big] }]), apply: true, log: () => {} });
      assert.equal(result.failed, 1);
      assert.match(result.errors.join(), /versions point at different tobaccos/);
      assert.ok(tobacco50.documentId);
    });

    test("a change after the plan was made aborts the group", async () => {
      const { tobacco100, small, big } = await pair("Snapshot Fig");
      const plan = await planOf([{ survivor: tobacco100, products: [small, big] }]);
      const moved = await createTobacco("Swipe Snapshot Fig moved", [50]);
      await repoint(small, moved, 50, "uk");
      const before = await rowsOf(small.documentId);
      const result = await mergePlan({ db, schema: SCHEMA, plan, apply: true, log: () => {} });
      assert.equal(result.failed, 1);
      assert.match(result.errors.join(), /changed since the plan: uk\/draft points at/);
      assert.deepEqual(await rowsOf(small.documentId), before);
    });

    test("a hookah component that uses the old tobacco keeps it published", async () => {
      const { tobacco50, tobacco100, small, big } = await pair("Hookah Cherry");
      await products().create({
        locale: "uk",
        data: {
          name: "Hookah bundle",
          slug: slugOf("Hookah bundle"),
          price: 1,
          numberOf: 1,
          previewImage: image.id,
          product: [{ __component: "products.hookah", tobacco: tobacco50.documentId }],
        },
        status: "published",
      });
      logs = [];
      const result = await mergePlan({ db, schema: SCHEMA, plan: await planOf([{ survivor: tobacco100, products: [small, big] }]), apply: true, log });
      assert.deepEqual(result.errors, [], logs.join("\n"));
      assert.match(logs.join("\n"), new RegExp(`keep tobacco ${tobacco50.documentId}: still linked from`));
      const published = await strapi.documents(TOBACCO).findMany({ locale: "uk", status: "published", filters: { documentId: tobacco50.documentId } });
      assert.equal(published.length, 1);
    });

    test("a failure after the first writes rolls the whole group back", async () => {
      const { tobacco50, tobacco100, small, big } = await pair("Rollback Peach");
      const before = [...(await rowsOf(small.documentId)), ...(await rowsOf(big.documentId))];
      const tobaccoBefore = await tobaccoShape(tobacco50.documentId);
      await db.raw(`create or replace function fail_group_key() returns trigger language plpgsql as $$
        begin
          if new.document_id = '${small.documentId}' then
            raise exception 'forced failure';
          end if;
          return new;
        end $$`);
      await db.raw("create trigger fail_group_key before update on products for each row execute function fail_group_key()");
      try {
        logs = [];
        const plan = await planOf([{ survivor: tobacco100, products: [small, big] }]);
        const result = await mergePlan({ db, schema: SCHEMA, plan, apply: true, log });
        assert.equal(result.failed, 1);
        assert.match(result.errors.join(), /forced failure/);
        assert.deepEqual(await rowsOf(small.documentId), before.slice(0, 4));
        assert.deepEqual(await rowsOf(big.documentId), before.slice(4));
        assert.deepEqual(await tobaccoShape(tobacco50.documentId), tobaccoBefore);
      } finally {
        await db.raw("drop trigger if exists fail_group_key on products");
        await db.raw("drop function if exists fail_group_key()");
      }
    });

    test("a dry run simulates groups in order and reports one that needs a tobacco an earlier group unpublished", async () => {
      const first = await pair("Chain Melon");
      const second = await pair("Chain Melon Ice");
      const plan = await planOf([
        { survivor: first.tobacco100, products: [first.small, first.big] },
        { survivor: first.tobacco50, products: [second.small, second.big] },
      ]);
      logs = [];
      const result = await mergePlan({ db, schema: SCHEMA, plan, log });
      assert.equal(result.merged, 1, logs.join("\n"));
      assert.equal(result.failed, 1);
      assert.match(result.errors.join(), new RegExp(`survivor ${first.tobacco50.documentId} has no (uk|ru)/published version`));
      assert.equal((await rowsOf(first.small.documentId))[0].tobacco, first.tobacco50.documentId, "nothing was written");
    });

    test("a product whose dynamic zone is not one tobacco component aborts the group", async () => {
      const { tobacco100, small, big } = await pair("Zone Grape");
      const [draftRow] = (await rowsOf(small.documentId)).filter((row) => row.locale === "uk" && !row.publishedAt);
      const extra = await db("components_products_tobaccos").insert({}).returning("id");
      await db("products_cmps").insert({ entity_id: draftRow.id, cmp_id: extra[0].id ?? extra[0], component_type: "products.tobacco", field: "product", order: 2 });
      const result = await mergePlan({ db, schema: SCHEMA, plan: await planOf([{ survivor: tobacco100, products: [small, big] }]), apply: true, log: () => {} });
      assert.equal(result.failed, 1);
      assert.match(result.errors.join(), /dynamic zone has 2 components/);
    });
  });
});
