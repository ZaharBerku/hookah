import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DRAFT_VERSION, BULK_VERSIONS, INHERITED_ASSIGNMENT_VERSION, bulkVersions, discardVersion, getDraftVersionToRestore } from "../src/compatibility/draft-version.mjs";
import { loadNativeFormTransforms } from "./support/admin-form.mjs";
import { adminClient, createTestImage, SKIP_REASON, startStrapi, TEST_PG_URL } from "./support/strapi.mjs";
import { createOrderFixtures } from "./order-fixtures.mjs";

const PRODUCT = "api::product.product";
const SET = "api::compatibility-set.compatibility-set";
const collection = "/content-manager/collection-types/";
const { transformDocument, handleInvisibleAttributes } = loadNativeFormTransforms();

describe("Content Manager compatibility form revisions", { skip: SKIP_REASON }, () => {
  let strapi, stop, admin, components, schemas, product, set;

  async function open(model, documentId, query = "") {
    const response = await admin("GET", collection + model + "/" + documentId + query);
    assert.equal(response.status, 200);
    const schema = schemas.find((entry) => entry.uid === model);
    const values = transformDocument(schema, components)(response.body.data);
    return handleInvisibleAttributes(values, { schema, components, initialValues: values }).data;
  }

  before(async () => {
    const connection = new URL(TEST_PG_URL);
    connection.searchParams.set("options", "-c lock_timeout=700ms");
    const server = await startStrapi({ name: "editor_form", listen: true, seedLocalesBeforeBootstrap: true, serverUrl: connection.href });
    ({ strapi, stop } = server);
    admin = await adminClient(strapi, server.url);
    const init = (await admin("GET", "/content-manager/init")).body.data;
    schemas = init.contentTypes;
    components = Object.fromEntries(init.components.map((entry) => [entry.uid, entry]));
    const category = await strapi.documents("api::category.category").create({
      status: "published",
      data: { name: "accessory" },
    });
    const image = await createTestImage(strapi);
    product = await strapi.documents(PRODUCT).create({
      locale: "uk",
      status: "published",
      data: {
        name: "Related part",
        descriptions: "Original target notes",
        category: category.documentId,
        previewImage: image.id,
        numberOf: 2,
        product: [{ __component: "products.accessory" }],
      },
    });
    await strapi.documents(PRODUCT).update({
      documentId: product.documentId,
      locale: "ru",
      status: "published",
      data: {
        name: "Translated part",
        slug: "translated-part",
        descriptions: "Notes from translation",
        category: category.documentId,
        product: [{ __component: "products.accessory" }],
      },
    });
    set = await strapi.documents(SET).create({
      data: {
        name: "Mount",
        items: [{
          targetDocumentId: product.documentId,
          fitUk: "32 mm",
          fitRu: "32 mm",
          verificationNote: "Bench fit",
        }],
      },
    });
  });
  after(async () => {
    await stop?.();
  });

  test("the revision belongs to the draft form alone", async () => {
    const field = "compatibilityDraftVersion";
    const draft = await open(PRODUCT, product.documentId, "?locale=uk");
    const published = await open(PRODUCT, product.documentId, "?locale=uk&status=published");
    assert.ok(draft[field].updatedAt);
    assert.equal(published[field], undefined);
    assert.equal(strapi.contentType(PRODUCT).attributes[field], undefined);
    assert.equal(strapi.contentType(SET).attributes[field], undefined);
    for (const model of [PRODUCT, SET]) {
      const layout = await admin("GET", "/content-manager/content-types/" + model + "/configuration");
      assert.equal(layout.status, 200);
      assert.equal(layout.body.data.contentType.metadatas[field], undefined);
    }
  });

  test("a related product form submits the revision it opened on Save", async () => {
    const query = "?locale=uk";
    const related = await open(PRODUCT, product.documentId, query);
    const path = collection + PRODUCT + "/" + product.documentId + query;
    assert.equal((await admin("PUT", path, { name: "Newer title" })).status, 200);
    const result = await admin("PUT", path, { ...related, name: "Title from the related entry" });
    assert.equal(result.status, 409);
    assert.equal((await open(PRODUCT, product.documentId, query)).name, "Newer title");
  });

  test("an untouched set form submits its reviewed revision when publishing", async () => {
    const untouched = await open(SET, set.documentId);
    const path = collection + SET + "/" + set.documentId;
    assert.equal((await admin("PUT", path, { name: "Revised mount" })).status, 200);
    assert.equal((await admin("POST", path + "/actions/publish", untouched)).status, 409);
    const latest = await open(SET, set.documentId);
    const published = await admin("POST", path + "/actions/publish", latest);
    assert.equal(published.status, 200);
    assert.equal(published.body.data.name, "Revised mount");
  });

  test("bulk publication checks every draft from the native validation dialog before publishing any", async () => {
    const data = { items: [{
      targetDocumentId: product.documentId, fitUk: "32 mm", fitRu: "32 mm", verificationNote: "Measured",
    }] };
    const first = await strapi.documents(SET).create({ data: { ...data, name: "First mount" } });
    const second = await strapi.documents(SET).create({ data: { ...data, name: "Second mount" } });
    const documentIds = [first.documentId, second.documentId];
    const actions = collection + SET + "/actions/";
    const preview = async () => {
      const response = await admin("POST", actions + "bulkFindForValidation", { documentIds });
      assert.equal(response.status, 200);
      const preview = { model: SET, rows: response.body.results };
      return bulkVersions({ model: SET, documentIds }, [], [preview])[BULK_VERSIONS];
    };
    const publish = (versions) => admin("POST", actions + "bulkPublish", {
      documentIds, compatibilityDraftVersions: versions,
    });
    const reviewed = await preview();
    assert.equal((await publish(undefined)).status, 409);
    await strapi.documents(SET).update({ documentId: second.documentId, data: { name: "New mount" } });
    assert.equal((await publish(reviewed)).status, 409);
    assert.equal((await publish(reviewed.slice(0, 1))).status, 409);
    assert.equal(await strapi.documents(SET).count({ status: "published", filters: { documentId: { $in: documentIds } } }), 0);
    assert.equal((await publish(await preview())).body.count, 2);
  });

  test("bulk locale publication reviews every selected translation of the same product", async () => {
    const products = strapi.documents(PRODUCT);
    const { documentId } = await products.clone({ documentId: product.documentId, locale: "*" });
    const locales = ["uk", "ru"];
    for (const locale of locales) {
      await products.update({ documentId, locale, data: { slug: "locale-review-" + locale } });
    }
    const path = collection + PRODUCT;
    const options = { model: PRODUCT, documentIds: [documentId], params: { locale: locales } };
    const review = async () => {
      const { body } = await admin("GET", path + "/" + documentId + "?locale=uk");
      return bulkVersions(options, [{
        model: PRODUCT, document: body.data, opened: body.data[DRAFT_VERSION], locales: body.meta.availableLocales,
      }], []);
    };
    const publish = versions => admin("POST", path + "/actions/bulkPublish", {
      documentIds: [documentId], locale: locales, ...versions,
    });
    const opened = await review();
    assert.deepEqual(opened[BULK_VERSIONS].map(row => row.locale).sort(), ["ru", "uk"]);
    await products.update({ documentId, locale: "ru", data: { descriptions: "Another translation" } });
    assert.equal((await publish(opened)).status, 409);
    assert.equal(await products.findOne({ documentId, locale: "uk", status: "published" }), null);
    assert.equal((await publish(await review())).status, 200);
    assert.equal((await products.findOne({ documentId, locale: "ru", status: "published" })).descriptions, "Another translation");
  });

  test("bulk publication reports a busy product held by an order and can be retried", async () => {
    const fixtures = createOrderFixtures(strapi);
    const part = await fixtures.createProduct({ name: "Reserved part", stock: 3 });
    const second = await fixtures.createProduct({ name: "Other part" });
    const documentIds = [part.documentId, second.documentId];
    const path = collection + PRODUCT + "/actions/";
    const selection = { documentIds, locale: "uk" };
    const preview = await admin("POST", path + "bulkFindForValidation", selection);
    assert.equal(preview.status, 200);
    const form = { ...selection, ...bulkVersions({ model: PRODUCT, ...selection }, [], [{ model: PRODUCT, rows: preview.body.results }]) };
    const locked = Promise.withResolvers();
    const release = Promise.withResolvers();
    const order = strapi.db.transaction(async () => {
      await fixtures.createOrder([{ compositeId: part.compositeId, quantity: 1 }]);
      locked.resolve();
      await release.promise;
    });
    try {
      await Promise.race([locked.promise, order]);
      const result = await admin("POST", path + "bulkPublish", form);
      assert.equal(result.status, 400);
      assert.equal(result.body.error.details.code, "STOCK_BUSY");
    } finally {
      release.resolve();
      await order;
    }
    const retry = await admin("POST", path + "bulkPublish", form);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.count, 2);
    for (const status of ["draft", "published"]) {
      assert.equal((await strapi.documents(PRODUCT).findOne({ documentId: part.documentId, locale: "uk", status })).numberOf, 2);
    }
  });

  test("stock merging preserves a concurrent relation change with the same relation count", async () => {
    const products = strapi.documents(PRODUCT);
    const { documentId } = await products.clone({ documentId: product.documentId, locale: "uk" });
    const path = collection + PRODUCT + "/" + documentId + "?locale=uk";
    const opened = await open(PRODUCT, documentId, "?locale=uk");
    const category = await strapi.documents("api::category.category").create({ status: "published", data: { name: "hookah" } });
    await products.update({ documentId, locale: "uk", data: { category: category.documentId, numberOf: 5, stockBase: 2 } });
    assert.equal((await admin("PUT", path, { ...opened, descriptions: "Unreviewed edit" })).status, 409);
    const current = await products.findOne({ documentId, locale: "uk", populate: ["category"] });
    assert.equal(current.category.documentId, category.documentId);
    assert.equal(current.numberOf, 5);
    assert.notEqual(current.descriptions, "Unreviewed edit");
  });

  test("a combined publication in a sibling locale expires an open product form", async () => {
    const owner = await strapi.documents(PRODUCT).clone({ documentId: product.documentId, locale: "*" });
    const { documentId } = owner;
    const other = await strapi.documents(SET).create({ data: { name: "Second assignment" } });
    const original = await strapi.documents(SET).create({ data: { name: "First assignment" } });
    const products = strapi.documents(PRODUCT);
    await products.update({ documentId, locale: "uk", data: { compatibilitySetRef: original.documentId } });
    for (const locale of ["uk", "ru"]) {
      await products.update({ documentId, locale, data: { slug: "sibling-test-" + locale } });
    }
    await products.publish({ documentId, locale: "*" });
    const path = collection + PRODUCT + "/" + documentId;
    const opened = await open(PRODUCT, documentId, "?locale=uk");
    await products.update({ documentId, locale: "ru", status: "published", data: { compatibilitySetRef: other.documentId } });
    const stale = await admin("POST", path + "/actions/publish?locale=uk", opened);
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    for (const locale of ["uk", "ru"]) {
      for (const status of ["draft", "published"]) {
        const row = await products.findOne({ documentId, locale, status });
        assert.equal(row.compatibilitySetRef, other.documentId);
        assert.equal(row.name, owner.entries.find(entry => entry.locale === locale).name);
      }
    }
  });

  test("discard and unpublish with replacement reject the draft that preceded another editor's save", async () => {
    const { documentId } = product;
    const path = collection + PRODUCT + "/" + documentId;
    for (const action of ["discard", "unpublish"]) {
      const revised = await admin("PUT", path + "?locale=uk", { descriptions: "My change" });
      const old = revised.body.data[DRAFT_VERSION];
      assert.equal((await admin("PUT", path + "?locale=uk", { descriptions: "Newer change" })).status, 200);
      const discard = (version) => admin("POST", path + "/actions/" + action + "?locale=uk", {
        ...(action === "unpublish" && { discardDraft: true }),
        ...discardVersion({ model: PRODUCT, documentId, params: { locale: "uk" } }, [
          { model: PRODUCT, document: revised.body.data, opened: version },
        ]),
      });
      assert.equal((await discard(undefined)).status, 409);
      assert.equal((await discard(old)).status, 409);
      assert.equal((await open(PRODUCT, documentId, "?locale=uk")).descriptions, "Newer change");
      assert.ok((await open(PRODUCT, documentId, "?locale=uk&status=published")).name);
      if (action === "discard") {
        const fresh = await open(PRODUCT, documentId, "?locale=uk");
        assert.equal((await discard(fresh[DRAFT_VERSION])).status, 200);
      }
    }
  });

  test("two Fill forms for the first translation can save or publish it once", async () => {
    const { documentId } = await strapi.documents(PRODUCT).clone({ documentId: product.documentId, locale: "ru" });
    const path = collection + PRODUCT + "/" + documentId;
    const initial = await admin("GET", path + "?locale=uk");
    assert.equal(initial.status, 200);
    assert.equal(initial.body.data.id, undefined);
    const schema = schemas.find((entry) => entry.uid === PRODUCT);
    const initialValues = { [DRAFT_VERSION]: schema.attributes[DRAFT_VERSION].default };
    const query = new URLSearchParams({ documentId, collectionType: "collection-types", sourceLocale: "ru", targetLocale: "uk" });
    const filled = await admin("GET", "/i18n/content-manager/get-fill-from-locale/" + PRODUCT + "?" + query);
    assert.equal(filled.status, 200);
    const version = getDraftVersionToRestore({ initialValues, values: filled.body.data });
    const form = { ...filled.body.data, [DRAFT_VERSION]: version };
    const saved = await admin("PUT", path + "?locale=uk", { ...form, name: "First translator", slug: "first-translator" });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const stale = await admin("POST", path + "/actions/publish?locale=uk", { ...form, name: "Second translator", slug: "second-translator" });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal((await strapi.documents(PRODUCT).findOne({ documentId, locale: "uk" })).name, "First translator");
    assert.equal(await strapi.documents(PRODUCT).findOne({ documentId, locale: "uk", status: "published" }), null);
    assert.equal((await strapi.documents(PRODUCT).findOne({ documentId, locale: "ru" })).name, "Translated part");
  });

  test("an editor creating the first secondary locale keeps the opened revision with shared fields locked", async () => {
    const schema = schemas.find(entry => entry.uid === PRODUCT);
    const products = strapi.documents(PRODUCT);
    const { documentId } = await products.clone({ documentId: product.documentId, locale: "uk", data: { slug: "shared-field-lock-source" } });
    const path = collection + PRODUCT + "/" + documentId;
    const initial = await admin("GET", path + "?locale=ru");
    assert.equal(initial.body.meta.defaultLocale, "uk");
    assert.equal(initial.body.data.id, undefined);
    const initialValues = { [DRAFT_VERSION]: schema.attributes[DRAFT_VERSION].default };
    const query = new URLSearchParams({ documentId, collectionType: "collection-types", sourceLocale: "uk", targetLocale: "ru" });
    const fill = await admin("GET", "/i18n/content-manager/get-fill-from-locale/" + PRODUCT + "?" + query);
    assert.equal(fill.status, 200);
    const values = { ...fill.body.data, [DRAFT_VERSION]: getDraftVersionToRestore({ initialValues, values: fill.body.data }) };
    const localized = Object.entries(values).filter(([name]) => {
      const attr = schema.attributes[name];
      return attr?.pluginOptions?.i18n?.localized === true || ["uid", "relation"].includes(attr?.type);
    });
    const locked = Object.fromEntries(localized);
    const first = await admin("PUT", path + "?locale=ru", { ...locked, name: "First RU title", slug: "locked-translation" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const stale = await admin("POST", path + "/actions/publish?locale=ru", { ...locked, name: "Second RU title", slug: "locked-translation" });
    assert.equal(stale.status, 409);
    assert.equal((await products.findOne({ documentId, locale: "ru" })).name, "First RU title");
    assert.equal(await products.findOne({ documentId, locale: "ru", status: "published" }), null);
    assert.equal(schema.attributes[DRAFT_VERSION].pluginOptions.i18n.localized, true);
  });

  test("a first translation cannot restore the assignment that changed after opening its form", async () => {
    const products = strapi.documents(PRODUCT);
    const other = await strapi.documents(SET).create({ data: { name: "New shared mount" } });
    const schema = schemas.find(entry => entry.uid === PRODUCT);
    for (const source of ["ru", "uk"]) {
      const target = source === "ru" ? "uk" : "ru";
      const { documentId } = await products.clone({
        documentId: product.documentId, locale: source, data: { slug: "assignment-source-" + source },
      });
      const path = collection + PRODUCT + "/" + documentId;
      const assign = (ref) => products.update({ documentId, locale: source, status: "published", data: { compatibilitySetRef: ref } });
      const translatedForm = async (changes = {}) => {
        const opened = await admin("GET", path + "?locale=" + target);
        assert.equal(opened.status, 200);
        assert.equal(opened.body.data.id, undefined);
        const sibling = opened.body.meta.availableLocales[0];
        const initialValues = { [DRAFT_VERSION]: schema.attributes[DRAFT_VERSION].default };
        for (const [name, attr] of Object.entries(schema.attributes)) {
          if (!attr.pluginOptions?.i18n?.localized && attr.type !== "relation" && name in sibling) initialValues[name] = sibling[name];
        }
        const query = new URLSearchParams({ documentId, collectionType: "collection-types", sourceLocale: source, targetLocale: target });
        const fill = await admin("GET", "/i18n/content-manager/get-fill-from-locale/" + PRODUCT + "?" + query);
        assert.equal(fill.status, 200);
        const values = { ...initialValues, ...fill.body.data, ...changes };
        return { ...values, name: "First translation", slug: "translated-" + documentId, [DRAFT_VERSION]: getDraftVersionToRestore({ initialValues, values }) ?? values[DRAFT_VERSION] };
      };
      await assign(set.documentId);
      const old = await translatedForm();
      assert.equal(old.compatibilitySetRef, set.documentId);
      const unlocked = await translatedForm({ compatibilitySetRef: null });
      delete unlocked[INHERITED_ASSIGNMENT_VERSION];
      await assign(other.documentId);
      const submit = (form) => source === "ru"
        ? admin("PUT", path + "?locale=" + target, form)
        : admin("POST", path + "/actions/publish?locale=" + target, form);
      assert.equal((await submit(old)).status, 409);
      assert.equal((await submit(unlocked)).status, 409);
      assert.equal(await products.findOne({ documentId, locale: target }), null);
      for (const status of ["draft", "published"]) {
        assert.equal((await products.findOne({ documentId, locale: source, status })).compatibilitySetRef, other.documentId);
      }
      const fresh = await translatedForm();
      assert.equal(fresh.compatibilitySetRef, other.documentId);
      const choice = source === "ru" ? null : set.documentId;
      const saved = await submit(await translatedForm({ compatibilitySetRef: choice }));
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      for (const locale of [source, target]) {
        assert.equal((await products.findOne({ documentId, locale })).compatibilitySetRef, choice);
      }
    }
  });

  test("filling from another locale keeps the opened target revision through Publish", async () => {
    const path = collection + PRODUCT + "/" + product.documentId;
    const query = new URLSearchParams({
      documentId: product.documentId,
      collectionType: "collection-types",
      sourceLocale: "ru",
      targetLocale: "uk",
    });
    const initialValues = await open(PRODUCT, product.documentId, "?locale=uk");
    const filled = await admin("GET", "/i18n/content-manager/get-fill-from-locale/" + PRODUCT + "?" + query);
    assert.equal(filled.status, 200);
    const values = filled.body.data;
    assert.equal(values.descriptions, "Notes from translation");
    assert.equal(getDraftVersionToRestore({ initialValues: {}, values }), undefined);
    const publish = (initialValues) => admin("POST", path + "/actions/publish", {
      locale: "uk",
      descriptions: values.descriptions,
      [DRAFT_VERSION]: getDraftVersionToRestore({ initialValues, values }) ?? values[DRAFT_VERSION],
    });
    assert.equal((await admin("PUT", path + "?locale=uk", { descriptions: "Newer target notes" })).status, 200);
    assert.equal((await publish(initialValues)).status, 409);
    const current = await open(PRODUCT, product.documentId, "?locale=uk");
    assert.equal(current.descriptions, "Newer target notes");
    const live = await open(PRODUCT, product.documentId, "?locale=uk&status=published");
    assert.equal(live.descriptions, "Original target notes");
    const published = await publish(current);
    assert.equal(published.status, 200);
    assert.equal(published.body.data.descriptions, values.descriptions);
  });
});
