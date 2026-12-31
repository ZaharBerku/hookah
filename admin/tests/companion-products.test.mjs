import { createServer } from "node:http";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { loadNativeFormTransforms } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { productKind } = require("../src/companions/kind.js");
const { marginShare } = require("../src/companions/graphql.js");
const { getRegistry } = require("../src/net/request-gate.js");
const { transformDocument, handleInvisibleAttributes } = loadNativeFormTransforms();

const PRODUCT = "api::product.product";
const COMPANIONS = "api::companion-products.companion-products";

test("productKind classifies every kind", () => {
  const hookah = { name: "hookah" };
  assert.equal(productKind({ category: hookah, name: "Шахта кальяну Aroma" }), "hookah-shaft");
  assert.equal(productKind({ category: hookah, name: "  шахта Alpha" }), "hookah-shaft");
  assert.equal(productKind({ category: hookah, name: "КАЛЬЯН Yahya" }), "hookah-full");
  assert.equal(productKind({ category: { name: "tobacco" }, name: "Swipe" }), "tobacco");
  assert.equal(productKind({ category: { name: "coal" }, name: "Coco", type: { slugType: "kokos" } }), "coal");
  assert.equal(
    productKind({ category: { name: "accessory" }, name: "Flask", type: { slugType: "kolbi" } }),
    "accessory:kolbi"
  );
  assert.equal(productKind({ category: { name: "accessory" }, name: "Flask" }), null);
  assert.equal(productKind({ category: { name: "accessory" }, name: "Flask", type: null }), null);
  assert.equal(productKind({ name: "No category" }), null);
});

test("marginShare is the share of the discounted price left after the purchase price", () => {
  assert.equal(marginShare({ price: 100, purchasePrice: 40 }), 0.6);
  assert.equal(marginShare({ price: "200", discount: "10", purchasePrice: "90" }), 0.5);
  assert.equal(marginShare({ price: 100, purchasePrice: 130 }), -0.3);
  assert.equal(marginShare({ price: 99.5, purchasePrice: 49.75 }), 0.5);
  assert.equal(marginShare({ price: 100, purchasePrice: 0 }), 1);
  assert.equal(marginShare({ price: 100, purchasePrice: null }), null);
  assert.equal(marginShare({ price: 100 }), null);
  assert.equal(marginShare({ price: 0, purchasePrice: 10 }), null);
  assert.equal(marginShare(undefined), null);
});

