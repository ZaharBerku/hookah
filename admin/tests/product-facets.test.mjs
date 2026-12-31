import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { facetFilter, withoutPath } = require("../src/facets/paths.js");
const { mapLimit, createCountLimiter, countLimiter, productFacets } = require("../src/facets/graphql.js");
const { getRegistry } = require("../src/net/request-gate.js");

const PRODUCT = "api::product.product";

test("withoutPath drops one leaf and prunes emptied objects", () => {
  const filters = { brand: { slug: { in: ["a"], eq: "x" } }, price: { between: [1, 2] } };
  assert.deepEqual(withoutPath(filters, "brand.slug.in"), { brand: { slug: { eq: "x" } }, price: { between: [1, 2] } });
  assert.deepEqual(filters.brand.slug.in, ["a"], "the input is not changed");
  assert.deepEqual(withoutPath({ brand: { slug: { in: ["a"] } } }, "brand.slug.in"), {});
  assert.deepEqual(withoutPath({ numberOf: { gt: 0 } }, "brand.slug.in"), { numberOf: { gt: 0 } });
});

test("mapLimit takes no new jobs after a failure", async () => {
  const started = [];
  const run = async (item) => {
    started.push(item);
    if (item === 0) throw new Error("count failed");
    await new Promise((resolve) => setTimeout(resolve, 5));
    return item;
  };
  await assert.rejects(mapLimit([0, 1, 2, 3, 4, 5, 6, 7], 2, run), /count failed/);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(started, [0, 1]);
  assert.deepEqual(await mapLimit([1, 2, 3], 2, async (item) => item * 2), [2, 4, 6]);
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("the count limiter caps running tasks and serves waiters in order", async () => {
  const limiter = createCountLimiter(2, 1000);
  let running = 0;
  let peak = 0;
  const order = [];
  const task = (id) => async () => {
    running++;
    peak = Math.max(peak, running);
    order.push(id);
    await delay(5);
    running--;
    return id;
  };
  const results = await Promise.all([1, 2, 3, 4, 5, 6].map((id) => limiter.run(task(id))));
  assert.deepEqual(results, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(order, [1, 2, 3, 4, 5, 6]);
  assert.equal(peak, 2);
  assert.equal(limiter.active, 0);
});

test("the count limiter rejects a waiter past its deadline and drops aborted waiters", async () => {
  const limiter = createCountLimiter(1, 20);
  let unblock;
  const blocker = limiter.run(() => new Promise((resolve) => (unblock = resolve)));
  await assert.rejects(limiter.run(async () => "late"), { name: "RateLimitError", message: /busy/ });
  assert.equal(limiter.waiting, 0);

  const cancel = new AbortController();
  const aborted = limiter.run(async () => "never", { signal: cancel.signal });
  assert.equal(limiter.waiting, 1);
  cancel.abort();
  await assert.rejects(aborted);
  assert.equal(limiter.waiting, 0);

  unblock();
  await blocker;
  assert.equal(await limiter.run(async () => "free"), "free");
  assert.equal(limiter.active, 0);
});

describe("product facets on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, url, admin, image, token;
  const categories = {};
  const types = {};
  const brands = {};
  const products = () => strapi.documents(PRODUCT);

  const routeData = ({ category, type, brand }) => ({
    category: categories[category],
    brand: brands[brand],
    ...(type && { type: types[type] }),
    product: [{ __component: "products." + category }],
  });
  const createProduct = (name, route, data = {}, status = "published") =>
    products().create({
      status,
      locale: "uk",
      data: { name, price: 100, previewImage: image.id, ...routeData(route), ...data },
    });
  const translate = (product, route) =>
    products().update({
      documentId: product.documentId,
      locale: "ru",
      status: "published",
      data: { name: product.name + " RU", slug: product.slug + "-ru", ...routeData(route) },
    });

  const postGraphql = (query, variables, key = token.accessKey) => {
    return fetch(url + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key && { authorization: "Bearer " + key }) },
      body: JSON.stringify({ query, variables }),
    });
  };
  const graphql = async (query, variables, key) => (await postGraphql(query, variables, key)).json();
  const FACETS = `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput!, $groups: [ProductFacetGroupInput!]!) {
    productFacets(locale: $locale, filters: $filters, groups: $groups) { total groups { field counts { value count } } }
  }`;
  const facets = async (variables, key) => {
    const result = await graphql(FACETS, variables, key);
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    const { total, groups } = result.data.productFacets;
    return {
      total,
      groups: Object.fromEntries(
        groups.map(({ field, counts }) => [field, Object.fromEntries(counts.map(({ value, count }) => [value, count]))])
      ),
    };
  };
  const listTotal = async (locale, filters) => {
    const result = await graphql(
      `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput) {
        products: products_connection(locale: $locale, filters: $filters, pagination: { limit: 1 }) {
          meta { pagination { total } }
        }
      }`,
      { locale, filters }
    );
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    return result.data.products.meta.pagination.total;
  };

  const accessoryA = { category: { name: { eq: "accessory" } }, brand: { slug: { in: ["a"] } } };
  const groups = [
    { field: "brand.slug.in", values: ["a", "b"] },
    { field: "type.slugType.in", values: ["kolbi", "chasha"] },
    { field: "numberOf.gt", values: [0] },
    { field: "discount.gt", values: [0] },
  ];

  before(async () => {
    ({ strapi, stop, url } = await startStrapi({ name: "product_facets", seedLocalesBeforeBootstrap: true, listen: true }));
    admin = await adminClient(strapi, url);
    image = await createTestImage(strapi);
    token = await strapi.service("admin::api-token").create({ name: "Facet reader", type: "read-only", lifespan: null });
    for (const name of ["accessory", "coal"]) {
      categories[name] = (
        await strapi.documents("api::category.category").create({ status: "published", data: { name } })
      ).documentId;
    }
    for (const slug of ["a", "b"]) {
      brands[slug] = (
        await strapi.documents("api::brand.brand").create({ status: "published", data: { name: "Brand " + slug, slug } })
      ).documentId;
    }
    for (const slug of ["kolbi", "chasha"]) {
      const documents = strapi.documents("api::type.type");
      const data = { name: slug, slug, slugType: slug };
      const { documentId } = await documents.create({ locale: "uk", status: "published", data });
      await documents.update({ documentId, locale: "ru", status: "published", data });
      types[slug] = documentId;
    }
    const kolbiA = { category: "accessory", type: "kolbi", brand: "a" };
    const kolbiB = { category: "accessory", type: "kolbi", brand: "b" };
    const chashaA = { category: "accessory", type: "chasha", brand: "a" };
    const coalA = { category: "coal", brand: "a" };
    const p1 = await createProduct("Колба P1", kolbiA, { numberOf: 3, discount: 0 });
    const p2 = await createProduct("Колба P2", kolbiB, { numberOf: 0, discount: 10 });
    await createProduct("Чаша P3", chashaA, { numberOf: 2, discount: 15 });
    await createProduct("Колба P4", kolbiA, { numberOf: 4 }, "draft");
    const p5 = await createProduct("Вугілля P5", coalA, { numberOf: 5 });
    await translate(p1, kolbiA);
    await translate(p2, kolbiB);
    await translate(p5, coalA);
  });
  after(async () => {
    await stop?.();
  });

  test("counts are faceted", async () => {
    assert.deepEqual(await facets({ locale: "uk", filters: accessoryA, groups }), {
      total: 2,
      groups: {
        "brand.slug.in": { a: 2, b: 1 },
        "type.slugType.in": { kolbi: 1, chasha: 1 },
        "numberOf.gt": { 0: 2 },
        "discount.gt": { 0: 1 },
      },
    });
  });

  test("counts only published products of the locale", async () => {
    const { total, groups: counts } = await facets({ locale: "ru", filters: accessoryA, groups });
    assert.equal(total, 1);
    assert.equal(counts["brand.slug.in"].a, 1);
  });

  test("counts agree with the product list", async () => {
    const { groups: counts } = await facets({ locale: "uk", filters: accessoryA, groups });
    const brandB = { category: { name: { eq: "accessory" } }, brand: { slug: { in: ["b"] } } };
    assert.equal(await listTotal("uk", brandB), counts["brand.slug.in"].b);
    assert.equal(counts["brand.slug.in"].b, 1);
    assert.equal(await listTotal("uk", accessoryA), 2);
  });

  test("repeated values and empty groups are answered", async () => {
    const result = await graphql(FACETS, {
      locale: "uk",
      filters: accessoryA,
      groups: [
        { field: "brand.slug.in", values: ["a", "b", "a"] },
        { field: "brand.slug.in", values: ["b"] },
        { field: "type.slugType.containsi", values: ["KOL"] },
        { field: "numberOf.gte", values: ["2"] },
        { field: "discount.gt", values: [] },
      ],
    });
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    const { total, groups: answered } = result.data.productFacets;
    assert.equal(total, 2);
    assert.deepEqual(
      answered.map(({ field, counts }) => [field, counts.map(({ value, count }) => [value, count])]),
      [
        ["brand.slug.in", [["a", 2], ["b", 1], ["a", 2]]],
        ["brand.slug.in", [["b", 1]]],
        ["type.slugType.containsi", [["KOL", 1]]],
        ["numberOf.gte", [["2", 2]]],
        ["discount.gt", []],
      ]
    );
  });

  test("facet paths follow the token's permissions like the product list", async () => {
    const { accessKey } = await strapi.service("admin::api-token").create({
      name: "Facet products only",
      type: "custom",
      lifespan: null,
      permissions: ["api::product.product.find", "api::category.category.find"],
    });
    const filters = { category: { name: { eq: "accessory" } } };
    const allowed = await facets({ locale: "uk", filters, groups: [{ field: "numberOf.gt", values: [0] }] }, accessKey);
    assert.equal(allowed.total, 3);
    const viaList = await graphql(
      `query($filters: ProductFiltersInput) { products_connection(locale: "uk", filters: $filters) { meta { pagination { total } } } }`,
      { filters: { brand: { slug: { in: ["a"] } } } },
      accessKey
    );
    assert.ok(viaList.errors, JSON.stringify(viaList));
    const viaFacets = await graphql(
      FACETS,
      { locale: "uk", filters, groups: [{ field: "brand.slug.in", values: [] }] },
      accessKey
    );
    assert.ok(viaFacets.errors, JSON.stringify(viaFacets));
    assert.equal(viaFacets.data?.productFacets ?? null, null);
  });

  test("type page scope counts brands of that type", async () => {
    const filters = { category: { name: { eq: "accessory" } }, type: { slugType: { eq: "chasha" } } };
    const result = await facets({ locale: "uk", filters, groups: [{ field: "brand.slug.in", values: ["a", "b"] }] });
    assert.deepEqual(result.groups["brand.slug.in"], { a: 1, b: 0 });
  });

  test("multi-select hookah material is counted by substring", async () => {
    const category = (
      await strapi.documents("api::category.category").create({ status: "published", data: { name: "hookah" } })
    ).documentId;
    const hookahs = strapi.documents("api::hookah.hookah");
    for (const [name, material] of [
      ["Wood shaft", ["wood", "plastic"]],
      ["Steel shaft", ["stainless-steel"]],
      ["No material", null],
    ]) {
      const hookah = await hookahs.create({ locale: "uk", status: "published", data: { name, material } });
      await products().create({
        status: "published",
        locale: "uk",
        data: {
          name: "Кальян " + name,
          price: 100,
          previewImage: image.id,
          category,
          brand: brands.a,
          product: [{ __component: "products.hookah", hookah: hookah.documentId }],
          currentProduct: { hookah: hookah.documentId },
        },
      });
    }
    const field = "currentProduct.hookah.material.containsi";
    const filters = { category: { name: { eq: "hookah" } } };
    const result = await facets({
      locale: "uk",
      filters,
      groups: [
        { field, values: ["stainless-steel", "wood", "plastic", "polyacetal"] },
        { field: "brand.slug.in", values: ["a"] },
      ],
    });
    assert.deepEqual(result, {
      total: 3,
      groups: {
        [field]: { "stainless-steel": 1, wood: 1, plastic: 1, polyacetal: 0 },
        "brand.slug.in": { a: 3 },
      },
    });
    const selected = { ...filters, currentProduct: { hookah: { material: { containsi: "wood" } } } };
    assert.equal(await listTotal("uk", selected), 1);
    const narrowed = await facets({ locale: "uk", filters: selected, groups: [{ field, values: ["wood", "stainless-steel"] }] });
    assert.deepEqual(narrowed, { total: 1, groups: { [field]: { wood: 1, "stainless-steel": 1 } } });
  });

  test("rejects unknown paths, ranges and oversized requests", async () => {
    const rejected = async (requestGroups) => {
      const result = await graphql(FACETS, { locale: "uk", filters: accessoryA, groups: requestGroups });
      assert.ok(result.errors, JSON.stringify(result));
      assert.equal(result.data?.productFacets ?? null, null);
      return result.errors[0];
    };
    const badFields = [
      "brand.secret.in", "product.x.in", "price.between", "brand.in", "compatibilitySetRef.eq",
      "numberOf.contains", "price.containsi",
    ];
    for (const field of badFields) {
      const error = await rejected([{ field, values: ["a"] }]);
      assert.match(error.message, /Invalid facet field/, field);
      assert.equal(error.extensions?.error?.name, "ValidationError", field);
    }
    const empty = await rejected([{ field: "brand.slug.in", values: ["a"] }, { field: "brand.secret.in", values: [] }]);
    assert.match(empty.message, /Invalid facet field/);
    for (const [field, value] of [["numberOf.gt", "abc"], ["discount.gt", true], ["price.lt", "1e3"]]) {
      const error = await rejected([{ field, values: [value] }]);
      assert.match(error.message, /Invalid facet value/, field);
      assert.equal(error.extensions?.error?.name, "ValidationError", field);
    }
    const many = Array.from({ length: 201 }, (_, index) => "v" + index);
    assert.match((await rejected([{ field: "brand.slug.in", values: many }])).message, /At most 200/);
    const thirteen = Array.from({ length: 13 }, () => ({ field: "brand.slug.in", values: ["a"] }));
    assert.match((await rejected(thirteen)).message, /At most 12/);
    assert.match((await rejected([{ field: "brand.slug.in", values: [{ a: 1 }] }])).message, /Invalid facet value/);
  });

  test("rejects tokenless and admin callers", async (t) => {
    const variables = { locale: "uk", filters: accessoryA, groups };
    assert.equal((await graphql(FACETS, variables, "")).errors?.[0].extensions.code, "UNAUTHORIZED");
    const viaAdmin = await admin("POST", "/graphql", { query: FACETS, variables });
    assert.equal(viaAdmin.status, 401, JSON.stringify(viaAdmin.body));
    assert.equal(viaAdmin.body.errors?.[0].extensions.code, "UNAUTHORIZED");
    const authenticated = await strapi.db.query("plugin::users-permissions.role").findOne({ where: { type: "authenticated" } });
    await strapi.db.query("plugin::users-permissions.permission").create({
      data: { action: "api::product.product.find", role: authenticated.id },
    });
    const user = await strapi.db.query("plugin::users-permissions.user").create({
      data: { username: "facet-shopper", email: "facet-shopper@example.com", provider: "local", confirmed: true, role: authenticated.id },
    });
    const jwt = await strapi.plugin("users-permissions").service("jwt").issue({ id: user.id });
    assert.equal((await graphql(FACETS, variables, jwt)).errors?.[0].extensions.code, "UNAUTHORIZED");
    getRegistry(strapi).accept(jwt);
    const response = await postGraphql(FACETS, variables, jwt);
    assert.equal(response.status, 401);
    const { data, error } = await response.json();
    assert.equal(data, null);
    assert.equal(error.status, 401);
    assert.equal(error.name, "UnauthorizedError");

    await t.test("the facet resolver forbids a registered user with product read access", async () => {
      const ctx = {
        request: { header: { authorization: "Bearer " + jwt } },
        state: { route: { info: { type: "content-api" } } },
      };
      await strapi.auth.authenticate(ctx, () => {});
      assert.equal(ctx.state.auth.strategy.name, "users-permissions");
      assert.equal(ctx.state.auth.credentials.id, user.id);
      assert.equal(ctx.state.auth.ability.can("api::product.product.find"), true);
      const plugin = strapi.plugin("graphql");
      const { resolvers } = plugin.service("extension").generate({ typeRegistry: plugin.service("type-registry").new() });
      assert.throws(() => resolvers.Query.productFacets(null, variables, ctx), { name: "ForbiddenError" });
    });
  });

  test("concurrent requests share one cap on running counts", async () => {
    let running = 0;
    let peak = 0;
    let calls = 0;
    const count = async (params) => {
      running++;
      calls++;
      peak = Math.max(peak, running);
      try {
        await delay(10);
        return await strapi.documents(PRODUCT).count(params);
      } finally {
        running--;
      }
    };
    const args = { locale: "uk", filters: accessoryA, groups };
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => productFacets(strapi, args, undefined, { count }))
    );
    assert.equal(calls, 6 * 7);
    assert.equal(peak, 8);
    for (const answer of answers) assert.equal(answer.total, 2);
    assert.equal(countLimiter.active, 0);
    assert.equal(countLimiter.waiting, 0);
  });

  test("a request that waits too long for capacity fails cleanly", async () => {
    let unblock;
    const gate = new Promise((resolve) => (unblock = resolve));
    const blockers = Array.from({ length: 8 }, () => countLimiter.run(() => gate));
    const started = Date.now();
    const result = await graphql(FACETS, { locale: "uk", filters: accessoryA, groups });
    const waited = Date.now() - started;
    assert.equal(result.data?.productFacets ?? null, null);
    assert.match(result.errors?.[0]?.message ?? "", /busy/, JSON.stringify(result.errors));
    assert.ok(waited >= countLimiter.waitMs - 50 && waited < countLimiter.waitMs + 3000, String(waited));
    assert.equal(countLimiter.waiting, 0);
    unblock();
    await Promise.all(blockers);
    assert.equal(countLimiter.active, 0);
    assert.equal((await facets({ locale: "uk", filters: accessoryA, groups })).total, 2);
  });

  test("facetFilter builds GraphQL filters", () => {
    assert.deepEqual(facetFilter(strapi, "brand.slug.in", "a"), { brand: { slug: { in: ["a"] } } });
    assert.deepEqual(facetFilter(strapi, "numberOf.gt", 0), { numberOf: { gt: 0 } });
    assert.deepEqual(facetFilter(strapi, "currentProduct.coal.size.in", "25"), {
      currentProduct: { coal: { size: { in: ["25"] } } },
    });
    assert.deepEqual(facetFilter(strapi, "type.slugType.containsi", "kol"), { type: { slugType: { containsi: "kol" } } });
    assert.deepEqual(facetFilter(strapi, "discount.gt", "5"), { discount: { gt: "5" } });
    assert.deepEqual(facetFilter(strapi, "currentProduct.hookah.material.containsi", "wood"), {
      currentProduct: { hookah: { material: { containsi: "wood" } } },
    });
    assert.throws(() => facetFilter(strapi, "numberOf.gt", "x"), { name: "ValidationError" });
    for (const field of ["brand.secret.in", "product.x.in", "price.between", "brand.in", "price", "", "numberOf.contains", "details.containsi"]) {
      assert.throws(() => facetFilter(strapi, field, "a"), { name: "ValidationError" }, field);
    }
  });
});
