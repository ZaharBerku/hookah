import { createServer } from "node:http";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { loadNativeFormTransforms } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";
import { createRequire } from "node:module";

const { versionImageUrl } = createRequire(import.meta.url)("../src/media/image-version.js");

const PRODUCT = "api::product.product";
const SET = "api::compatibility-set.compatibility-set";
const cm = "/content-manager/collection-types/";
const item = (product) => ({
  targetDocumentId: product.documentId,
  fitUk: "32 mm",
  fitRu: "32 mm",
  verificationNote: "Bench fit",
});

describe("compatible parts on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, admin, url, image, sink;
  let refreshes = 0;
  const expectRefresh = async (count, operation) => {
    await strapi.db.settleTransactionHooks();
    const previous = refreshes;
    const result = await operation();
    await strapi.db.settleTransactionHooks();
    assert.equal(refreshes - previous, count);
    return result;
  };
  const categories = {};
  const products = () => strapi.documents(PRODUCT);
  const sets = () => strapi.documents(SET);
  const createProduct = (name, category = "accessory", stock = 2) =>
    products().create({
      status: "published",
      locale: "uk",
      data: {
        name,
        category: categories[category],
        numberOf: stock,
        previewImage: image.id,
        product: [{ __component: "products." + category }],
      },
    });
  const translate = (p, category = "hookah") =>
    products().update({
      documentId: p.documentId,
      locale: "ru",
      status: "published",
      data: {
        name: p.name + " RU",
        slug: p.slug + "-ru",
        category: categories[category],
        product: [{ __component: "products." + category }],
      },
    });
  const assign = (p, set) =>
    products().update({
      documentId: p.documentId,
      locale: "uk",
      data: { compatibilitySetRef: set?.documentId ?? null },
    });
  const read = async (p, locale = "uk") => {
    const { readPublishedParts } = await import("../src/compatibility/read.js");
    return readPublishedParts(strapi, p.documentId, locale);
  };
  const names = async (p, locale) => (await read(p, locale)).map(({ target }) => target.name);
  const storefrontQuery = async (owner, locale, selection, key) => {
    const response = await fetch(url + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key && { authorization: "Bearer " + key }) },
      body: JSON.stringify({
        query: `query($id: String!, $locale: I18NLocaleCode!) {
          compatibleParts(compositeId: $id, locale: $locale) { ${selection} }
        }`,
        variables: { id: owner.compositeId, locale },
      }),
    });
    return response.json();
  };
  before(async () => {
    sink = createServer((_request, response) => {
      refreshes++;
      response.writeHead(200).end("{}");
    });
    await new Promise(resolve => sink.listen(0, "127.0.0.1", resolve));
    ({ strapi, stop, url } = await startStrapi({ name: "compatible_parts", seedLocalesBeforeBootstrap: true, listen: true, env: { MCP_ENABLED: "true", STOREFRONT_REVALIDATE_URL: `http://127.0.0.1:${sink.address().port}`, STOREFRONT_REVALIDATE_SECRET: "fixture" } }));
    admin = await adminClient(strapi, url);
    image = await createTestImage(strapi);
    for (const name of ["accessory", "hookah", "coal", "tobacco"]) {
      categories[name] = (
        await strapi.documents("api::category.category").create({ status: "published", data: { name } })
      ).documentId;
    }
  });
  after(async () => {
    await stop?.();
    await new Promise(resolve => sink.close(resolve));
  });

  test("refreshes committed live changes and skips drafts and rolled back transactions", async () => {
    const owner = await createProduct("Refresh owner", "hookah");
    const target = await createProduct("Refresh target");
    const set = await sets().create({ data: { name: "Refresh set", items: [item(target)] } });
    const ref = { documentId: set.documentId };
    await expectRefresh(0, () => assign(owner, set));
    await expectRefresh(0, () => sets().update({ ...ref, data: { name: "Draft" } }));
    await expectRefresh(1, () => sets().publish(ref));
    await expectRefresh(1, () => products().publish({ documentId: owner.documentId }));
    const update = data => products().update({ documentId: target.documentId, locale: "uk", data });
    await expectRefresh(0, () => update({ name: "Draft target" }));
    await expectRefresh(0, () => assert.rejects(strapi.db.transaction(async () => {
      await update({ numberOf: 0, stockBase: 2 });
      await sets().unpublish(ref);
      throw Error("undo");
    }), /undo/));
    await expectRefresh(1, () => update({ numberOf: 0, stockBase: 2 }));
    await expectRefresh(1, () => update({ numberOf: 2, stockBase: 0 }));
    const photo = await createTestImage(strapi, "refresh.png");
    await update({ previewImage: photo.id });
    await expectRefresh(1, () => products().publish({ documentId: target.documentId }));
    await expectRefresh(1, async () => assert.equal((await admin("DELETE", "/upload/files/" + photo.id)).status, 200));
    await expectRefresh(1, () => products().unpublish({ documentId: target.documentId }));
    await expectRefresh(0, () => products().delete({ documentId: target.documentId }));
    await expectRefresh(1, () => sets().unpublish(ref));
    await expectRefresh(0, () => sets().delete(ref));
  });

  test("publishing a catalog route refreshes cached links and draft edits leave them alone", async () => {
    for (const [model, field] of [["brand", "slug"], ["category", "name"], ["type", "slugType"]]) {
      const documents = strapi.documents(`api::${model}.${model}`);
      const initial = { name: "Route fixture " + model, [field]: "route-before" };
      const draft = await expectRefresh(0, () => documents.create({ data: initial }));
      const ref = { documentId: draft.documentId };
      await expectRefresh(1, () => documents.publish(ref));
      await expectRefresh(0, () => documents.update({ ...ref, data: { [field]: "route-after" } }));
      await expectRefresh(0, () => assert.rejects(strapi.db.transaction(async () => {
        await documents.publish(ref);
        throw Error("undo route publication");
      }), /undo route publication/));
      await expectRefresh(1, () => documents.update({ ...ref, status: "published", data: { [field]: "route-after" } }));
      await expectRefresh(1, () => documents.unpublish(ref));
      await expectRefresh(0, () => documents.delete(ref));
      const live = await expectRefresh(1, () => documents.create({ status: "published", data: initial }));
      await expectRefresh(1, () => documents.delete({ documentId: live.documentId, fields: [field] }));
    }
  });

  test("shared publication, locale-specific targets, exceptions and independent drafts", async () => {
    const first = await createProduct("Silver", "hookah");
    assert.equal(first.compatibilitySetRef, null);
    const second = await createProduct("Black", "hookah");
    const exception = await createProduct("Limited", "hookah");
    const part = await createProduct("Ring");
    const sold = await createProduct("Stem", "accessory", 0);
    await translate(sold, "accessory");
    await translate(first);
    await products().update({
      documentId: first.documentId,
      locale: "ru",
      data: { name: "Unreleased title" },
    });
    const set = await sets().create({
      status: "published",
      data: { name: "Series", items: [item(part), item(sold)] },
    });
    for (const owner of [first, second, exception]) {
      await assign(owner, set);
      assert.deepEqual(await names(owner), []);
      await products().publish({ documentId: owner.documentId, locale: "uk" });
    }
    assert.deepEqual(await names(first), ["Ring", "Stem"]);
    assert.deepEqual(await names(first, "ru"), ["Stem RU"]);
    const ru = await products().findOne({
      documentId: first.documentId,
      locale: "ru",
      status: "published",
    });
    assert.equal(ru.name, "Silver RU");
    assert.equal(
      (await products().findOne({ documentId: first.documentId, locale: "ru" })).name,
      "Unreleased title"
    );
    await translate(second);
    assert.deepEqual(await names(second, "ru"), ["Stem RU"]);
    const custom = await sets().create({
      status: "published",
      data: { name: "Override", items: [item(part)] },
    });
    await assign(exception, custom);
    await products().publish({ documentId: exception.documentId });
    await sets().update({ documentId: set.documentId, data: { items: [item(sold)] } });
    assert.deepEqual(await names(second), ["Ring", "Stem"]);
    await sets().publish({ documentId: set.documentId });
    assert.deepEqual(await names(first), ["Stem"]);
    assert.deepEqual(await names(second), ["Stem"]);
    assert.deepEqual(await names(exception), ["Ring"]);
    await sets().unpublish({ documentId: set.documentId });
    assert.deepEqual(await names(first), []);
    await sets().publish({ documentId: set.documentId });
    assert.deepEqual(await names(first), ["Stem"]);
    await products().unpublish({ documentId: sold.documentId, locale: "ru" });
    assert.deepEqual(await names(first, "ru"), []);
    await assign(second, null);
    await products().publish({ documentId: second.documentId });
    assert.deepEqual(await names(second), []);
    await sets().delete({ documentId: set.documentId });
    assert.deepEqual(await names(first), []);
  });

  test("editor saves and bulk publication validate the persisted component values atomically", async () => {
    const create = await admin("POST", cm + SET, { name: "Editor set", items: [] });
    assert.equal(create.status, 201, JSON.stringify(create.body));
    const { documentId } = create.body.data;
    const target = await createProduct("Adapter");
    const valid = await sets().create({ data: { name: "Other", items: [item(target)] } });
    const bulk = await admin("POST", cm + SET + "/actions/bulkPublish", {
      documentIds: [valid.documentId, documentId],
      compatibilityDraftVersions: [valid, create.body.data].map(({ documentId, updatedAt }) => ({ documentId, updatedAt })),
    });
    assert.equal(bulk.status, 400, JSON.stringify(bulk.body));
    assert.equal(await sets().findOne({ documentId: valid.documentId, status: "published" }), null);
    const path = cm + SET + "/" + documentId;
    const save = await admin("PUT", path, { items: [item(target)] });
    assert.equal(save.status, 200, JSON.stringify(save.body));
    assert.equal(save.body.data.items[0].verificationNote, "Bench fit");
    const { id } = save.body.data.items[0];
    await sets().update({ documentId, data: { items: [{ id, fitUk: "33 mm" }] } });
    await sets().publish({ documentId });
    const entry = await sets().findOne({ documentId, status: "published", populate: ["items"] });
    assert.equal(entry.items[0].fitUk, "33 mm");
    assert.equal(entry.items[0].verificationNote, "Bench fit");
    for (const field of ["fitUk", "fitRu", "verificationNote", "targetDocumentId"]) {
      await sets()
        .update({ documentId, data: { items: [{ id, [field]: " " }] } })
        .then(
          () => assert.rejects(sets().publish({ documentId }), { name: "ValidationError" }),
          (err) => assert.equal(err.name, "ValidationError")
        );
      await sets().update({ documentId, data: { items: [{ id, ...item(target) }] } });
    }
    for (const items of [
      [item(target), item(target)],
      Array(5).fill(item(target)),
      [{ ...item(target), targetDocumentId: "missing" }],
      [{ ...item(target), fitRu: "x".repeat(101) }],
    ]) {
      await assert.rejects(sets().update({ documentId, status: "published", data: { items } }), {
        name: "ValidationError",
      });
    }
  });

  test("every owner and both set versions participate in pair validation", async () => {
    const target = await createProduct("Connector");
    const blocked = await createProduct("Mixture", "tobacco");
    const owner = await createProduct("Source", "hookah");
    const set = await sets().create({
      status: "published",
      data: { name: "Rules", items: [item(target)] },
    });
    await assert.rejects(assign(blocked, set), { name: "ValidationError" });
    await assert.rejects(assign(owner, { documentId: "missing" }), { name: "ValidationError" });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId });
    await assign(owner, null);
    for (const invalid of [owner, blocked]) {
      await assert.rejects(
        sets().update({ documentId: set.documentId, data: { items: [item(invalid)] } }),
        { name: "ValidationError" }
      );
    }
    await sets().update({ documentId: set.documentId, data: { items: [] } });
    await assert.rejects(assign(target, set), { name: "ValidationError" });
    await products().update({
      documentId: target.documentId,
      status: "published",
      data: { category: categories.tobacco },
    });
    assert.deepEqual(await names(owner), []);
  });

  test("a combined save and first publication cannot hide an invalid locale draft", async () => {
    const owner = await createProduct("Late translation", "hookah");
    const path = cm + PRODUCT + "/" + owner.documentId;
    const target = await createProduct("Spare");
    const set = await sets().create({ data: { name: "Translation set", items: [item(target)] } });
    const saved = await admin("PUT", path + "?locale=uk", { compatibilitySetRef: set.documentId });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.compatibilitySetRef, set.documentId);
    await products().publish({ documentId: owner.documentId, locale: "uk" });
    await assert.rejects(
      products().update({
        documentId: owner.documentId,
        locale: "ru",
        status: "published",
        data: {
          name: "Translation",
          slug: "translation",
          category: categories.hookah,
          product: [{ __component: "products.hookah" }],
          compatibilitySetRef: "missing",
        },
      }),
      { name: "ValidationError" }
    );
    assert.equal(await products().findOne({ documentId: owner.documentId, locale: "ru" }), null);
  });

  test("racing assignment and component edit cannot create a self reference", async () => {
    const source = await createProduct("Concurrent source");
    const other = await createProduct("Concurrent target");
    const set = await sets().create({ data: { name: "Concurrent set", items: [item(other)] } });
    const outcomes = await Promise.allSettled([
      assign(source, set),
      sets().update({ documentId: set.documentId, data: { items: [item(source)] } }),
    ]);
    assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(outcomes.find((result) => result.status === "rejected").reason.name, "ValidationError");
  });

  test("concurrent first publications serialize before reading the draft", async () => {
    const part = await createProduct("First publish part");
    const { documentId } = await sets().create({ data: { name: "First publish", items: [item(part)] } });
    const db = strapi.db.connection;
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    const publish = () => sets().publish({ documentId });
    const first = strapi.db.transaction(async ({ trx }) => {
      const { rows } = await trx.raw("select pg_backend_pid() as pid");
      await publish();
      ready.resolve(rows[0].pid);
      await release.promise;
    });
    const pid = await Promise.race([ready.promise, first]);
    const both = Promise.allSettled([first, strapi.db.transaction(publish)]);
    let waiting;
    try {
      const deadline = Date.now() + 10000;
      do {
        const { rows } = await db.raw(
          "select query, wait_event from pg_stat_activity where ? = any(pg_blocking_pids(pid))",
          [pid]
        );
        [waiting] = rows;
      } while (!waiting && Date.now() < deadline);
    } finally {
      release.resolve();
    }
    const outcomes = await both;
    const count = await sets().count({ status: "published", filters: { documentId } });
    assert.deepEqual(
      [waiting?.wait_event, outcomes.map((r) => r.status), count],
      ["advisory", ["fulfilled", "fulfilled"], 1],
      JSON.stringify({ waiting, errors: outcomes.map((r) => r.reason?.message), count })
    );
  });

  test("combined updates share the draft ref without publishing other locale edits", async () => {
    const owner = await createProduct("Combined");
    const { documentId } = owner;
    const a = await sets().create({ data: { name: "Combined A" } });
    const b = await sets().create({ data: { name: "Combined B" } });
    await assign(owner, a);
    await products().publish({ documentId });
    await translate(owner, "accessory");
    await products().update({ documentId, locale: "ru", data: { name: "Pending combined title" } });
    await products().update({ documentId, status: "published", data: { compatibilitySetRef: b.documentId } });
    for (const locale of ["uk", "ru"]) {
      for (const status of ["draft", "published"]) {
        const row = await products().findOne({ documentId, locale, status });
        assert.equal(row.compatibilitySetRef, b.documentId);
        if (locale === "ru")
          assert.equal(row.name, status === "draft" ? "Pending combined title" : "Combined RU");
      }
    }
    await products().publish({ documentId, locale: "ru" });
    assert.equal(
      (await products().findOne({ documentId, status: "published" })).compatibilitySetRef,
      b.documentId
    );
  });

  test("new translations distinguish inherited refs from explicit clears", async () => {
    const a = await sets().create({ data: { name: "Translation A" } });
    for (const [index, value] of [undefined, null, ""].entries()) {
      const owner = await createProduct("Translate " + index);
      const { documentId } = owner;
      await assign(owner, a);
      await products().publish({ documentId });
      const data = {
        name: "Translation " + index,
        category: categories.accessory,
        product: [{ __component: "products.accessory" }],
      };
      if (value !== undefined) data.compatibilitySetRef = value;
      const saved = await products().update({ documentId, locale: "ru", data });
      const expected = value === undefined ? a.documentId : null;
      assert.equal(saved.compatibilitySetRef, expected);
      for (const locale of ["uk", "ru"]) {
        assert.equal((await products().findOne({ documentId, locale })).compatibilitySetRef, expected);
      }
      assert.equal(
        (await products().findOne({ documentId, status: "published" })).compatibilitySetRef,
        a.documentId
      );
    }
  });

  test("a first translation publication keeps the live ref and applies an explicit clear to both drafts", async () => {
    const owner = await createProduct("First translated publication");
    const { documentId } = owner;
    const set = await sets().create({ data: { name: "First translated set" } });
    await assign(owner, set);
    await products().publish({ documentId });
    const published = await products().update({
      documentId,
      locale: "ru",
      status: "published",
      data: {
        name: "First translated RU",
        slug: "first-translated-ru",
        product: [{ __component: "products.accessory" }],
        category: categories.accessory,
        compatibilitySetRef: null,
      },
    });
    assert.equal(published.compatibilitySetRef, set.documentId);
    for (const locale of ["uk", "ru"]) {
      const draft = await products().findOne({ documentId, locale });
      assert.equal(draft.compatibilitySetRef, null);
      const live = await products().findOne({ documentId, locale, status: "published" });
      assert.equal(live.compatibilitySetRef, set.documentId);
    }
    const path = cm + PRODUCT + "/" + documentId;
    for (const locale of ["uk", "ru"]) {
      const reopened = await admin("GET", path + "?locale=" + locale);
      assert.equal(reopened.status, 200);
      assert.equal(reopened.body.data.status, "modified", locale);
    }
    const republished = await admin("POST", path + "/actions/publish", { locale: "ru" });
    assert.equal(republished.status, 200, JSON.stringify(republished.body));
    assert.equal((await products().findOne({ documentId, status: "published" })).compatibilitySetRef, null);
  });

  test("Content Manager can finish a pending shared change after reopening a new translation", async () => {
    const owner = await createProduct("Live original");
    const set = await sets().create({ data: { name: "Live shared choice" } });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId });
    const path = cm + PRODUCT + "/" + owner.documentId;
    const changed = await admin("PUT", path + "?locale=uk", {
      name: "Pending original",
      product: [{ __component: "products.hookah" }],
    });
    assert.equal(changed.status, 200);
    const published = await admin("POST", path + "/actions/publish", {
      locale: "ru",
      name: "Translation via form",
      slug: "form-translation",
      product: [{ __component: "products.accessory" }],
      category: categories.accessory,
      compatibilitySetRef: null,
    });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    for (const locale of ["uk", "ru"]) {
      const reopened = await admin("GET", path + "?locale=" + locale);
      assert.equal(reopened.status, 200);
      assert.equal(reopened.body.data.status, "modified", locale);
      assert.equal(reopened.body.data.compatibilitySetRef, null);
      const live = await products().findOne({ documentId: owner.documentId, locale, status: "published" });
      assert.equal(live.compatibilitySetRef, set.documentId);
      assert.ok(new Date(reopened.body.data.updatedAt) > new Date(live.updatedAt));
    }
    const republished = await admin("POST", path + "/actions/publish", { locale: "ru" });
    assert.equal(republished.status, 200, JSON.stringify(republished.body));
    const reopened = await admin("GET", path + "?locale=ru");
    assert.equal(reopened.body.data.status, "published");
    assert.equal((await admin("GET", path + "?locale=uk")).body.data.status, "modified");
    for (const status of ["draft", "published"]) {
      const row = await products().findOne({
        documentId: owner.documentId,
        locale: "uk",
        status,
        populate: ["product"],
      });
      assert.equal(row.compatibilitySetRef, null);
      assert.equal(row.name, status === "draft" ? "Pending original" : "Live original");
      assert.equal(
        row.product[0].__component,
        status === "draft" ? "products.hookah" : "products.accessory"
      );
    }
  });

  test("native Duplicate form drops the echoed assignment and validates a different choice", async () => {
    const owner = await createProduct("Clone source");
    const part = await createProduct("Clone source part");
    const a = await sets().create({ status: "published", data: { name: "Clone A", items: [item(part)] } });
    const otherPart = await createProduct("Other clone part");
    const b = await sets().create({ status: "published", data: { name: "Clone B", items: [item(otherPart)] } });
    await assign(owner, a);
    await products().publish({ documentId: owner.documentId });
    assert.deepEqual(await names(owner), ["Clone source part"]);
    const path = cm + PRODUCT;
    const document = await admin("GET", path + "/" + owner.documentId + "?locale=uk");
    const { contentTypes, components } = (await admin("GET", "/content-manager/init")).body.data;
    const schema = contentTypes.find((ct) => ct.uid === PRODUCT);
    const { transformDocument } = loadNativeFormTransforms();
    const form = transformDocument(
      schema,
      Object.fromEntries(components.map((c) => [c.uid, c]))
    )(document.body.data);
    assert.equal(form.compatibilityDraftVersion.updatedAt, document.body.data.updatedAt);
    assert.equal(form.compatibilitySetRef, a.documentId);
    const clone = (changes) =>
      admin("POST", path + "/clone/" + owner.documentId + "?locale=uk", {
        ...form,
        name: "Native copy",
        slug: "native-copy",
        ...changes,
      });
    await assign(owner, b);
    const response = await clone({});
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const copy = response.body.data;
    assert.notEqual(copy.odId, owner.odId);
    assert.equal(copy.compatibilitySetRef, null);
    const publishedCopy = await admin("POST", path + "/" + copy.documentId + "/actions/publish", {
      locale: "uk",
    });
    assert.equal(publishedCopy.status, 200, JSON.stringify(publishedCopy.body));
    assert.deepEqual(await names(copy), []);
    const saved = await admin("PUT", path + "/" + copy.documentId, { compatibilitySetRef: a.documentId });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.data.compatibilitySetRef, a.documentId);
    const { encodeCloneChoice, decodeCloneChoice } = await import("../src/compatibility/clone-choice.mjs");
    assert.equal(decodeCloneChoice(form.compatibilitySetRef), null);
    const currentForm = { ...form, compatibilitySetRef: b.documentId };
    const echoed = await clone({ ...currentForm, name: "Echoed current", slug: "echoed-current" });
    assert.equal(echoed.body.data.compatibilitySetRef, null);
    const picked = await clone({ slug: "native-picked", compatibilitySetRef: encodeCloneChoice(b.documentId) });
    assert.equal(picked.status, 200, JSON.stringify(picked.body));
    assert.equal(picked.body.data.compatibilitySetRef, b.documentId);
    const reselected = await clone({ slug: "native-reselected", compatibilitySetRef: encodeCloneChoice(a.documentId) });
    assert.equal(reselected.body.data.compatibilitySetRef, a.documentId);
    assert.equal((await clone({ slug: "native-invalid", compatibilitySetRef: encodeCloneChoice("missing") })).status, 400);
    const invalidTarget = await clone({
      slug: "clone-invalid-category", category: categories.tobacco, compatibilitySetRef: encodeCloneChoice(b.documentId),
    });
    assert.equal(invalidTarget.status, 400);
    assert.match(JSON.stringify(invalidTarget.body), /technical source product/);
    const duplicate = await sets().create({ data: { name: "Previously distinct", items: [item(part), item(otherPart)] } });
    await strapi.db.query(PRODUCT).updateMany({ where: { documentId: otherPart.documentId }, data: { odId: part.odId } });
    const invalidSet = await clone({ slug: "clone-invalid-set", compatibilitySetRef: encodeCloneChoice(duplicate.documentId) });
    assert.equal(invalidSet.status, 400);
    assert.match(JSON.stringify(invalidSet.body), /each SKU only once/);
  });

  test("Document Service clones preserve an explicit assignment and clear an omitted one", async () => {
    const source = await createProduct("Service clone");
    const set = await sets().create({ data: { name: "Service clone set" } });
    await assign(source, set);
    const clone = (slug, data) => products().clone({ documentId: source.documentId, data: { slug, ...data } });
    assert.equal((await clone("service-omitted", {})).entries[0].compatibilitySetRef, null);
    assert.equal((await clone("service-explicit", { compatibilitySetRef: set.documentId })).entries[0].compatibilitySetRef, set.documentId);
  });

  test("set clones validate their actual draft and preserve valid items", async () => {
    const target = await createProduct("Set clone target");
    const { documentId } = await sets().create({ data: { name: "Clone set", items: [item(target)] } });
    await assert.rejects(
      sets().clone({
        documentId,
        status: "published",
        data: { items: [{ ...item(target), targetDocumentId: "missing" }] },
      }),
      { name: "ValidationError" }
    );
    const copy = await sets().clone({ documentId, status: "published" });
    const draft = await sets().findOne({ documentId: copy.documentId, populate: ["items"] });
    assert.deepEqual(
      draft.items.map((i) => i.targetDocumentId),
      [target.documentId]
    );
    assert.equal(draft.publishedAt, null);
    const fromManager = await admin("POST", cm + SET + "/clone/" + documentId, { name: "Editorial set copy" });
    assert.equal(fromManager.status, 200, JSON.stringify(fromManager.body));
    assert.deepEqual(fromManager.body.data.items.map((entry) => entry.targetDocumentId), [target.documentId]);
  });

  test("stale assignments permit unrelated edits but changing a pair requires validation", async () => {
    for (const deleted of ["set", "target"]) {
      const owner = await createProduct("Stale owner " + deleted);
      const target = await createProduct("Stale part " + deleted);
      const set = await sets().create({ status: "published", data: { name: "Stale", items: [item(target)] } });
      await assign(owner, set);
      await products().publish({ documentId: owner.documentId });
      if (deleted === "set") await sets().delete({ documentId: set.documentId });
      else await products().delete({ documentId: target.documentId });
      await products().update({ documentId: owner.documentId, data: { name: "Edited " + deleted } });
      await products().publish({ documentId: owner.documentId });
      assert.deepEqual(await names(owner), []);
      const path = cm + PRODUCT + "/" + owner.documentId;
      const data = { name: "New locale " + deleted, product: [{ __component: "products.accessory" }] };
      const invalid = await admin("PUT", path + "?locale=ru", { ...data, category: categories.tobacco });
      assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
      const translation = await admin("PUT", path + "?locale=ru", { ...data, category: categories.accessory });
      assert.equal(translation.status, 200, JSON.stringify(translation.body));
      assert.equal(translation.body.data.compatibilitySetRef, set.documentId);
      const localized = await translate(owner, "accessory");
      assert.equal(localized.compatibilitySetRef, set.documentId);
      assert.deepEqual(await names(owner, "ru"), []);
      await assert.rejects(
        products().update({
          documentId: owner.documentId,
          data: { category: categories.tobacco },
        }),
        { name: "ValidationError" }
      );
      await assert.rejects(assign(owner, { documentId: "other-missing" }), { name: "ValidationError" });
    }
  });

  test("overlapping historical SKU values and repeated document IDs reject the entire edit", async () => {
    const first = await createProduct("Historical one");
    const second = await createProduct("Historical two");
    await strapi.db.query(PRODUCT).updateMany({
      where: { documentId: first.documentId, publishedAt: null },
      data: { odId: null },
    });
    await strapi.db.query(PRODUCT).updateMany({
      where: { documentId: second.documentId },
      data: { odId: first.odId },
    });
    for (const parts of [
      [first, second],
      [second, first],
      [first, first],
    ]) {
      await assert.rejects(sets().create({ data: { name: "Overlap", items: parts.map(item) } }), {
        name: "ValidationError",
      });
    }
  });

  test("an importer can recover from invalid rows within its transaction", async () => {
    const target = await createProduct("Nested target");
    const set = await sets().create({ data: { name: "Import", items: [item(target)] } });
    await strapi.db.transaction(async () => {
      await assert.rejects(
        sets().update({
          documentId: set.documentId,
          data: { items: [item(target), item(target)] },
        }),
        { name: "ValidationError" }
      );
      await sets().update({ documentId: set.documentId, data: { name: "Imported" } });
    });
    const saved = await sets().findOne({ documentId: set.documentId, populate: ["items"] });
    assert.equal(saved.name, "Imported");
    assert.equal(saved.items.length, 1);
  });

  test("a picker cleared to an empty string removes only the draft assignment", async () => {
    const owner = await createProduct("Clearable");
    const set = await sets().create({ data: { name: "Clearable set" } });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId });
    const draft = await products().update({
      documentId: owner.documentId,
      data: { compatibilitySetRef: "" },
    });
    assert.equal(draft.compatibilitySetRef, null);
    assert.equal(
      (await products().findOne({ documentId: owner.documentId, status: "published" }))
        .compatibilitySetRef,
      set.documentId
    );
  });

  test("four ordered parts are valid but a fifth or another document with the same SKU is rejected", async () => {
    const owner = await createProduct("Heater", "coal");
    const parts = [];
    for (const name of ["Tray", "Clamp", "Mesh", "Shield", "Handle"])
      parts.push(await createProduct(name));
    const set = await sets().create({
      status: "published",
      data: { name: "Heat parts", items: parts.slice(0, 4).map(item) },
    });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId });
    assert.deepEqual(await names(owner), ["Tray", "Clamp", "Mesh", "Shield"]);
    await assert.rejects(
      sets().update({ documentId: set.documentId, data: { items: parts.map(item) } }),
      { name: "ValidationError" }
    );
    await strapi.db
      .query(PRODUCT)
      .updateMany({ where: { documentId: parts[4].documentId }, data: { odId: parts[0].odId } });
    await assert.rejects(
      sets().update({ documentId: set.documentId, data: { items: [item(parts[0]), item(parts[4])] } }),
      { name: "ValidationError" }
    );
    await products().delete({ documentId: parts[1].documentId, locale: "*" });
    assert.deepEqual(await names(owner), ["Tray", "Mesh", "Shield"]);
  });

  const token = async (allowRef, locales = ["uk", "ru"], customize = (p) => p) => {
    const owner = await strapi.db.query("admin::user").findOne({
      where: { email: { $startsWith: "admin-" } }, orderBy: { id: "asc" }, populate: ["roles"],
    });
    const role = await strapi.service("admin::role").getSuperAdmin();
    const grants = await strapi.db
      .query("admin::permission")
      .findMany({ where: { role: role.id, subject: PRODUCT } });
    const adminPermissions = grants
      .filter(({ action }) => /explorer\.(read|create|update)$/.test(action))
      .map(({ action, subject, properties }) => ({
        action,
        subject,
        conditions: [],
        properties: {
          ...properties,
          locales,
          fields: properties.fields.filter((f) => allowRef || f !== "compatibilitySetRef"),
        },
      }));
    return (
      await strapi.service("admin::api-token-admin").create(
        {
          name: "Catalog " + crypto.randomUUID(),
          description: "",
          lifespan: null,
          adminPermissions: adminPermissions.flatMap(customize),
        },
        owner
      )
    ).accessKey;
  };
  const call = async (key, name, args) => {
    const response = await fetch(url + "/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer " + key,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const reply = JSON.parse(
      body
        .split("\n")
        .find((s) => s.startsWith("data:"))
        ?.slice(5) ?? body
    );
    return reply.error ?? reply.result;
  };

  test("catalog MCP writes valid assignments and enforces field permissions and pair rules", async () => {
    const allowed = await token(true);
    const limited = await token(false);
    const ukOnly = await token(true, ["uk"]);
    const set = await sets().create({ data: { name: "Catalog set" } });
    const data = {
      name: "Catalog source",
      slug: "catalog-source",
      likes: 0,
      price: 10,
      numberOf: 2,
      category: categories.hookah,
      product: [{ __component: "products.hookah" }],
      compatibilitySetRef: set.documentId,
    };
    const create = (key, changes) =>
      call(key, "create_product", { locale: "uk", data: { ...data, ...changes } });
    assert.match(JSON.stringify(await create(limited)), /unrecognized_keys|Unrecognized key/i);
    assert.match(
      JSON.stringify(await create(allowed, { compatibilitySetRef: "missing" })),
      /Choose an existing compatibility set/
    );
    const created = await create(allowed);
    const documentId = created.structuredContent?.data?.documentId;
    assert.ok(documentId, JSON.stringify(created));
    const nextSet = await sets().create({ data: { name: "Catalog replacement" } });
    const ref = async () => (await products().findOne({ documentId })).compatibilitySetRef;
    assert.equal(await ref(), set.documentId);
    const update = (key, changes) =>
      call(key, "update_product", { documentId, locale: "uk", data: { ...data, ...changes } });
    assert.match(
      JSON.stringify(await update(ukOnly, { compatibilitySetRef: "" })),
      /Forbidden access/
    );
    assert.match(
      JSON.stringify(await update(limited, { compatibilitySetRef: "" })),
      /unrecognized_keys|Unrecognized key/i
    );
    assert.match(
      JSON.stringify(await update(allowed, { compatibilitySetRef: "missing" })),
      /Choose an existing compatibility set/
    );
    assert.equal(await ref(), set.documentId);
    const assigned = await update(allowed, { compatibilitySetRef: nextSet.documentId });
    assert.ok(assigned.structuredContent, JSON.stringify(assigned));
    assert.equal(await ref(), nextSet.documentId);
    const translation = await call(allowed, "update_product", {
      documentId,
      locale: "ru",
      data: { ...data, name: "Catalog translation", compatibilitySetRef: set.documentId },
    });
    assert.ok(translation.structuredContent, JSON.stringify(translation));
    const ru = await products().findOne({ documentId, locale: "ru" });
    assert.equal(ru.compatibilitySetRef, set.documentId);
    assert.equal(ru.numberOf, 2);
    assert.equal(await ref(), set.documentId);
    const cleared = await update(allowed, { compatibilitySetRef: null });
    assert.ok(cleared.structuredContent, JSON.stringify(cleared));
    assert.equal(await ref(), null);
  });

  test("catalog MCP evaluates conditional assignment rights on both real drafts", async () => {
    const full = await token(true);
    const own = await token(true, ["uk", "ru"], (grant) => {
      if (!grant.action.endsWith(".update")) return grant;
      return [
        { ...grant, properties: { ...grant.properties, fields: ["name"] } },
        {
          ...grant,
          conditions: ["admin::is-creator"],
          properties: { ...grant.properties, fields: ["compatibilitySetRef"] },
        },
      ];
    });
    const set = await sets().create({ data: { name: "Owned assignment" } });
    const data = {
      name: "Owned draft",
      slug: "owned-draft",
      price: 1,
      likes: 0,
      numberOf: 1,
      category: categories.accessory,
      product: [{ __component: "products.accessory" }],
    };
    const created = await call(full, "create_product", { locale: "uk", data });
    assert.ok(created.structuredContent, JSON.stringify(created));
    const documentId = created.structuredContent.data.documentId;
    const update = (key, locale, data) => call(key, "update_product", { documentId, locale, data });
    const translated = await update(full, "ru", data);
    assert.ok(translated.structuredContent, JSON.stringify(translated));
    const creatorOnly = await token(true, ["uk", "ru"], (grant) =>
      grant.action.endsWith(".update") ? { ...grant, conditions: ["admin::is-creator"] } : grant
    );
    const ownSlug = await update(creatorOnly, "ru", { ...data, slug: "owned-new-slug" });
    assert.equal(ownSlug.structuredContent?.data.slug, "owned-new-slug", JSON.stringify(ownSlug));
    const ownRef = await update(creatorOnly, "ru", { compatibilitySetRef: set.documentId });
    assert.ok(ownRef.structuredContent, JSON.stringify(ownRef));
    const assigned = await update(own, "uk", { name: "My record", compatibilitySetRef: set.documentId });
    assert.ok(assigned.structuredContent, JSON.stringify(assigned));
    for (const locale of ["uk", "ru"]) {
      assert.equal((await products().findOne({ documentId, locale })).compatibilitySetRef, set.documentId);
    }
    const second = await call(full, "create_product", {
      locale: "uk",
      data: { ...data, slug: "split-ownership" },
    });
    const otherId = second.structuredContent.data.documentId;
    const otherEditor = await adminClient(strapi, url);
    const otherLocale = await otherEditor("PUT", cm + PRODUCT + "/" + otherId + "?locale=ru", data);
    assert.equal(otherLocale.status, 200, JSON.stringify(otherLocale.body));
    const foreignSlug = await call(creatorOnly, "update_product", {
      documentId: otherId, locale: "ru", data: { slug: "refused-foreign" },
    });
    assert.match(JSON.stringify(foreignSlug), /Forbidden access/);
    assert.equal((await products().findOne({ documentId: otherId, locale: "ru" })).slug, data.slug);
    const rename = await call(own, "update_product", {
      documentId: otherId,
      locale: "uk",
      data: { name: "Allowed edit" },
    });
    assert.equal(rename.structuredContent?.data.name, "Allowed edit", JSON.stringify(rename));
    const mixed = await call(own, "update_product", {
      documentId: otherId,
      locale: "uk",
      data: { name: "Refused edit", compatibilitySetRef: set.documentId },
    });
    assert.match(JSON.stringify(mixed), /Forbidden access/);
    assert.equal((await products().findOne({ documentId: otherId })).name, "Allowed edit");
    const foreign = await createProduct("Another editor");
    const attempt = await call(own, "update_product", {
      documentId: foreign.documentId,
      locale: "uk",
      data: { name: "Unchanged", compatibilitySetRef: set.documentId },
    });
    assert.ok(attempt.isError, JSON.stringify(attempt));
    assert.equal((await products().findOne({ documentId: foreign.documentId })).compatibilitySetRef, null);
  });

  test("catalog MCP requires Create field rights for a missing translation", async () => {
    const splitToken = (allowCreateRef) => token(true, ["uk", "ru"], (grant) => {
      if (grant.action.endsWith(".read")) return grant;
      const create = grant.action.endsWith(".create");
      const fields = grant.properties.fields.filter((field) =>
        create ? allowCreateRef || field !== "compatibilitySetRef" : ["slug", "name", "compatibilitySetRef"].includes(field)
      );
      return { ...grant, properties: { ...grant.properties, fields, locales: [create ? "ru" : "uk"] } };
    });
    const limited = await splitToken(false);
    const owner = await createProduct("Split permissions");
    const set = await sets().create({ data: { name: "Split assignment" } });
    const update = (key, locale, data) =>
      call(key, "update_product", { documentId: owner.documentId, locale, data });
    const data = {
      name: "New translation",
      slug: "new-translation",
      price: 1,
      likes: 0,
      numberOf: 2,
      category: categories.accessory,
      product: [{ __component: "products.accessory" }],
    };
    const original = await update(limited, undefined, { name: "Original default" });
    assert.ok(original.structuredContent, JSON.stringify(original));
    const ordinaryDenied = await update(limited, undefined, { name: "Partial edit", price: 999 });
    assert.match(JSON.stringify(ordinaryDenied), /Forbidden access/);
    assert.equal((await products().findOne({ documentId: owner.documentId })).name, "Original default");
    const denied = await update(limited, "ru", { ...data, compatibilitySetRef: set.documentId });
    assert.match(JSON.stringify(denied), /Forbidden access/);
    assert.equal(await products().findOne({ documentId: owner.documentId, locale: "ru" }), null);
    const split = await splitToken(true);
    assert.equal((await products().findOne({ documentId: owner.documentId })).compatibilitySetRef, null);
    const translated = await update(split, "ru", { ...data, compatibilitySetRef: set.documentId });
    assert.ok(translated.structuredContent, JSON.stringify(translated));
    assert.equal((await products().findOne({ documentId: owner.documentId, locale: "uk" })).compatibilitySetRef, set.documentId);
    const deniedSlug = await update(split, "ru", { slug: "blocked-on-existing" });
    assert.match(JSON.stringify(deniedSlug), /Forbidden access/);
    assert.equal((await products().findOne({ documentId: owner.documentId, locale: "ru" })).slug, data.slug);
    const otherLocale = await update(split, "fr", { slug: "uninstalled" });
    assert.match(JSON.stringify(otherLocale), /Choose an installed locale/);
    assert.equal(
      (await products().findOne({ documentId: owner.documentId, locale: "ru" })).compatibilitySetRef,
      set.documentId
    );
  });

  test("a translator can add their first locale without changing the source or its shared assignment", async () => {
    const { documentId } = await createProduct("Translation source");
    const key = await token(true, ["uk", "ru"], (grant) => {
      if (grant.action.endsWith(".read")) return grant;
      return {
        ...grant,
        properties: { locales: ["ru"], fields: ["name", "slug", "product", "compatibilitySetRef"] },
      };
    });
    const translation = {
      name: "First translation",
      slug: "first-ru-translation",
      product: [{ __component: "products.accessory" }],
    };
    const update = (locale, data) => call(key, "update_product", { documentId, locale, data });
    const set = await sets().create({ data: { name: "Shared selection" } });
    const denied = await update("ru", { ...translation, compatibilitySetRef: set.documentId });
    assert.match(JSON.stringify(denied), /Forbidden access/);
    assert.equal(await products().findOne({ documentId, locale: "ru" }), null);

    const created = await update("ru", translation);
    assert.equal(created.structuredContent?.data?.slug, translation.slug, JSON.stringify(created));
    assert.equal((await products().findOne({ documentId, locale: "ru" })).name, translation.name);
    assert.match(JSON.stringify(await update("uk", { name: "Changed source" })), /Forbidden access/);
    const source = await products().findOne({ documentId, locale: "uk" });
    assert.equal(source.name, "Translation source");
    assert.equal(source.compatibilitySetRef, null);
  });

  test("a translator saves an incomplete draft with its inherited assignment and publication still requires a category", async () => {
    const source = await createProduct("Assigned source");
    const set = await sets().create({ data: { name: "Inherited selection" } });
    await assign(source, set);
    const key = await token(false, ["uk", "ru"], (grant) => grant.action.endsWith(".read") ? grant : {
      ...grant, properties: { locales: ["ru"], fields: ["name", "slug", "product"] },
    });
    const saved = await call(key, "update_product", {
      documentId: source.documentId, locale: "ru", data: {
        name: "Partial translation", slug: "partial-translation", product: [{ __component: "products.accessory" }],
      },
    });
    assert.ok(saved.structuredContent?.data, JSON.stringify(saved));
    const ru = { documentId: source.documentId, locale: "ru" };
    const draft = await products().findOne({ ...ru, populate: ["category"] });
    assert.equal(draft.compatibilitySetRef, set.documentId);
    assert.equal(draft.category, null);
    await products().publish({ documentId: source.documentId, locale: "uk" });
    const part = await createProduct("Partial translation spare");
    await sets().update({ documentId: set.documentId, status: "published", data: { items: [item(part)] } });
    await assert.rejects(products().publish(ru), { name: "ValidationError" });
    assert.equal(await products().findOne({ ...ru, status: "published" }), null);
    assert.equal((await products().findOne({ documentId: source.documentId, status: "published" })).name, source.name);
    await products().update({ ...ru, data: { category: categories.accessory } });
    await products().publish(ru);
    assert.equal((await products().findOne({ ...ru, status: "published" })).name, draft.name);
  });

  test("Content Manager saves a first translation with only its localized field grants", async () => {
    const source = await createProduct("Native translator source");
    const set = await sets().create({ data: { name: "Native inherited selection" } });
    await assign(source, set);
    const roles = strapi.service("admin::role");
    const role = await roles.create({ name: "Localized fields only" });
    const superAdmin = await roles.getSuperAdmin();
    const grants = await strapi.db.query("admin::permission").findMany({ where: { role: superAdmin.id, subject: PRODUCT } });
    await roles.assignPermissions(role.id, grants.filter(({ action }) => /explorer\.(read|create|update)$/.test(action))
      .map(({ action, subject }) => ({
        action, subject, conditions: [], properties: { locales: ["ru"], fields: ["name", "slug", "product"] },
      })));
    const translator = await adminClient(strapi, url, { role: role.id });
    const path = cm + PRODUCT + "/" + source.documentId + "?locale=ru";
    const saved = await translator("PUT", path, {
      compatibilityDraftVersion: { missing: true }, name: "Native RU", slug: "native-ru",
      product: [{ __component: "products.accessory" }],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.name, "Native RU");
    assert.equal(saved.body.data.compatibilitySetRef, undefined);
    assert.equal((await products().findOne({ documentId: source.documentId, locale: "ru" })).compatibilitySetRef, set.documentId);
    assert.equal((await products().findOne({ documentId: source.documentId, locale: "uk" })).name, source.name);
  });

  test("catalog and Content Manager respect shared-field grants when publishing or replacing drafts", async () => {
    const source = await createProduct("Publisher source");
    await translate(source, "accessory");
    const set = await sets().create({ data: { name: "Pending publication" } });
    const { documentId } = source;
    const roleService = strapi.service("admin::role");
    const superAdmin = await roleService.getSuperAdmin();
    const role = await roleService.create({ name: "Single locale publisher" });
    const grants = await strapi.db.query("admin::permission").findMany({ where: { role: superAdmin.id, subject: PRODUCT } });
    const permissions = grants.filter(({ action }) => /explorer\.(read|create|update|publish)$/.test(action))
      .map(({ action, subject, properties }) => ({ action, subject, conditions: [], properties: { ...properties, locales: ["uk"] } }));
    await roleService.assignPermissions(role.id, permissions);
    const editor = await adminClient(strapi, url, { role: role.id });
    const owner = await strapi.db.query("admin::user").findOne({ where: { roles: superAdmin.id }, populate: ["roles"] });
    const { accessKey } = await strapi.service("admin::api-token-admin").create({
      name: "Single locale publisher", lifespan: null, adminPermissions: permissions,
    }, owner);
    const args = { documentId, locale: "uk" };
    const tool = (name, extra = {}) => call(accessKey, name, { ...args, ...extra });
    assert.ok((await tool("publish_product")).structuredContent);
    const path = cm + PRODUCT + "/" + documentId + "/actions/";
    await assign(source, set);
    for (const [action, name, extra] of [
      ["publish", "publish_product", {}],
      ["discard", "discard_product_draft", {}],
      ["unpublish", "unpublish_product", { discardDraft: true }],
    ]) {
      assert.equal((await editor("POST", path + action + "?locale=uk", extra)).status, 403, action);
      assert.match(JSON.stringify(await tool(name, extra)), /Forbidden access/, name);
    }
    for (const locale of ["uk", "ru"]) {
      assert.equal((await products().findOne({ documentId, locale })).compatibilitySetRef, set.documentId);
      assert.equal((await products().findOne({ documentId, locale, status: "published" })).compatibilitySetRef, null);
    }
    const opened = await admin("GET", cm + PRODUCT + "/" + documentId + "?locale=uk");
    const allowed = await admin("POST", path + "discard?locale=uk", {
      compatibilityDraftVersion: opened.body.data.compatibilityDraftVersion,
    });
    assert.equal(allowed.status, 200);
    const translated = await products().findOne({ documentId, locale: "ru" });
    assert.equal(translated.name, source.name + " RU");
    assert.equal(translated.compatibilitySetRef, null);
    await products().update({ ...args, data: { descriptions: "Local text only" } });
    assert.ok((await tool("discard_product_draft")).structuredContent);
    await assign(source, set);
    assert.ok((await tool("unpublish_product", { discardDraft: false })).structuredContent);
    assert.equal(await products().findOne({ ...args, status: "published" }), null);
    assert.equal((await products().findOne({ documentId, locale: "ru", status: "published" })).compatibilitySetRef, null);
    assert.equal((await products().findOne({ ...args })).compatibilitySetRef, set.documentId);
  });

  test("an importer can add a translation without ref and assign it with Update afterwards", async () => {
    const owner = await createProduct("Older importer");
    const set = await sets().create({ data: { name: "Assigned later" } });
    const key = await token(true, ["uk", "ru"], (grant) => grant.action.endsWith(".create")
      ? { ...grant, properties: { ...grant.properties, fields: grant.properties.fields.filter((f) => f !== "compatibilitySetRef") } } : grant);
    const update = (data) => call(key, "update_product", { documentId: owner.documentId, locale: "ru", data });
    const translation = await update({
      name: "Translation", slug: "older-importer-ru", category: categories.accessory, product: [{ __component: "products.accessory" }],
    });
    assert.ok(translation.structuredContent, JSON.stringify(translation));
    const assigned = await update({ compatibilitySetRef: set.documentId });
    assert.ok(assigned.structuredContent, JSON.stringify(assigned));
    assert.equal((await products().findOne({ documentId: owner.documentId, locale: "ru" })).compatibilitySetRef, set.documentId);
  });

  test("catalog updates only return locales readable by the importer", async () => {
    const owner = await createProduct("Read-scoped owner");
    await translate(owner);
    const key = await token(false, ["uk", "ru"], (grant) => grant.action.endsWith(".read")
      ? { ...grant, properties: { ...grant.properties, locales: ["uk"] } } : grant);
    const update = (locale) => call(key, "update_product", {
      documentId: owner.documentId, locale, data: { slug: "read-scope-" + locale },
    });
    const ru = await update("ru");
    assert.deepEqual(ru.structuredContent, { data: null });
    assert.deepEqual(JSON.parse(ru.content[0].text), { data: null });
    assert.equal((await products().findOne({ documentId: owner.documentId, locale: "ru" })).slug, "read-scope-ru");
    const uk = await update("uk");
    assert.equal(uk.structuredContent?.data.slug, "read-scope-uk");
    assert.deepEqual(uk.structuredContent.meta.availableLocales, []);
    assert.doesNotMatch(JSON.stringify(uk), /"locale":"ru"/);
  });

  test("editor searches and atomic draft assignments preserve live rows and reject stale previews", async () => {
    const source = await createProduct("Editor source");
    const one = await createProduct("Editor blue"), two = await createProduct("Editor green");
    await translate(two, "accessory");
    const set = await sets().create({ data: { name: "Editor set", items: [item(source)] } });
    const previous = await sets().create({ data: { name: "Previous" } });
    await assign(two, previous);
    const blue = await strapi.documents("api::color.color").create({ status: "published", data: { name: "Cobalt" } });
    await products().update({ documentId: two.documentId, locale: "uk", data: {
      additionalInfo: [{ __component: "additional.color", colors: [blue.documentId] }],
    } });
    const read = async path => {
      const result = await admin("GET", "/compatibility/" + path);
      assert.equal(result.status, 200, JSON.stringify(result));
      return result.body.data;
    };
    const search = await read("search?kind=products&locale=uk&q=" + one.odId);
    assert.deepEqual(search.results.map(r => r.documentId), [one.documentId]);
    assert.equal(search.results[0].sku, one.odId);
    assert.ok(search.results[0].image);
    assert.equal((await read("selected?kind=sets&id=" + set.documentId)).parts[0].documentId, source.documentId);
    const body = { set: set.documentId, locale: "uk", source: source.documentId,
      rows: [one, two].map(({ documentId }) => ({ documentId })) };
    const post = (path, rows) => admin("POST", "/compatibility/" + path, { ...body, rows });
    const preview = async () => {
      const reply = await post("preview", body.rows);
      assert.equal(reply.status, 200, JSON.stringify(reply));
      return reply.body.data;
    };
    const candidate = (await read("variants?source=" + source.documentId + "&q=" + two.odId)).results[0];
    let rows = await preview();
    for (const card of [candidate, rows[1]]) {
      assert.equal(card.sku, two.odId);
      assert.equal(card.variant, "Cobalt");
      assert.equal(card.current, previous.name);
      assert.equal(card.assigned, true);
    }
    assert.equal(rows[1].overwrite, true);
    assert.equal((await post("apply", rows.map(row => ({ ...row, overwrite: false })))).status, 409);
    assert.equal((await products().findOne({ documentId: one.documentId })).compatibilitySetRef, null);
    await products().update({ documentId: two.documentId, locale: "ru", data: { descriptions: "Pending text" } });
    assert.equal((await post("apply", rows)).status, 409);
    rows = await preview();
    for (let n = 0; n < 2; n++) assert.equal((await post("apply", rows)).status, 200);
    const draft = await products().findOne({ documentId: two.documentId, locale: "ru" });
    assert.equal(draft.descriptions, "Pending text");
    assert.equal(draft.compatibilitySetRef, set.documentId);
    assert.equal(draft.numberOf, two.numberOf);
    assert.equal((await products().findOne({ documentId: two.documentId, status: "published" })).compatibilitySetRef, null);
    assert.deepEqual(await read("usage?id=" + set.documentId), []);
    await products().publish({ documentId: two.documentId, locale: "uk" });
    assert.deepEqual((await read("usage?id=" + set.documentId)).map(r => r.documentId), [two.documentId]);
  });

  test("part search pages across matching translations once per document", async () => {
    const expected = [];
    for (let index = 0; index < 28; index++) {
      const product = await createProduct((index % 3 === 0 ? "Other name " : "Paged part ") + index);
      if (index % 3 !== 1) {
        await products().update({
          documentId: product.documentId,
          locale: "ru",
          data: { name: "Paged part RU " + index, category: categories.accessory,
            product: [{ __component: "products.accessory" }] },
        });
      }
      expected.push(product.documentId);
    }
    const url = "/compatibility/search?kind=products&q=Paged%20part";
    const first = await admin("GET", url);
    assert.equal(first.status, 200);
    assert.equal(first.body.data.results.length, 25);
    const second = await admin("GET", url + "&after=" + first.body.data.next);
    assert.equal(second.status, 200);
    assert.equal(second.body.data.next, null);
    assert.deepEqual([...first.body.data.results, ...second.body.data.results].map((row) => row.documentId), expected.sort());
  });

  test("variant suggestions require an unambiguous model and group in the current locale", async () => {
    const model = await strapi.documents("api::accessory.accessory").create({ data: { name: "Model" } });
    await strapi.documents("api::accessory.accessory").update({ documentId: model.documentId, locale: "ru", data: { name: "Model RU" } });
    const other = await strapi.documents("api::accessory.accessory").create({ data: { name: "Other model" } });
    const attach = (product, target, locale = "uk") => products().update({
      documentId: product.documentId, locale,
      data: { product: [{ __component: "products.accessory", accessory: target.documentId }] },
    });
    const source = await attach(await createProduct("Group base"), model);
    const variant = await attach(await createProduct("Group variant"), model);
    await translate(source, "accessory");
    await translate(variant, "accessory");
    await attach(source, model, "ru");
    await attach(variant, model, "ru");
    const ids = async (locale, q = "") => {
      const reply = await admin("GET", "/compatibility/variants?source=" + source.documentId + "&locale=" + locale + "&q=" + q);
      assert.equal(reply.status, 200, JSON.stringify(reply));
      return reply.body.data.results.map(row => row.documentId);
    };
    assert.deepEqual(await ids("uk"), [variant.documentId]);
    assert.deepEqual(await ids("ru"), [variant.documentId]);
    const collision = await attach(await createProduct("Separate model"), other);
    await strapi.db.query(PRODUCT).updateMany({
      where: { documentId: collision.documentId, locale: "uk", publishedAt: null },
      data: { productOdId: source.productOdId },
    });
    assert.deepEqual(await ids("uk"), []);
    assert.deepEqual(await ids("ru"), [variant.documentId]);
    assert.deepEqual(await ids("uk", String(variant.odId)), [variant.documentId]);
  });

  test("editor lookups and native and bulk writes respect field and translation grants", async () => {
    const role = await strapi.db.query("admin::role").findOne({ where: { code: "strapi-editor" } });
    const manager = strapi.db.query("admin::permission");
    const grants = await manager.findMany({ where: { role: role.id, subject: PRODUCT } });
    const one = await createProduct("Restricted picker");
    await translate(one, "accessory");
    const source = await createProduct("Restricted source");
    const set = await sets().create({ data: { name: "Restricted set" } });
    const data = { source: source.documentId, locale: "uk", set: set.documentId, rows: [{ documentId: one.documentId }] };
    try {
      for (const grant of grants.filter(p => p.properties?.fields)) {
        const fields = grant.action.endsWith(".read") ? ["name", "compatibilitySetRef"] : grant.properties.fields;
        await manager.update({ where: { id: grant.id }, data: { properties: { ...grant.properties, locales: ["uk"], fields } } });
      }
      const limited = await adminClient(strapi, url, { role: role.id });
      const search = await limited("GET", "/compatibility/search?kind=products&locale=uk&q=Restricted%20picker");
      assert.equal(search.status, 200, JSON.stringify(search));
      assert.equal(search.body.data.results[0].sku, null);
      assert.equal(search.body.data.results[0].image, null);
      const bySku = await limited("GET", "/compatibility/search?q=" + one.odId);
      assert.deepEqual(bySku.body.data.results, []);
      const invisible = await limited("GET", "/compatibility/selected?locale=ru&id=" + one.documentId);
      assert.equal(invisible.body.data, null);
      const preview = await admin("POST", "/compatibility/preview", data);
      assert.equal(preview.status, 200);
      const apply = await limited("POST", "/compatibility/apply", { ...data, rows: preview.body.data });
      assert.equal(apply.status, 403, JSON.stringify(apply));
      const single = await limited("PUT", cm + PRODUCT + "/" + one.documentId,
        { locale: "uk", name: "Blocked", compatibilitySetRef: set.documentId });
      assert.equal(single.status, 403, JSON.stringify(single));
      assert.equal((await products().findOne({ documentId: one.documentId })).name, one.name);
      for (const grant of grants.filter((p) => p.action.endsWith(".read"))) {
        await manager.update({ where: { id: grant.id }, data: {
          properties: { ...grant.properties, fields: ["name", "odId"], locales: ["ru"] },
        } });
      }
      const ruEditor = await adminClient(strapi, url, { role: role.id });
      for (const query of [String(one.odId), "Restricted%20picker"]) {
        const search = await ruEditor("GET", "/compatibility/search?kind=products&q=" + query);
        assert.equal(search.status, 200);
        assert.deepEqual(search.body.data.results.map((row) => row.name), [one.name + " RU"]);
      }
      const selected = await ruEditor("GET", "/compatibility/selected?id=" + one.documentId);
      assert.equal(selected.body.data.name, one.name + " RU");
      assert.equal(selected.body.data.sku, one.odId);
      const bilingual = await admin("GET", "/compatibility/search?q=" + one.odId);
      assert.deepEqual(bilingual.body.data.results.map((row) => row.name), [one.name]);
    } finally {
      for (const grant of grants.filter(p => p.properties?.fields))
        await manager.update({ where: { id: grant.id }, data: { properties: grant.properties } });
    }
  });

  test("native editor rejects an obsolete set revision and an obsolete owner assignment", async () => {
    const set = await sets().create({ data: { name: "First edition" } });
    const owner = await createProduct("Versioned owner");
    const revision = new Date(owner.updatedAt).toISOString();
    await products().update({ documentId: owner.documentId, data: { descriptions: "Concurrent edit" } });
    const result = await admin("PUT", cm + PRODUCT + "/" + owner.documentId,
      { locale: "uk", compatibilitySetRef: set.documentId, compatibilityDraftVersion: revision });
    assert.equal(result.status, 409, JSON.stringify(result));
    await sets().update({ documentId: set.documentId, data: { name: "Current" } });
    const stale = await admin("PUT", cm + SET + "/" + set.documentId,
      { name: "Stale", compatibilityDraftVersion: new Date(set.updatedAt).toISOString() });
    assert.equal(stale.status, 409, JSON.stringify(stale));
    assert.equal((await sets().findOne({ documentId: set.documentId })).name, "Current");
  });

  test("saving the same set from an older product form preserves the newer product title", async () => {
    const target = await createProduct("Mount");
    const set = await sets().create({ data: { name: "Mounts", items: [item(target)] } });
    const owner = await createProduct("Original product title");
    const path = cm + PRODUCT + "/" + owner.documentId;
    const opened = (await admin("GET", path + "?locale=uk")).body.data;
    const choice = { locale: "uk", compatibilitySetRef: set.documentId, compatibilityDraftVersion: opened.updatedAt };
    assert.equal((await admin("PUT", path, { ...choice, name: "Current product title" })).status, 200);
    const stale = await admin("PUT", path, { ...choice, name: opened.name });
    assert.equal(stale.status, 409);
    const current = (await admin("GET", path + "?locale=uk")).body.data;
    assert.equal(current.name, "Current product title");
    const published = await admin("POST", path + "/actions/publish", {
      ...choice, compatibilityDraftVersion: current.updatedAt,
    });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.equal(published.body.data.name, current.name);
    assert.equal(published.body.data.compatibilitySetRef, set.documentId);
  });

  test("a publisher publishes only the set revision they have read", async () => {
    const roles = strapi.service("admin::role");
    const full = await roles.getSuperAdmin();
    const role = await roles.create({ name: "Compatibility publisher" });
    const grants = await strapi.db.query("admin::permission").findMany({
      where: { role: full.id, subject: SET, action: { $in: [
        "plugin::content-manager.explorer.read", "plugin::content-manager.explorer.publish",
      ] } },
    });
    await roles.assignPermissions(role.id, grants.map(({ action, subject, properties, conditions }) => ({
      action, subject, properties, conditions,
    })));
    const publisher = await adminClient(strapi, url, { role: role.id });
    const target = await createProduct("Replacement mount");
    const set = await sets().create({ data: { name: "First reviewed edition", items: [item(target)] } });
    const path = cm + SET + "/" + set.documentId;
    const opened = (await publisher("GET", path)).body.data;
    const revised = await admin("PUT", path, { name: "Revised edition" });
    assert.equal(revised.status, 200);
    const publish = (stamp) => publisher("POST", path + "/actions/publish", { compatibilityDraftVersion: stamp });
    assert.equal((await publish(opened.updatedAt)).status, 409);
    assert.equal(await sets().findOne({ documentId: set.documentId, status: "published" }), null);
    const latest = (await publisher("GET", path)).body.data;
    assert.equal(latest.name, "Revised edition");
    assert.equal((await publish(latest.updatedAt)).status, 200);
    assert.equal((await sets().findOne({ documentId: set.documentId, status: "published" })).name, latest.name);
  });

  test("the storefront query returns published route fields and fit through a read token", async () => {
    const token = await strapi.service("admin::api-token").create({
      name: "Parts reader", type: "read-only", lifespan: null,
    });
    const owner = await createProduct("Fixture owner");
    const part = await createProduct("Fixture mount", "hookah", 0);
    const brand = await strapi.documents("api::brand.brand").create({
      status: "published", data: { name: "Fixture brand", slug: "fixture-brand" },
    });
    await products().update({
      documentId: part.documentId, status: "published",
      data: { brand: brand.documentId, price: 199.5, discount: 10 },
    });
    await translate(part);
    await products().update({
      documentId: part.documentId, locale: "ru", status: "published", data: { brand: brand.documentId },
    });
    await translate(owner, "accessory");
    const set = await sets().create({
      status: "published", data: { name: "Private evidence", items: [item(part)] },
    });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId, locale: "uk" });
    const fields = "name fit inStock imageUrl compositeId category brandSlug typeSlug price discount";
    const query = (locale, selection = fields, key = token.accessKey) =>
      storefrontQuery(owner, locale, selection, key);
    for (const locale of ["uk", "ru"]) {
      const result = await query(locale);
      assert.deepEqual(result.errors, undefined);
      assert.deepEqual(result.data.compatibleParts, [{
        name: locale === "uk" ? part.name : part.name + " RU",
        fit: "32 mm", inStock: false, imageUrl: versionImageUrl(image.url, image.updatedAt), compositeId: part.compositeId,
        category: "hookah", brandSlug: brand.slug, typeSlug: null, price: 199.5, discount: 10,
      }]);
    }
    assert.ok((await query("uk", fields, "")).errors);
    const privateFields = ["verificationNote", "targetDocumentId", "compatibilitySetRef", "items"];
    const invalid = await query("uk", privateFields.join(" "));
    for (const field of privateFields) {
      assert.ok(invalid.errors.some(({ message }) => message.includes('Cannot query field "' + field + '"')));
    }
    const translatedPart = await products().findOne({
      documentId: part.documentId, status: "published", locale: "ru",
    });
    await strapi.db.query(PRODUCT).update({
      where: { id: translatedPart.id }, data: { compositeId: part.compositeId + "-legacy" },
    });
    assert.deepEqual((await query("ru")).data.compatibleParts, []);
    await strapi.db.query(PRODUCT).update({
      where: { id: translatedPart.id }, data: { compositeId: part.compositeId },
    });
    await products().unpublish({ documentId: part.documentId, locale: "uk" });
    assert.deepEqual((await query("ru")).data.compatibleParts, []);
  });

  test("a part requires the same published brand and type route segments in both locales", async () => {
    const owner = await createProduct("Route owner", "hookah");
    const part = await createProduct("Route accessory");
    await translate(owner);
    await translate(part, "accessory");
    const routes = [];
    for (const slug of ["original-route", "other-route"]) {
      const { documentId: brand } = await strapi.documents("api::brand.brand").create({
        status: "published", data: { name: slug, slug },
      });
      const types = strapi.documents("api::type.type");
      const data = { name: slug, slug, slugType: slug };
      const { documentId: type } = await types.create({ locale: "uk", status: "published", data });
      await types.update({ documentId: type, locale: "ru", status: "published", data });
      routes.push({ brand, type });
    }
    const [original, other] = routes;
    const setRoute = (locale, data) => products().update({ documentId: part.documentId, locale, status: "published", data });
    await setRoute("uk", original);
    await setRoute("ru", original);
    const set = await sets().create({ status: "published", data: { name: "Route set", items: [item(part)] } });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId, locale: "uk" });
    const token = await strapi.service("admin::api-token").create({ name: "Route reader", type: "read-only", lifespan: null });
    const check = async (locale, visible) => {
      const reply = await storefrontQuery(owner, locale, "compositeId", token.accessKey);
      assert.equal(reply.errors, undefined);
      assert.deepEqual(reply.data.compatibleParts, visible ? [{ compositeId: part.compositeId }] : []);
    };
    await check("ru", true);
    for (const data of [{ ...original, brand: other.brand }, { ...original, type: other.type }]) {
      await setRoute("ru", data);
      await check("ru", false);
      await check("uk", true);
    }
    await setRoute("ru", original);
    await check("ru", true);
  });

  test("owner lookup is indexed and editorial sets have no content API", async () => {
    const indexes = await strapi.db.connection("pg_indexes").where({ tablename: "products" });
    assert.ok(indexes.some(({ indexdef }) => indexdef.includes("(compatibility_set_ref)")));
    const { accessKey } = await strapi
      .service("admin::api-token")
      .create({ name: "Compatibility test", type: "full-access", lifespan: null });
    const headers = { authorization: "Bearer " + accessKey, "content-type": "application/json" };
    assert.equal(
      (await fetch(url + "/api/compatibility-sets?status=draft&populate=*", { headers })).status,
      404
    );
    const owner = await createProduct("Private assignment");
    const target = await createProduct("Private part");
    const set = await sets().create({ data: { name: "Private set", items: [item(target)] } });
    await assign(owner, set);
    for (const status of ["draft", "published"]) {
      const response = await fetch(url + "/api/products/" + owner.documentId + "?status=" + status, { headers });
      assert.equal(response.status, 200);
      const { data } = await response.json();
      assert.equal(data.documentId, owner.documentId);
      assert.ok(!Object.hasOwn(data, "compatibilitySetRef"));
    }
    const result = await fetch(url + "/graphql", {
      method: "POST", headers,
      body: JSON.stringify({ query: "{ products { data { attributes { compatibilitySetRef } } } }" }),
    });
    assert.match((await result.json()).errors[0].message, /Cannot query field "compatibilitySetRef"/);
    const gql = await fetch(url + "/graphql", {
      method: "POST",
      headers,
      body: JSON.stringify({
        query: "{ compatibilitySets { data { id } } }",
      }),
    });
    assert.match((await gql.json()).errors[0].message, /Cannot query field "compatibilitySets"/);
  });
});