describe("companion products on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, url, admin, image, sink, token, brand;
  let refreshes = 0;
  const categories = {};
  const types = {};
  const products = () => strapi.documents(PRODUCT);
  const documents = () => strapi.documents(COMPANIONS);
  const listId = async () => (await documents().findFirst({ fields: ["documentId"] }))?.documentId;
  const picks = (ids) => ids.map((targetDocumentId) => ({ targetDocumentId }));
  const companions = {
    update: async (params) => {
      const documentId = await listId();
      return documentId ? documents().update({ ...params, documentId }) : documents().create(params);
    },
    publish: async () => documents().publish({ documentId: await listId() }),
    unpublish: async () => documents().unpublish({ documentId: await listId() }),
  };

  const expectRefresh = async (count, operation) => {
    await strapi.db.settleTransactionHooks();
    const previous = refreshes;
    const result = await operation();
    await strapi.db.settleTransactionHooks();
    assert.equal(refreshes - previous, count);
    return result;
  };

  const routeData = (category) => ({
    category: categories[category],
    brand,
    ...(types[category] && { type: types[category] }),
    product: [{ __component: "products." + category }],
  });
  const createProduct = (name, category = "accessory", stock = 2, extra = {}) =>
    products().create({
      status: "published",
      locale: "uk",
      data: { name, numberOf: stock, price: 100, previewImage: image.id, ...routeData(category), ...extra },
    });
  const translate = (product, category = "accessory") =>
    products().update({
      documentId: product.documentId,
      locale: "ru",
      status: "published",
      data: { name: product.name + " RU", slug: product.slug + "-ru", ...routeData(category) },
    });
  const publishRules = (rules) =>
    companions.update({
      status: "published",
      data: {
        rules: rules.map(([kind, list]) => ({ kind, products: picks(list.map((p) => p.documentId)) })),
      },
    });
  const postQuery = (source, locale, key = token.accessKey, request = null) => {
    const body = {
      query: `query($id: String!, $locale: I18NLocaleCode!) {
        companionProducts(compositeId: $id, locale: $locale) {
          name inStock imageUrl compositeId category brandSlug typeSlug price discount
        }
      }`,
      variables: { id: source.compositeId, locale },
    };
    if (request) return request("POST", "/graphql", body);
    return fetch(url + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key && { authorization: "Bearer " + key }) },
      body: JSON.stringify(body),
    });
  };
  const query = async (source, locale, key) => (await postQuery(source, locale, key)).json();
  const names = async (source, locale = "uk") => {
    const result = await query(source, locale);
    assert.equal(result.errors, undefined);
    return result.data.companionProducts.map((row) => row.name);
  };

  before(async () => {
    sink = createServer((_request, response) => {
      refreshes++;
      response.writeHead(200).end("{}");
    });
    await new Promise((resolve) => sink.listen(0, "127.0.0.1", resolve));
    ({ strapi, stop, url } = await startStrapi({
      name: "companion_products",
      seedLocalesBeforeBootstrap: true,
      listen: true,
      env: {
        STOREFRONT_REVALIDATE_URL: `http://127.0.0.1:${sink.address().port}`,
        STOREFRONT_REVALIDATE_SECRET: "fixture",
      },
    }));
    admin = await adminClient(strapi, url);
    image = await createTestImage(strapi);
    token = await strapi.service("admin::api-token").create({ name: "Companion reader", type: "read-only", lifespan: null });
    for (const name of ["accessory", "hookah", "coal", "tobacco"]) {
      categories[name] = (
        await strapi.documents("api::category.category").create({ status: "published", data: { name } })
      ).documentId;
    }
    brand = (
      await strapi.documents("api::brand.brand").create({
        status: "published",
        data: { name: "Companion brand", slug: "companion-brand" },
      })
    ).documentId;
    for (const [category, slug] of [["accessory", "kolbi"], ["coal", "kokos"]]) {
      const documents = strapi.documents("api::type.type");
      const data = { name: slug, slug, slugType: slug };
      const { documentId } = await documents.create({ locale: "uk", status: "published", data });
      await documents.update({ documentId, locale: "ru", status: "published", data });
      types[category] = documentId;
    }
  });
  after(async () => {
    await stop?.();
    await new Promise((resolve) => sink.close(resolve));
  });

  test("returns the kind list in order with stock and route filters", async () => {
    const source = await createProduct("Кальян Full", "hookah");
    const shaft = await createProduct("Шахта Short", "hookah");
    const a = await createProduct("Tongs A");
    const b = await createProduct("Coal B", "coal", 0);
    const c = await createProduct("Swipe C", "tobacco", 3, { price: 250, discount: 10 });
    const noBrand = await createProduct("No brand D", "accessory", 2, { brand: null });
    const coal = await createProduct("Coal E", "coal");
    await publishRules([["hookah-full", [a, b, noBrand, c]], ["hookah-shaft", [coal]]]);
    assert.deepEqual(await names(source), ["Tongs A", "Swipe C"]);
    assert.deepEqual(await names(shaft), ["Coal E"]);
    const [first, second] = (await query(source, "uk")).data.companionProducts;
    assert.deepEqual(first, {
      name: "Tongs A", inStock: true, imageUrl: image.url, compositeId: a.compositeId,
      category: "accessory", brandSlug: "companion-brand", typeSlug: "kolbi", price: 100, discount: 0,
    });
    assert.equal(second.category, "tobacco");
    assert.equal(second.price, 250);
    assert.equal(second.discount, 10);
    assert.deepEqual(await names(coal), []);

    await publishRules([["hookah-full", [c, a]]]);
    assert.deepEqual(await names(source), ["Swipe C", "Tongs A"]);
    await companions.update({ data: { rules: [{ kind: "hookah-full", products: picks([b.documentId]) }] } });
    assert.deepEqual(await names(source), ["Swipe C", "Tongs A"], "a draft does not change the storefront");
    await companions.unpublish({});
    assert.deepEqual(await names(source), []);
  });

  test("offers sold-out companions, marked out of stock, only to a caller that asks for them", async () => {
    const source = await createProduct("Кальян Sold", "hookah");
    const coal = await createProduct("Coal Sold", "coal", 0);
    const tongs = await createProduct("Tongs Sold");
    await publishRules([["hookah-full", [coal, tongs]]]);
    assert.deepEqual(await names(source), ["Tongs Sold"]);
    const response = await fetch(url + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token.accessKey },
      body: JSON.stringify({
        query: `query($id: String!) {
          companionProducts(compositeId: $id, locale: "uk", includeSoldOut: true) { name inStock compositeId }
        }`,
        variables: { id: source.compositeId },
      }),
    });
    const result = await response.json();
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    assert.deepEqual(result.data.companionProducts, [
      { name: "Coal Sold", inStock: false, compositeId: coal.compositeId },
      { name: "Tongs Sold", inStock: true, compositeId: tongs.compositeId },
    ]);
  });

  test("the same product can be offered for several kinds", async () => {
    const hookah = await createProduct("Кальян Shared", "hookah");
    const swipe = await createProduct("Swipe Shared", "tobacco");
    const tongs = await createProduct("Tongs Shared");
    await publishRules([["hookah-full", [tongs]], ["tobacco", [tongs]]]);
    assert.deepEqual(await names(hookah), ["Tongs Shared"]);
    assert.deepEqual(await names(swipe), ["Tongs Shared"]);
  });

  test("never returns the source and dedupes", async () => {
    const source = await createProduct("Кальян Self", "hookah");
    const a = await createProduct("Bowl A");
    await publishRules([["hookah-full", [source, a, a]]]);
    assert.deepEqual(await names(source), ["Bowl A"]);
  });

  test("skips companions without a published locale and classifies RU sources by the UK name", async () => {
    const shaft = await createProduct("Шахта Alpha", "hookah");
    await products().update({
      documentId: shaft.documentId, locale: "ru", status: "published",
      data: { name: "Mine Alpha", slug: shaft.slug + "-ru", ...routeData("hookah") },
    });
    const a = await createProduct("Flask A");
    const c = await createProduct("Flask C");
    await translate(a);
    await publishRules([["hookah-shaft", [a, c]], ["hookah-full", [c]]]);
    assert.deepEqual(await names(shaft, "uk"), ["Flask A", "Flask C"]);
    assert.deepEqual(await names(shaft, "ru"), ["Flask A RU"]);
    await products().unpublish({ documentId: a.documentId, locale: "uk" });
    assert.deepEqual(await names(shaft, "ru"), [], "an RU companion without the UK route is skipped");
  });

  test("returns at most six products", async () => {
    const source = await createProduct("Кальян Many", "hookah");
    const list = [];
    for (let index = 0; index < 6; index++) list.push(await createProduct("Many " + index));
    await publishRules([["hookah-full", list]]);
    assert.equal((await names(source)).length, 6);
  });

  test("rejects tokenless and admin callers", async (t) => {
    const source = await createProduct("Кальян Private", "hookah");
    const a = await createProduct("Private A");
    await publishRules([["hookah-full", [a]]]);
    assert.equal((await query(source, "uk", "")).errors?.[0].extensions.code, "UNAUTHORIZED");
    const viaAdmin = await postQuery(source, "uk", null, admin);
    assert.equal(viaAdmin.status, 401, JSON.stringify(viaAdmin.body));
    assert.equal(viaAdmin.body.errors?.[0].extensions.code, "UNAUTHORIZED");
    assert.deepEqual(await names(source), ["Private A"]);
    const headers = { authorization: "Bearer " + token.accessKey, "content-type": "application/json" };
    const generated = await fetch(url + "/graphql", {
      method: "POST", headers,
      body: JSON.stringify({ query: '{ companionProducts(compositeId: "x", locale: "uk") { rules { kind } } }' }),
    });
    assert.match((await generated.json()).errors[0].message, /Cannot query field "rules"/);

    const authenticated = await strapi.db.query("plugin::users-permissions.role").findOne({ where: { type: "authenticated" } });
    await strapi.db.query("plugin::users-permissions.permission").create({
      data: { action: "api::product.product.find", role: authenticated.id },
    });
    const user = await strapi.db.query("plugin::users-permissions.user").create({
      data: { username: "shopper", email: "shopper@example.com", provider: "local", confirmed: true, role: authenticated.id },
    });
    const jwt = await strapi.plugin("users-permissions").service("jwt").issue({ id: user.id });
    assert.equal((await query(source, "uk", jwt)).errors?.[0].extensions.code, "UNAUTHORIZED");
    getRegistry(strapi).accept(jwt);
    const response = await postQuery(source, "uk", jwt);
    assert.equal(response.status, 401);
    const { data, error } = await response.json();
    assert.equal(data, null);
    assert.equal(error.status, 401);
    assert.equal(error.name, "UnauthorizedError");

    await t.test("the companion resolver forbids a registered user with product read access", async () => {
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
      const args = { compositeId: source.compositeId, locale: "uk" };
      assert.throws(() => resolvers.Query.companionProducts(null, args, ctx), { name: "ForbiddenError" });
    });
  });

  test("rejects more than 6 products or a repeated kind on save", async () => {
    const list = [];
    for (let index = 0; index < 7; index++) list.push(await createProduct("Limit " + index));
    const ids = (items) => picks(items.map((p) => p.documentId));
    const save = (rules, status) => companions.update({ ...(status && { status }), data: { rules } });
    await assert.rejects(save([{ kind: "coal", products: ids(list) }]), /at most 6/);
    await assert.rejects(
      save([{ kind: "coal", products: ids(list.slice(0, 1)) }, { kind: "coal", products: [] }]),
      /each kind only once/
    );
    await assert.rejects(save([{ kind: "accessory:missing", products: [] }]), /missing/);
    await assert.rejects(save([{ kind: "accessory:kokos", products: [] }]), /No accessory type has the slug "kokos"/);
    const sixWithRepeat = [...ids(list.slice(0, 6)), ...ids(list.slice(0, 1))];
    await assert.rejects(save([{ kind: "coal", products: sixWithRepeat }]), /at most 6/);
    await assert.rejects(save([{ kind: "pipes", products: [] }]));
    await save([{ kind: "accessory:kolbi", products: ids(list.slice(0, 6)) }]);
    const response = await admin("PUT", "/content-manager/single-types/" + COMPANIONS, {
      rules: [{ kind: "tobacco" }, { kind: "tobacco" }],
    });
    assert.equal(response.status, 400);
    assert.match(JSON.stringify(response.body), /each kind only once/);
    const opened = await admin("GET", "/content-manager/single-types/" + COMPANIONS);
    assert.equal(opened.status, 200);
    assert.deepEqual(opened.body.data.rules.map((rule) => rule.kind), ["accessory:kolbi"]);
  });

  test("the list has no REST API", async () => {
    const { accessKey } = await strapi
      .service("admin::api-token")
      .create({ name: "Companion full access", type: "full-access", lifespan: null });
    const headers = { authorization: "Bearer " + accessKey };
    for (const status of ["draft", "published"]) {
      const response = await fetch(url + "/api/companion-products?status=" + status + "&populate=*", { headers });
      assert.equal(response.status, 404);
    }
  });

  test("companions survive their own republication", async () => {
    const source = await createProduct("Кальян Republish", "hookah");
    const a = await createProduct("Republish A");
    const b = await createProduct("Republish B");
    await translate(source, "hookah");
    await translate(a);
    await translate(b);
    await publishRules([["hookah-full", [a, b]]]);
    assert.deepEqual(await names(source), ["Republish A", "Republish B"]);
    assert.deepEqual(await names(source, "ru"), ["Republish A RU", "Republish B RU"]);
    await products().update({ documentId: a.documentId, locale: "uk", data: { numberOf: 5, stockBase: 5 } });
    await products().publish({ documentId: a.documentId, locale: "uk" });
    await products().update({ documentId: a.documentId, locale: "ru", data: { name: "Republish A RU" } });
    await products().publish({ documentId: a.documentId, locale: "ru" });
    await products().update({ documentId: a.documentId, locale: "uk", status: "published", data: { name: "Republish A" } });
    assert.deepEqual(await names(source), ["Republish A", "Republish B"]);
    assert.deepEqual(await names(source, "ru"), ["Republish A RU", "Republish B RU"]);
  });

  test("companions survive being unpublished and published again", async () => {
    const source = await createProduct("Кальян Return", "hookah");
    const a = await createProduct("Return A");
    const b = await createProduct("Return B");
    await publishRules([["hookah-full", [a, b]]]);
    assert.deepEqual(await names(source), ["Return A", "Return B"]);
    await products().unpublish({ documentId: a.documentId, locale: "uk" });
    assert.deepEqual(await names(source), ["Return B"]);
    await products().publish({ documentId: a.documentId, locale: "uk" });
    assert.deepEqual(await names(source), ["Return A", "Return B"]);
  });

  test("the Content Manager saves and publishes picked products in editor order", async () => {
    const source = await createProduct("Кальян Editor", "hookah");
    const a = await createProduct("Editor A");
    const b = await createProduct("Editor B");
    const path = "/content-manager/single-types/" + COMPANIONS;
    const saved = await admin("PUT", path, {
      rules: [{ kind: "hookah-full", products: picks([b.documentId, a.documentId]) }],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const init = (await admin("GET", "/content-manager/init")).body.data;
    const schema = init.contentTypes.find((model) => model.uid === COMPANIONS);
    const components = Object.fromEntries(init.components.map((entry) => [entry.uid, entry]));
    const pick = components["companion.pick"].attributes.targetDocumentId;
    assert.equal(pick.customField, "global::document-picker");
    assert.equal(pick.options.context, "companion");
    const values = transformDocument(schema, components)(saved.body.data);
    const form = handleInvisibleAttributes(values, { schema, components, initialValues: values }).data;
    const published = await admin("POST", path + "/actions/publish", form);
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.deepEqual(await names(source), ["Editor B", "Editor A"]);
    const opened = await admin("GET", path);
    const [rule] = opened.body.data.rules;
    assert.deepEqual(rule.products.map((pick) => pick.targetDocumentId), [b.documentId, a.documentId]);
    const tooMany = await admin("PUT", path, {
      rules: [{ kind: "coal", products: picks(Array(7).fill(a.documentId)) }],
    });
    assert.equal(tooMany.status, 400);
    assert.match(JSON.stringify(tooMany.body), /at most 6/);
  });

  test("the editor names the list and each rule and offers kinds by name", async () => {
    const a = await createProduct("Label A");
    const path = "/content-manager/single-types/" + COMPANIONS;
    const saved = await admin("PUT", path, {
      rules: [
        { kind: "hookah-full", products: picks([a.documentId]) },
        { kind: "accessory:kolbi", products: picks([a.documentId]) },
      ],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const opened = (await admin("GET", path)).body.data;
    assert.equal(opened.title, "Супутні товари");
    assert.deepEqual(
      opened.rules.map((rule) => rule.title),
      ["Кальян (повний комплект)", "Аксесуар: kolbi"]
    );
    const kinds = await admin("GET", "/companions/kinds");
    assert.equal(kinds.status, 200);
    const values = kinds.body.data.map((option) => option.value);
    assert.deepEqual(values.slice(0, 4), ["hookah-full", "hookah-shaft", "tobacco", "coal"]);
    assert.ok(kinds.body.data.some((o) => o.value === "accessory:kolbi" && o.label === "Аксесуар: kolbi"));
    assert.ok(!values.includes("accessory:kokos"));
    const anonymous = await fetch(url + "/companions/kinds");
    assert.equal(anonymous.status, 401);
    const list = (await admin("GET", "/content-manager/content-types/" + COMPANIONS + "/configuration")).body.data;
    assert.equal(list.contentType.settings.mainField, "title");
    assert.equal(list.contentType.metadatas.title.edit.editable, false);
    const rule = list.components["companion.rule"];
    assert.equal(rule.settings.mainField, "title");
    assert.equal(rule.metadatas.kind.edit.label, "Вид товару");
    const init = (await admin("GET", "/content-manager/init")).body.data;
    const component = init.components.find((entry) => entry.uid === "companion.rule");
    assert.equal(component.attributes.kind.customField, "global::companion-kind");
  });

  test("the companion picker finds Swipe mixes and compatibility pickers do not", async () => {
    const swipe = await createProduct("Swipe Picker Mix", "tobacco");
    const tongs = await createProduct("Swipe Picker Tongs");
    const search = async (params) => {
      const response = await admin("GET", "/compatibility/search?kind=products&locale=uk&q=Swipe%20Picker" + params);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.data.results;
    };
    const companionRows = await search("&context=companion");
    assert.deepEqual(companionRows.map((row) => row.documentId).sort(), [swipe.documentId, tongs.documentId].sort());
    for (const row of companionRows) assert.deepEqual(row.routeIssues, [], row.name);
    const compatibilityRows = await search("");
    assert.deepEqual(compatibilityRows.map((row) => row.documentId), [tongs.documentId]);
    assert.deepEqual(compatibilityRows[0].routeIssues, []);
    const selected = (params) =>
      admin("GET", "/compatibility/selected?kind=products&locale=uk&id=" + swipe.documentId + params);
    const card = (await selected("&context=companion")).body.data;
    assert.equal(card?.documentId, swipe.documentId);
    assert.equal(card.name, "Swipe Picker Mix");
    assert.deepEqual(card.routeIssues, []);
    assert.equal((await selected("")).body.data, null);
  });

  test("publishing the list refreshes the storefront once", async () => {
    const a = await createProduct("Refresh A");
    const rules = [{ kind: "coal", products: picks([a.documentId]) }];
    await expectRefresh(0, () => companions.update({ data: { rules } }));
    await expectRefresh(1, () => companions.publish({}));
    await expectRefresh(0, () => companions.update({ data: { rules: [] } }));
    await expectRefresh(0, () => assert.rejects(strapi.db.transaction(async () => {
      await companions.publish({});
      throw Error("undo");
    }), /undo/));
    await expectRefresh(1, () => companions.update({ status: "published", data: { rules } }));
    await expectRefresh(1, () => companions.unpublish({}));
    await expectRefresh(0, () => companions.unpublish({}));
  });

  test("a blacklisted product is never offered, not even as the pick itself", async () => {
    const source = await createProduct("Шахта Blacklist", "hookah");
    const cheap = await createProduct("Hose Cheap", "accessory", 2, { price: 43, purchasePrice: 19 });
    const silicone = await createProduct("Hose Silicone", "accessory", 2, { purchasePrice: 70 });
    const soldOut = await createProduct("Hose Sold", "accessory", 0, { purchasePrice: 90 });
    const rules = [{ kind: "hookah-shaft", products: picks([cheap.documentId]) }];
    const save = (excluded) =>
      companions.update({ status: "published", data: { rules, excluded: picks(excluded.map((p) => p.documentId)) } });
    try {
      await save([]);
      assert.deepEqual(await names(source), ["Hose Cheap"]);
      await expectRefresh(1, () => save([cheap]));
      assert.deepEqual(await names(source), ["Hose Silicone"]);
      await save([cheap, silicone]);
      assert.deepEqual(await names(source), []);
      await companions.update({ data: { excluded: [] } });
      assert.deepEqual(await names(source), [], "a draft does not change the storefront");

      const path = "/content-manager/single-types/" + COMPANIONS;
      const saved = await admin("PUT", path, { rules, excluded: picks([silicone.documentId, soldOut.documentId]) });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      const opened = (await admin("GET", path)).body.data;
      assert.deepEqual(
        opened.excluded.map((pick) => pick.targetDocumentId),
        [silicone.documentId, soldOut.documentId]
      );
      const { contentType } = (await admin("GET", "/content-manager/content-types/" + COMPANIONS + "/configuration")).body.data;
      assert.match(contentType.metadatas.excluded.edit.label, /Чорний список/);
      assert.ok(contentType.layouts.edit.flat().some((field) => field.name === "excluded"));
    } finally {
      await save([]);
      for (const { documentId } of [cheap, silicone, soldOut]) await products().delete({ documentId, locale: "*" });
    }
  });

  test("each pick is replaced by the most profitable product of its kind in stock", async () => {
    const source = await createProduct("Кальян Margin", "hookah");
    const thin = await createProduct("Coal Thin", "coal", 2, { price: 90, purchasePrice: 71 });
    const plain = await createProduct("Coal Plain", "coal");
    const tongs = await createProduct("Tongs Plain");
    const swipe = await createProduct("Swipe Plain", "tobacco");
    const best = await createProduct("Coal Best", "coal", 2, { price: 200, discount: 50, purchasePrice: 40 });
    const second = await createProduct("Coal Second", "coal", 2, { price: 100, purchasePrice: 50 });
    const gone = await createProduct("Coal Gone", "coal", 0, { price: 100, purchasePrice: 10 });
    const fat = await createProduct("Calaud Fat", "accessory", 2, { price: 135, purchasePrice: 47 });
    const third = await createProduct("Coal Third", "coal", 2, { price: 100, purchasePrice: 55 });
    const fourth = await createProduct("Coal Fourth", "coal", 2, { price: 100, purchasePrice: 60 });
    const unroutable = [];
    for (let index = 0; index < 9; index++) {
      unroutable.push(await createProduct("Coal Unroutable " + index, "coal", 2, { price: 100, purchasePrice: 5, brand: null }));
    }
    const priced = [thin, best, second, third, fourth, gone, fat, ...unroutable];
    try {
      await publishRules([["hookah-full", [thin, plain, tongs, swipe]]]);
      assert.deepEqual(await names(source), ["Coal Best", "Coal Second", "Calaud Fat", "Swipe Plain"]);
      for (const row of (await query(source, "uk")).data.companionProducts) {
        assert.equal(JSON.stringify(row).includes("purchasePrice"), false);
      }
      const leaked = await fetch(url + "/graphql", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + token.accessKey },
        body: JSON.stringify({
          query: `query($id: String!) { companionProducts(compositeId: $id, locale: "uk") { purchasePrice } }`,
          variables: { id: source.compositeId },
        }),
      });
      assert.ok((await leaked.json()).errors?.length, "the purchase price is not a queryable field");

      await translate(source, "hookah");
      await translate(thin, "coal");
      await translate(fat);
      await translate(swipe, "tobacco");
      assert.deepEqual(
        await names(source, "ru"),
        ["Coal Thin RU", "Calaud Fat RU", "Swipe Plain RU"],
        "products without the page's locale give their place to the next best, however many there are"
      );

      await products().unpublish({ documentId: plain.documentId, locale: "*" });
      assert.deepEqual(
        await names(source),
        ["Coal Best", "Coal Second", "Calaud Fat", "Swipe Plain"],
        "an unpublished pick still names its kind"
      );

      await publishRules([["coal", [best, tongs]]]);
      assert.deepEqual(
        await names(best),
        ["Coal Second", "Calaud Fat"],
        "a pick that is the page's own product still offers its kind"
      );
      await publishRules([["hookah-full", [gone, tongs]]]);
      const withSoldOut = await postQuery(source, "uk", token.accessKey, (_method, _path, body) =>
        fetch(url + "/graphql", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + token.accessKey },
          body: JSON.stringify({
            ...body,
            query: `query($id: String!, $locale: I18NLocaleCode!) {
              companionProducts(compositeId: $id, locale: $locale, includeSoldOut: true) { name inStock }
            }`,
          }),
        }).then((response) => response.json())
      );
      assert.deepEqual(
        withSoldOut.data.companionProducts,
        [
          { name: "Coal Gone", inStock: false },
          { name: "Coal Best", inStock: true },
          { name: "Calaud Fat", inStock: true },
        ],
        "a replaced sold-out pick is still reported so that its restock refreshes the page"
      );
      await publishRules([["coal", [plain, tongs]]]);
      assert.deepEqual(await names(best), ["Coal Second", "Calaud Fat"], "the source is never its own companion");
    } finally {
      for (const { documentId } of priced) await products().delete({ documentId, locale: "*" });
    }
  });
});
