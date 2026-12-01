import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { errors } = require("@strapi/utils");
const app = require("../src/index.js");
const createProductController = require("../src/api/product/controllers/product.js");
const customRoutes = require("../src/api/product/routes/custom-router.js");
const { MAX_LIKES, parseLikesData } = require("../src/api/product/utils/likes.js");

const createStrapi = () => {
  const writes = [];
  const strapi = {
    writes,
    extension: null,
    query: (uid) => ({
      updateMany: async (params) => {
        writes.push({ uid, ...params });
        return { count: 2 };
      },
    }),
    plugin: () => ({
      service: () => ({
        use: (factory) => (strapi.extension = factory),
        returnTypes: {
          toEntityResponse: (value, info) => ({ value, info }),
        },
      }),
    }),
  };
  return strapi;
};

const loadMutation = (strapi) => {
  app.register({ strapi });
  const nexus = { objectType: (config) => config, extendType: (config) => config };
  const { types, resolversConfig } = strapi.extension({ nexus });
  const fields = {};
  types
    .filter((type) => type.type === "Mutation")
    .forEach((type) =>
      type.definition({ field: (name, config) => (fields[name] = config) })
    );
  return { field: fields.updateProductByOdId, resolversConfig };
};

const invalidData = [
  ["an extra field", { likes: 5, price: 1 }],
  ["only a non-likes field", { price: 1 }],
  ["no fields", {}],
  ["a negative count", { likes: -1 }],
  ["a fractional count", { likes: 1.5 }],
  ["a count above the bound", { likes: MAX_LIKES + 1 }],
  ["infinity", { likes: Infinity }],
  ["NaN", { likes: NaN }],
  ["a numeric string", { likes: "5" }],
  ["null likes", { likes: null }],
  ["null data", null],
  ["an array", [5]],
];

describe("likes payload", () => {
  test("accepts a likes-only integer within the bound", () => {
    assert.deepEqual(parseLikesData({ likes: 0 }), { likes: 0 });
    assert.deepEqual(parseLikesData({ likes: 7 }), { likes: 7 });
    assert.deepEqual(parseLikesData({ likes: MAX_LIKES }), { likes: MAX_LIKES });
  });

  for (const [name, data] of invalidData) {
    test(`rejects ${name}`, () => {
      assert.equal(parseLikesData(data), null);
    });
  }
});

describe("updateProductByOdId GraphQL mutation", () => {
  test("keeps the update scope required", () => {
    const { resolversConfig } = loadMutation(createStrapi());
    assert.deepEqual(resolversConfig["Mutation.updateProductByOdId"].auth, {
      scope: ["api::product.product.update"],
    });
  });

  test("updates only likes on every row with the odId", async () => {
    const strapi = createStrapi();
    const { field } = loadMutation(strapi);
    const result = await field.resolve(null, {
      odId: 42,
      data: { likes: 8 },
      locale: "uk",
    });
    assert.deepEqual(strapi.writes, [
      { uid: "api::product.product", where: { odId: 42 }, data: { likes: 8 } },
    ]);
    assert.deepEqual(result, {
      value: { count: 2 },
      info: {
        args: { odId: 42, data: { likes: 8 }, locale: "uk" },
        resourceUID: "api::product.product",
      },
    });
  });

  test("accepts input objects without a prototype", async () => {
    const strapi = createStrapi();
    const { field } = loadMutation(strapi);
    const data = Object.assign(Object.create(null), { likes: 3 });
    await field.resolve(null, { odId: 42, data });
    assert.deepEqual(strapi.writes[0].data, { likes: 3 });
  });

  for (const [name, data] of invalidData) {
    test(`rejects ${name} and writes nothing`, async () => {
      const strapi = createStrapi();
      const { field } = loadMutation(strapi);
      await assert.rejects(
        field.resolve(null, { odId: 42, data }),
        errors.ValidationError
      );
      assert.deepEqual(strapi.writes, []);
    });
  }
});

describe("updateProductByOdId REST route", () => {
  const createController = (strapi) =>
    createProductController({
      strapi: {
        ...strapi,
        contentType: () => ({
          uid: "api::product.product",
          modelName: "product",
          kind: "collectionType",
          info: { singularName: "product" },
        }),
        service: () => ({}),
      },
    });
  const ctx = (odId, body) => ({
    request: { params: { odId }, body },
    badRequest: (message) => ({ status: 400, message }),
  });

  test("stays a POST on the same path", () => {
    assert.deepEqual(
      customRoutes.routes.map(({ method, path }) => ({ method, path })),
      [{ method: "POST", path: "/product/updateProductByOdId/:odId" }]
    );
  });

  test("updates only likes on every row with the odId", async () => {
    const strapi = createStrapi();
    const result = await createController(strapi).updateProductByOdId(
      ctx("42", { data: { likes: 9 } })
    );
    assert.deepEqual(strapi.writes, [
      { uid: "api::product.product", where: { odId: 42 }, data: { likes: 9 } },
    ]);
    assert.deepEqual(result, { data: { count: 2 } });
  });

  const invalidRequests = [
    ...invalidData.map(([name, data]) => [name, "42", { data }]),
    ["an extra top-level key", "42", { data: { likes: 1 }, price: 1 }],
    ["a missing body", "42", undefined],
    ["a non-numeric odId", "abc", { data: { likes: 1 } }],
    ["an empty odId", "", { data: { likes: 1 } }],
  ];
  for (const [name, odId, body] of invalidRequests) {
    test(`answers 400 to ${name} and writes nothing`, async () => {
      const strapi = createStrapi();
      const result = await createController(strapi).updateProductByOdId(
        ctx(odId, body)
      );
      assert.equal(result.status, 400);
      assert.deepEqual(strapi.writes, []);
    });
  }
});
