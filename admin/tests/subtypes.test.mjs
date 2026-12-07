import { createServer } from "node:http";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON, createTestImage, startStrapi } from "./support/strapi.mjs";

const PRODUCT = "api::product.product";
const SUBTYPE = "api::subtype.subtype";
const BRAND = "api::brand.brand";

describe("subtypes on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, url, image, sink, token, category, type, brand;
  let refreshes = 0;
  const subtypes = {};
  const products = {};

  const expectRefresh = async (count, operation) => {
    await strapi.db.settleTransactionHooks();
    const previous = refreshes;
    const result = await operation();
    await strapi.db.settleTransactionHooks();
    assert.equal(refreshes - previous, count);
    return result;
  };

  const graphql = async (query, variables) => {
    const response = await fetch(url + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token.accessKey },
      body: JSON.stringify({ query, variables }),
    });
    const result = await response.json();
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    return result.data;
  };

  const createSubtype = async (slug, uk, ru) => {
    const documents = strapi.documents(SUBTYPE);
    const { documentId } = await documents.create({
      locale: "uk",
      status: "published",
      data: { name: uk, slug, type },
    });
    await documents.update({ documentId, locale: "ru", status: "published", data: { name: ru, slug, type } });
    return documentId;
  };

  const productData = (name, extra = {}) => ({
    name,
    price: 100,
    numberOf: 2,
    previewImage: image.id,
    category,
    brand,
    type,
    product: [{ __component: "products.accessory" }],
    ...extra,
  });

  before(async () => {
    sink = createServer((_request, response) => {
      refreshes++;
      response.writeHead(200).end("{}");
    });
    await new Promise((resolve) => sink.listen(0, "127.0.0.1", resolve));
    ({ strapi, stop, url } = await startStrapi({
      name: "subtypes",
      seedLocalesBeforeBootstrap: true,
      listen: true,
      env: {
        STOREFRONT_REVALIDATE_URL: `http://127.0.0.1:${sink.address().port}`,
        STOREFRONT_REVALIDATE_SECRET: "fixture",
      },
    }));
    image = await createTestImage(strapi);
    token = await strapi.service("admin::api-token").create({ name: "Subtype reader", type: "read-only", lifespan: null });
    category = (
      await strapi.documents("api::category.category").create({ status: "published", data: { name: "accessory" } })
    ).documentId;
    const types = strapi.documents("api::type.type");
    const typeData = { name: "chasha", slug: "chasha", slugType: "chasha" };
    type = (await types.create({ locale: "uk", status: "published", data: typeData })).documentId;
    await types.update({ documentId: type, locale: "ru", status: "published", data: typeData });
    brand = (
      await strapi.documents(BRAND).create({ status: "published", data: { name: "Gorilla", slug: "gorilla" } })
    ).documentId;
    subtypes.hlyniani = await createSubtype("hlyniani", "Глиняні", "Глиняные");
    subtypes.sylikonovi = await createSubtype("sylikonovi", "Силіконові", "Силиконовые");

    const p1 = await strapi.documents(PRODUCT).create({
      locale: "uk",
      status: "published",
      data: productData("Чаша P1", { subtype: subtypes.hlyniani }),
    });
    await strapi.documents(PRODUCT).update({
      documentId: p1.documentId,
      locale: "ru",
      status: "published",
      data: productData("Чаша P1 RU", { slug: p1.slug + "-ru", subtype: subtypes.hlyniani }),
    });
    products.p1 = p1;
  });

  after(async () => {
    await stop?.();
    await new Promise((resolve) => sink.close(resolve));
  });

  const PRODUCTS = `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput) {
    products_connection(locale: $locale, filters: $filters) { nodes { documentId name subtype { slug name } } }
  }`;

  test("a product without a subtype still saves and publishes", async () => {
    const p2 = await strapi.documents(PRODUCT).create({ locale: "uk", status: "published", data: productData("Чаша P2") });
    assert.ok(p2.publishedAt);
    products.p2 = p2;
    const data = await graphql(PRODUCTS, { locale: "uk", filters: { documentId: { eq: p2.documentId } } });
    assert.equal(data.products_connection.nodes[0].subtype, null);
  });

  test("products filter by subtype slug", async () => {
    const filters = { subtype: { slug: { eq: "hlyniani" } } };
    const uk = await graphql(PRODUCTS, { locale: "uk", filters });
    assert.deepEqual(uk.products_connection.nodes.map((node) => node.documentId), [products.p1.documentId]);
    assert.equal(uk.products_connection.nodes[0].subtype.name, "Глиняні");
    const ru = await graphql(PRODUCTS, { locale: "ru", filters });
    assert.deepEqual(ru.products_connection.nodes.map((node) => node.documentId), [products.p1.documentId]);
    assert.equal(ru.products_connection.nodes[0].subtype.name, "Глиняные");
  });

  test("populated subtypes are listed per locale", async () => {
    const data = await graphql(
      `query($locale: I18NLocaleCode!, $filters: SubtypeFiltersInput) {
        subtypes_connection(locale: $locale, filters: $filters) { nodes { slug name } }
      }`,
      {
        locale: "ru",
        filters: { type: { slugType: { eq: "chasha" } }, products: { publishedAt: { notNull: true } } },
      }
    );
    assert.deepEqual(data.subtypes_connection.nodes.map((node) => node.name), ["Глиняные"]);
  });

  test("a subtype logo is exposed in every locale", async () => {
    const logo = await createTestImage(strapi, "bowl-clay.svg");
    await strapi.documents(SUBTYPE).update({
      documentId: subtypes.hlyniani,
      locale: "uk",
      status: "published",
      data: { logo: logo.id },
    });
    for (const locale of ["uk", "ru"]) {
      const data = await graphql(
        `query($locale: I18NLocaleCode!, $filters: SubtypeFiltersInput) {
          subtypes_connection(locale: $locale, filters: $filters) { nodes { slug logo { data { attributes { url } } } } }
        }`,
        { locale, filters: { slug: { eq: "hlyniani" } } }
      );
      assert.deepEqual(
        data.subtypes_connection.nodes.map((node) => node.logo?.data?.attributes?.url),
        ["/uploads/bowl-clay.svg"]
      );
    }
  });

  test("publishing a subtype refreshes the storefront once", async () => {
    const documents = strapi.documents(SUBTYPE);
    const { documentId } = await expectRefresh(0, () =>
      documents.create({ locale: "uk", data: { name: "Металеві", slug: "metalevi", type } })
    );
    await expectRefresh(1, () => documents.publish({ documentId, locale: "uk" }));
  });

  test("saving a subtype draft does not refresh", async () => {
    const documents = strapi.documents(SUBTYPE);
    await expectRefresh(0, () =>
      documents.update({ documentId: subtypes.sylikonovi, locale: "uk", data: { name: "Силіконові нові" } })
    );
  });

  test("subtype and brand slugs cannot collide", async () => {
    await assert.rejects(
      strapi.documents(SUBTYPE).create({ locale: "uk", data: { name: "Gorilla", slug: "gorilla", type } }),
      (error) => error.name === "ValidationError" && /gorilla/.test(error.message)
    );
    await assert.rejects(
      strapi.documents(BRAND).create({ data: { name: "Hlyniani", slug: "hlyniani" } }),
      (error) => error.name === "ValidationError" && /hlyniani/.test(error.message)
    );
    await assert.rejects(
      strapi.documents(BRAND).create({ data: { name: "Hlyniani", slug: "Hlyniani" } }),
      (error) => error.name === "ValidationError" && /Hlyniani/.test(error.message)
    );
    const updated = await strapi.documents(BRAND).update({ documentId: brand, data: { name: "Gorilla Bowls" } });
    assert.equal(updated.name, "Gorilla Bowls");
    assert.equal(updated.slug, "gorilla");
  });

  test("cloning a subtype cannot take a brand slug", async () => {
    await assert.rejects(
      strapi.documents(SUBTYPE).clone({ documentId: subtypes.sylikonovi, locale: "uk", data: { slug: "gorilla" } }),
      (error) => error.name === "ValidationError" && /gorilla/.test(error.message)
    );
  });

  test("two subtypes of one type cannot share a slug", async () => {
    const documents = strapi.documents(SUBTYPE);
    const sameType = /another subtype of this type/;
    await assert.rejects(
      documents.create({ locale: "uk", data: { name: "Глиняні 2", slug: "hlyniani", type } }),
      (error) => error.name === "ValidationError" && sameType.test(error.message)
    );
    await assert.rejects(
      documents.update({ documentId: subtypes.sylikonovi, locale: "uk", data: { slug: "hlyniani" } }),
      (error) => error.name === "ValidationError" && sameType.test(error.message)
    );
    await assert.rejects(
      documents.clone({ documentId: subtypes.hlyniani, locale: "uk", data: { name: "Копія" } }),
      (error) => error.name === "ValidationError" && sameType.test(error.message)
    );
    const renamed = await documents.update({ documentId: subtypes.hlyniani, locale: "uk", data: { name: "Глиняні" } });
    assert.equal(renamed.slug, "hlyniani");
    const cloned = await documents.clone({ documentId: subtypes.hlyniani, locale: "uk", data: { slug: "hlyniani-2" } });
    assert.equal(cloned.entries[0].slug, "hlyniani-2");
  });

  test("the subtype slug is lowercase latin with hyphens", async () => {
    for (const slug of ["Hlyniani", "hly niani"]) {
      await assert.rejects(
        strapi.documents(SUBTYPE).create({ locale: "uk", status: "published", data: { name: "Bad", slug, type } }),
        (error) => error.name === "ValidationError"
      );
    }
  });

  test("facet counts respect the subtype scope", async () => {
    const data = await graphql(
      `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput!, $groups: [ProductFacetGroupInput!]!) {
        productFacets(locale: $locale, filters: $filters, groups: $groups) { total groups { field counts { value count } } }
      }`,
      {
        locale: "uk",
        filters: {
          category: { name: { eq: "accessory" } },
          type: { slugType: { eq: "chasha" } },
          subtype: { slug: { eq: "hlyniani" } },
        },
        groups: [{ field: "brand.slug.in", values: ["gorilla"] }],
      }
    );
    assert.equal(data.productFacets.total, 1);
    assert.deepEqual(data.productFacets.groups[0].counts, [{ value: "gorilla", count: 1 }]);
  });
});
