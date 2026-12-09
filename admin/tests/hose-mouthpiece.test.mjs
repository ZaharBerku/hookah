import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON, createTestImage, startStrapi } from "./support/strapi.mjs";

const hose = () =>
  JSON.parse(readFileSync(new URL("../src/api/hose/content-types/hose/schema.json", import.meta.url), "utf8"))
    .attributes;

const FIELD = "currentProduct.accessory.accessoryType.hose.mouthpiece.in";

test("a hose states whether it ships with a mouthpiece, unknown by default", () => {
  const { mouthpiece } = hose();
  assert.equal(mouthpiece?.type, "boolean");
  assert.equal(mouthpiece.default, undefined);
});

test("hose material and length are never filled in on their own", () => {
  const { material, length } = hose();
  assert.equal(material.type, "enumeration");
  assert.equal(material.default, undefined);
  assert.equal(length.type, "enumeration");
  assert.equal(length.default, undefined);
});

describe("hose mouthpiece filter on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, url, token;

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
  const listed = async (locale, filters) => {
    const data = await graphql(
      `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput) {
        products: products_connection(locale: $locale, filters: $filters, sort: ["name:asc"]) {
          data { attributes { name } }
        }
      }`,
      { locale, filters }
    );
    return data.products.data.map(({ attributes }) => attributes.name);
  };
  const facets = async (locale, filters) => {
    const data = await graphql(
      `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput!, $groups: [ProductFacetGroupInput!]!) {
        productFacets(locale: $locale, filters: $filters, groups: $groups) { total groups { field counts { value count } } }
      }`,
      { locale, filters, groups: [{ field: FIELD, values: [true, false] }] }
    );
    const [group] = data.productFacets.groups;
    return {
      total: data.productFacets.total,
      counts: Object.fromEntries(group.counts.map(({ value, count }) => [String(value), count])),
    };
  };
  const hoses = { category: { name: { eq: "accessory" } }, type: { slugType: { eq: "shlangi" } } };

  before(async () => {
    ({ strapi, stop, url } = await startStrapi({ name: "hose_mouthpiece", seedLocalesBeforeBootstrap: true, listen: true }));
    const image = await createTestImage(strapi);
    token = await strapi.service("admin::api-token").create({ name: "Hose reader", type: "read-only", lifespan: null });
    const category = (
      await strapi.documents("api::category.category").create({ status: "published", data: { name: "accessory" } })
    ).documentId;
    const brand = (
      await strapi.documents("api::brand.brand").create({ status: "published", data: { name: "Brand", slug: "brand" } })
    ).documentId;
    const types = strapi.documents("api::type.type");
    const typeData = { name: "Шланги", slug: "shlangi", slugType: "shlangi" };
    const { documentId: type } = await types.create({ locale: "uk", status: "published", data: typeData });
    await types.update({ documentId: type, locale: "ru", status: "published", data: typeData });

    const addHose = async (name, mouthpiece, colours) => {
      const hoseEntry =
        mouthpiece === undefined
          ? null
          : await strapi.documents("api::hose.hose").create({ status: "published", data: { name, mouthpiece } });
      const accessories = strapi.documents("api::accessory.accessory");
      const accessoryType = hoseEntry ? { hose: hoseEntry.documentId } : undefined;
      const accessory = await accessories.create({
        locale: "uk",
        status: "published",
        data: { name, ...(accessoryType && { accessoryType }) },
      });
      await accessories.update({
        documentId: accessory.documentId,
        locale: "ru",
        status: "published",
        data: { name: name + " RU", ...(accessoryType && { accessoryType }) },
      });
      for (const colour of colours) {
        const data = {
          price: 100,
          previewImage: image.id,
          category,
          brand,
          type,
          currentProduct: { accessory: accessory.documentId },
          product: [{ __component: "products.accessory", accessory: accessory.documentId }],
        };
        const product = await strapi.documents("api::product.product").create({
          locale: "uk",
          status: "published",
          data: { ...data, name: `${name} ${colour}` },
        });
        await strapi.documents("api::product.product").update({
          documentId: product.documentId,
          locale: "ru",
          status: "published",
          data: { ...data, name: `${name} ${colour} RU`, slug: product.slug + "-ru" },
        });
      }
      return hoseEntry;
    };
    await addHose("Hose set", true, ["black", "red"]);
    await addHose("Bare hose", false, ["blue"]);
    await addHose("Unknown hose", undefined, ["green"]);
  });
  after(async () => {
    await stop?.();
  });

  test("an unset mouthpiece stays empty instead of taking a default", async () => {
    const created = await strapi.documents("api::hose.hose").create({ data: { name: "Draft hose" } });
    assert.equal(created.mouthpiece ?? null, null);
    assert.equal(created.material ?? null, null);
    assert.equal(created.length ?? null, null);
  });

  test("the listing filters colour variants by their hose's mouthpiece", async () => {
    for (const [locale, suffix] of [["uk", ""], ["ru", " RU"]]) {
      const by = (value) => listed(locale, { ...hoses, currentProduct: { accessory: { accessoryType: { hose: { mouthpiece: { in: [value] } } } } } });
      assert.deepEqual(await by(true), ["Hose set black" + suffix, "Hose set red" + suffix]);
      assert.deepEqual(await by(false), ["Bare hose blue" + suffix]);
      assert.equal((await listed(locale, hoses)).length, 4);
    }
  });

  test("facet counts leave hoses without a stated mouthpiece out of both options", async () => {
    for (const locale of ["uk", "ru"]) {
      assert.deepEqual(await facets(locale, hoses), { total: 4, counts: { true: 2, false: 1 } });
    }
  });
});
