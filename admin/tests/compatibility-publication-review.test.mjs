import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { loadNativeFormTransforms } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";
import routes from "../src/compatibility/canonical-route.js";

const PRODUCT = "api::product.product";
const SET = "api::compatibility-set.compatibility-set";
const collection = "/content-manager/collection-types/";
const setPath = collection + SET + "/";
const { transformDocument, handleInvisibleAttributes } = loadNativeFormTransforms();
const versions = (snapshots) => Object.fromEntries(snapshots.map((row) => [row.documentId, row.version]));

test("route diagnostics reject unusable address segments and accept the 200-character limit", () => {
  const valid = { name: "Plate", compositeId: "104-plate", category: { name: "accessory" }, brand: { slug: "maker" }, type: { slugType: "tray" } };
  for (const value of ["tray/holder", "tray\\holder", ".", "..", "tray\u001f", "tray\u007f", "a".repeat(201)]) {
    for (const [field, update] of [["compositeId", value], ["brand", { slug: value }], ["type", { slugType: value }]]) {
      const row = { ...valid, [field]: update };
      assert.equal(routes.canonicalRouteProblem(row, row)?.field, field);
    }
  }
  const atLimit = { ...valid, type: { slugType: "a".repeat(200) } };
  assert.equal(routes.canonicalRouteProblem(atLimit, atLimit), null);
  const hookah = { ...valid, category: { name: "hookah" }, type: { slugType: "unused/type" } };
  assert.equal(routes.canonicalRouteProblem(hookah, hookah), null);
});

