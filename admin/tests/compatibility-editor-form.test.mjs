import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { loadNativeFormTransforms } from "./support/admin-form.mjs";
import { adminClient, createTestImage, SKIP_REASON, startStrapi } from "./support/strapi.mjs";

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
    const server = await startStrapi({ name: "editor_form", listen: true });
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
        category: category.documentId,
        previewImage: image.id,
        numberOf: 2,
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
});