describe("reviewing compatible parts before publication", { skip: SKIP_REASON }, () => {
  let strapi, stop, admin, url, restricted, category, brand, image, part, schema, components, token;
  const products = () => strapi.documents(PRODUCT);
  const sets = () => strapi.documents(SET);
  const productData = (name) => ({
    name, category, brand, previewImage: image.id, product: [{ __component: "products.hookah" }],
  });
  const createProduct = (name) => products().create({ status: "published", locale: "uk", data: productData(name) });
  const translate = (row) => products().update({
    documentId: row.documentId, status: "published", locale: "ru",
    data: { ...productData(row.name + " RU"), slug: row.slug + "-ru" },
  });
  const createSet = (name) => sets().create({
    status: "published",
    data: { name, items: [{ targetDocumentId: part.documentId, fitUk: "32 mm", fitRu: "32 mm", verificationNote: "Bench fit" }] },
  });
  const assign = (owner, set, status = "published") => products().update({
    documentId: owner.documentId, locale: "uk", status, data: { compatibilitySetRef: set?.documentId ?? null },
  });
  const snapshots = async (documentIds, api = admin) => {
    const result = await api("POST", "/compatibility/usage", { documentIds });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.data;
  };
  const draftForm = async (documentId) => {
    const response = await admin("GET", setPath + documentId);
    const values = transformDocument(schema, components)(response.body.data);
    return handleInvisibleAttributes(values, { schema, components, initialValues: values }).data;
  };
  function conflict(response) {
    assert.equal(response.status, 409, JSON.stringify(response.body));
    assert.equal(response.body.error.details.code, "COMPATIBILITY_OWNERS_CHANGED");
    return response.body.error.details.snapshots;
  }

  before(async () => {
    ({ strapi, stop, url } = await startStrapi({ name: "owner_review", listen: true, seedLocalesBeforeBootstrap: true }));
    admin = await adminClient(strapi, url);
    const init = (await admin("GET", "/content-manager/init")).body.data;
    schema = init.contentTypes.find((model) => model.uid === SET);
    components = Object.fromEntries(init.components.map((entry) => [entry.uid, entry]));
    category = (await strapi.documents("api::category.category").create({ status: "published", data: { name: "hookah" } })).documentId;
    brand = (await strapi.documents("api::brand.brand").create({ status: "published", data: { name: "Bench", slug: "bench" } })).documentId;
    image = await createTestImage(strapi);
    part = await createProduct("Test mount");
    await translate(part);
    token = (await strapi.service("admin::api-token").create({ name: "Publication reader", type: "read-only", lifespan: null })).accessKey;
    const roles = strapi.service("admin::role");
    const role = await roles.create({ name: "Limited publication reviewer" });
    const grants = await strapi.db.query("admin::permission").findMany({
      where: {
        role: (await roles.getSuperAdmin()).id,
        $or: [
          { subject: { $in: [SET, PRODUCT] }, action: "plugin::content-manager.explorer.read" },
          { subject: SET, action: "plugin::content-manager.explorer.publish" },
        ],
      },
    });
    await roles.assignPermissions(role.id, grants.map(({ action, subject, properties, conditions }) => ({
      action, subject, conditions, properties: subject === SET ? properties : { ...properties, fields: ["name"], locales: ["ru"] },
    })));
    restricted = await adminClient(strapi, url, { role: role.id });
  });
  after(async () => { await stop?.(); });

  test("native Publish reviews a changed membership, preserves the draft and accepts the same form after review", async () => {
    const set = await createSet("Reviewed set");
    const one = await createProduct("First owner");
    const two = await createProduct("Second owner");
    await translate(one);
    await assign(one, set);
    await assign(two, set, "draft");
    const ids = [set.documentId];
    const open = await snapshots(ids);
    assert.deepEqual(open[0].owners.map((owner) => owner.documentId), [one.documentId]);
    const form = { ...await draftForm(set.documentId), name: "Edited before review" };
    const publish = (review) => admin("POST", setPath + set.documentId + "/actions/publish", {
      ...form, compatibilityOwnerVersions: versions(review),
    });
    await products().publish({ documentId: two.documentId, locale: "uk" });
    const changed = conflict(await publish(open));
    assert.deepEqual(changed[0].owners.map((row) => row.name).sort(), ["First owner", "Second owner"]);
    for (const status of ["draft", "published"]) {
      assert.equal((await sets().findOne({ documentId: set.documentId, status })).name, "Reviewed set");
    }
    await assign(one, null);
    const latest = conflict(await publish(changed));
    assert.deepEqual(latest[0].owners.map((row) => row.documentId), [two.documentId]);
    const result = await publish(latest);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.data.name, form.name);
    assert.deepEqual((await snapshots(ids, restricted))[0].owners, []);
  });

  test("a change in one bulk entry returns the selected visible lists and keeps the entire batch unpublished", async () => {
    const first = await createSet("Batch one");
    const second = await createSet("Batch two");
    for (const row of [first, second]) await sets().update({ documentId: row.documentId, data: { name: row.name + " updated" } });
    const documentIds = [first.documentId, second.documentId];
    const seen = await snapshots(documentIds);
    const preview = await admin("POST", setPath + "actions/bulkFindForValidation", { documentIds });
    assert.equal(preview.status, 200);
    const revisions = preview.body.results.map(({ documentId, updatedAt }) => ({ documentId, updatedAt }));
    const publish = (review) => admin("POST", setPath + "actions/bulkPublish", {
      documentIds, compatibilityDraftVersions: revisions, compatibilityOwnerVersions: versions(review),
    });
    const added = await createProduct("New batch owner");
    await assign(added, second);
    const current = conflict(await publish(seen));
    assert.equal(current.length, 2);
    assert.deepEqual(current.find((row) => row.documentId === second.documentId).owners.map((row) => row.name), [added.name]);
    for (const row of [first, second]) assert.equal((await sets().findOne({ documentId: row.documentId, status: "published" })).name, row.name);
    const result = await publish(current);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.count, 2);
  });

  test("an owner replacement with the same count requires review only from editors who can see it", async () => {
    const set = await createSet("Scoped review");
    const one = await createProduct("Outgoing owner");
    const two = await createProduct("Incoming owner");
    await translate(one);
    await translate(two);
    await assign(one, set);
    const ids = [set.documentId];
    const previous = await snapshots(ids);
    const hidden = await snapshots(ids, restricted);
    assert.deepEqual(hidden[0].owners, []);
    await assign(one, null);
    await assign(two, set);
    const path = setPath + set.documentId + "/actions/publish";
    const current = conflict(await admin("POST", path, { compatibilityOwnerVersions: versions(previous) }));
    assert.deepEqual(current[0].owners.map((row) => row.documentId), [two.documentId]);
    const result = await restricted("POST", path, { compatibilityOwnerVersions: versions(hidden) });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(await snapshots(ids, restricted), hidden);
  });

  test("removing a published owner waits for a set publication that has checked its list", async () => {
    const set = await createSet("Concurrent review");
    const owner = await createProduct("Concurrent owner");
    await assign(owner, set);
    const reviewed = await snapshots([set.documentId]);
    const checked = Promise.withResolvers();
    const release = Promise.withResolvers();
    const removeHook = strapi.documents.use(async (ctx, next) => {
      if (ctx.uid === SET && ctx.action === "publish" && ctx.params.documentId === set.documentId) {
        checked.resolve();
        await release.promise;
      }
      return next();
    });
    const publishing = admin("POST", setPath + set.documentId + "/actions/publish", {
      compatibilityOwnerVersions: versions(reviewed),
    });
    let removal, waiting;
    try {
      await Promise.race([checked.promise, publishing.then((reply) => assert.fail(JSON.stringify(reply)))]);
      removal = admin("POST", collection + PRODUCT + "/" + owner.documentId + "/actions/unpublish?locale=uk", {});
      const deadline = Date.now() + 5000;
      do {
        const { rows } = await strapi.db.connection.raw(
          "select 1 from pg_locks where database = (select oid from pg_database where datname = current_database()) " +
          "and locktype = 'advisory' and classid = 815200402 and objid = hashtext(?)::oid and not granted",
          [set.documentId]
        );
        waiting = rows.length > 0;
        if (!waiting) await new Promise((done) => setTimeout(done, 10));
      } while (!waiting && Date.now() < deadline);
    } finally {
      release.resolve();
      removeHook();
      assert.equal((await publishing).status, 200);
      if (removal) assert.equal((await removal).status, 200);
    }
    assert.ok(waiting, "owner removal waited for the reviewed set");
    assert.deepEqual((await snapshots([set.documentId]))[0].owners, []);
  });

  test("the selector and search explain each readable published route using the storefront's canonical criteria", async () => {
    const owner = await createProduct("Route source");
    await translate(owner);
    await assign(owner, await createSet("Route selection"));
    const details = async (api = admin) => (await api("GET", "/compatibility/selected?kind=products&id=" + part.documentId)).body.data;
    const onSite = async (locale) => {
      const response = await fetch(url + "/graphql", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + token },
        body: JSON.stringify({
          query: "query($id: String!, $locale: I18NLocaleCode!) { compatibleParts(compositeId: $id, locale: $locale) { compositeId } }",
          variables: { id: owner.compositeId, locale },
        }),
      });
      const result = await response.json();
      assert.equal(result.errors, undefined);
      return result.data.compatibleParts.map((row) => row.compositeId);
    };
    assert.deepEqual((await details()).routeIssues, []);
    assert.deepEqual((await details(restricted)).routeIssues, []);
    assert.deepEqual(await onSite("ru"), [part.compositeId]);
    await products().update({ documentId: part.documentId, locale: "ru", status: "published", data: { brand: null } });
    const broken = await details();
    assert.equal(broken.status, "published");
    assert.deepEqual(broken.routeIssues, [{ locale: "ru", reason: "noRouteBrand" }]);
    assert.deepEqual((await details(restricted)).routeIssues, [{ locale: "ru", reason: "routeUnavailable" }]);
    const search = await admin("GET", "/compatibility/search?kind=products&q=" + part.odId);
    assert.deepEqual(search.body.data.results[0].routeIssues, broken.routeIssues);
    assert.deepEqual(await onSite("uk"), [part.compositeId]);
    assert.deepEqual(await onSite("ru"), []);
    await products().update({ documentId: part.documentId, locale: "ru", status: "published", data: { brand } });
    assert.deepEqual((await details()).routeIssues, []);
    assert.deepEqual(await onSite("ru"), [part.compositeId]);
    const accessory = await strapi.documents("api::category.category").create({ status: "published", data: { name: "accessory" } });
    const types = strapi.documents("api::type.type");
    const type = await types.create({ status: "published", locale: "uk", data: { name: "Tray", slugType: "tray" } });
    await types.update({ documentId: type.documentId, status: "published", locale: "ru", data: { name: "Tray RU", slugType: "tray" } });
    const locales = ["uk", "ru"];
    const typePath = collection + "api::type.type/" + type.documentId + "/actions/publish?locale=";
    for (const locale of locales) {
      await products().update({ documentId: part.documentId, locale, status: "published", data: { category: accessory.documentId, type: type.documentId } });
    }
    assert.deepEqual((await details()).routeIssues, []);
    for (const locale of locales) {
      const saved = await admin("POST", typePath + locale, { slugType: "tray/holder" });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
    }
    const issues = locales.map(locale => ({ locale, reason: "invalidRouteType" }));
    assert.deepEqual((await details()).routeIssues, issues);
    assert.deepEqual((await details(restricted)).routeIssues, [{ locale: "ru", reason: "routeUnavailable" }]);
    assert.deepEqual((await admin("GET", "/compatibility/search?kind=products&q=" + part.odId)).body.data.results[0].routeIssues, issues);
    for (const locale of locales) assert.deepEqual(await onSite(locale), []);
    for (const locale of locales) assert.equal((await admin("POST", typePath + locale, { slugType: "tray" })).status, 200);
    assert.deepEqual((await details()).routeIssues, []);
    for (const locale of locales) assert.deepEqual(await onSite(locale), [part.compositeId]);
    for (const slugType of ["tray#2", "tray?finish=1", "tray-50%"]) {
      for (const locale of locales) assert.equal((await admin("POST", typePath + locale, { slugType })).status, 200);
      assert.deepEqual((await details()).routeIssues, issues, slugType);
      for (const locale of locales) assert.deepEqual(await onSite(locale), [], slugType);
    }
    for (const locale of locales) assert.equal((await admin("POST", typePath + locale, { slugType: "tray" })).status, 200);
    await products().unpublish({ documentId: part.documentId, locale: "uk" });
    assert.deepEqual((await details()).routeIssues, [{ locale: "ru", reason: "noUkPublication" }]);
    assert.deepEqual(await onSite("ru"), []);
  });
});
