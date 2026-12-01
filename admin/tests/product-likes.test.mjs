import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { errors } = require("@strapi/utils");
const { Database } = require("@strapi/database");
const knex = require("knex");
const productSchema = require("../src/api/product/content-types/product/schema.json");
const app = require("../src/index.js");
const createProductController = require("../src/api/product/controllers/product.js");
const customRoutes = require("../src/api/product/routes/custom-router.js");
const {
  MAX_LIKES,
  parseLikesData,
  parseLikesDelta,
  resolveChangeLikes,
  resolveUpdateLikes,
} = require("../src/api/product/utils/likes.js");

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
  return {
    field: fields.updateProductByOdId,
    changeField: fields.changeProductLikesByOdId,
    resolversConfig,
  };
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
    assert.deepEqual(result, { data: { ok: true } });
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

const invalidDeltas = [
  ["zero", 0],
  ["two", 2],
  ["minus two", -2],
  ["a fraction", 0.5],
  ["a numeric string", "1"],
  ["a boolean", true],
  ["null", null],
  ["undefined", undefined],
  ["NaN", NaN],
  ["an absolute count", 11],
];

describe("likes delta", () => {
  test("accepts only 1 and -1", () => {
    assert.equal(parseLikesDelta(1), 1);
    assert.equal(parseLikesDelta(-1), -1);
    for (const [, delta] of invalidDeltas) {
      assert.equal(parseLikesDelta(delta), null);
    }
  });
});

describe("changeProductLikesByOdId GraphQL mutation", () => {
  const createRecordingStrapi = () => {
    const strapi = createStrapi();
    strapi.db = {
      get connection() {
        strapi.writes.push("connection");
        throw new Error("the database must not be touched");
      },
      metadata: { get: () => assert.fail("the database must not be touched") },
    };
    return strapi;
  };

  test("requires the same update scope as the likes mutation", () => {
    const { resolversConfig, changeField } = loadMutation(createStrapi());
    assert.deepEqual(resolversConfig["Mutation.changeProductLikesByOdId"].auth, {
      scope: ["api::product.product.update"],
    });
    assert.deepEqual(Object.keys(changeField.args), ["odId", "delta"]);
  });

  for (const [name, delta] of invalidDeltas) {
    test(`rejects ${name} as a delta and writes nothing`, async () => {
      const strapi = createRecordingStrapi();
      const { changeField } = loadMutation(strapi);
      await assert.rejects(
        changeField.resolve(null, { odId: 42, delta }),
        errors.ValidationError
      );
      assert.deepEqual(strapi.writes, []);
    });
  }

  test("rejects an invalid odId and writes nothing", async () => {
    const strapi = createRecordingStrapi();
    const { changeField } = loadMutation(strapi);
    for (const odId of [null, 1.5, "abc"]) {
      await assert.rejects(
        changeField.resolve(null, { odId, delta: 1 }),
        errors.ValidationError
      );
    }
    assert.deepEqual(strapi.writes, []);
  });
});

const PRODUCT_UID = "api::product.product";
const sqliteDirectory = mkdtempSync(join(tmpdir(), "product-likes-"));
after(() => rmSync(sqliteDirectory, { recursive: true, force: true }));

const dialects = [
  {
    name: "sqlite",
    connection: {
      client: "sqlite",
      connection: { filename: join(sqliteDirectory, "likes.db") },
      useNullAsDefault: true,
    },
  },
];
if (process.env.PRODUCT_LIKES_PG_URL) {
  const schema = `product_likes_test_${process.pid}_${Date.now()}`;
  const connection = {
    client: "postgres",
    connection: { connectionString: process.env.PRODUCT_LIKES_PG_URL, schema },
    searchPath: [schema],
    pool: { min: 0, max: 10 },
  };
  dialects.push({
    name: "postgres",
    connection,
    async prepare(db) {
      await db.raw("create schema if not exists ??", [schema]);
    },
    async cleanup() {
      const db = knex({ ...connection, pool: { min: 0, max: 1 } });
      try {
        await db.raw("drop schema if exists ?? cascade", [schema]);
      } finally {
        await db.destroy();
      }
    },
  });
}

for (const dialect of dialects) {
  describe(`likes in ${dialect.name}`, () => {
    let database;
    let strapi;

    const likesOf = async (odId) =>
      (
        await database.connection("products").where("od_id", odId).orderBy("id")
      ).map((row) => Number(row.likes));

    const change = (odId, delta) =>
      resolveChangeLikes(strapi, { odId, delta });

    beforeEach(async () => {
      globalThis.strapi = { dirs: { app: { root: tmpdir() } } };
      database = await Database.init({
        connection: dialect.connection,
        models: Database.transformContentTypes([
          {
            uid: PRODUCT_UID,
            modelName: "product",
            collectionName: productSchema.collectionName,
            attributes: {
              likes: productSchema.attributes.likes,
              odId: productSchema.attributes.odId,
              locale: { type: "string" },
            },
          },
        ]),
      });
      await dialect.prepare?.(database.connection);
      for (const table of ["products", "strapi_database_schema"]) {
        await database.connection.schema.dropTableIfExists(table);
      }
      await database.schema.syncSchema();
      await database.connection("products").insert([
        { id: 1, od_id: 10, locale: "uk", likes: 10 },
        { id: 2, od_id: 10, locale: "ru", likes: 10 },
        { id: 3, od_id: 20, locale: "uk", likes: 0 },
        { id: 4, od_id: 20, locale: "ru", likes: 0 },
        { id: 5, od_id: 30, locale: "uk", likes: MAX_LIKES },
        { id: 6, od_id: 40, locale: "uk", likes: null },
      ]);
      strapi = {
        db: database,
        query: (uid) => database.query(uid),
        plugin: () => ({
          service: () => ({
            returnTypes: { toEntityResponse: (value) => value },
          }),
        }),
      };
    });

    afterEach(() => database.destroy());
    if (dialect.cleanup) after(() => dialect.cleanup());

    test("a like adds one to every locale row and returns the new count", async () => {
      assert.deepEqual(await change(10, 1), { likes: 11 });
      assert.deepEqual(await likesOf(10), [11, 11]);
      assert.deepEqual(await likesOf(20), [0, 0]);
    });

    test("an unlike subtracts one from the stored count, not the rendered one", async () => {
      assert.deepEqual(await change(10, -1), { likes: 9 });
      assert.deepEqual(await likesOf(10), [9, 9]);
    });

    test("an unlike at zero stays at zero", async () => {
      assert.deepEqual(await change(20, -1), { likes: 0 });
      assert.deepEqual(await likesOf(20), [0, 0]);
    });

    test("a like at the upper bound stays at the bound", async () => {
      assert.deepEqual(await change(30, 1), { likes: MAX_LIKES });
      assert.deepEqual(await likesOf(30), [MAX_LIKES]);
    });

    test("a missing count is treated as zero", async () => {
      assert.deepEqual(await change(40, 1), { likes: 1 });
    });

    test("an unknown odId is not found and changes nothing", async () => {
      await assert.rejects(change(99, 1), errors.NotFoundError);
      assert.deepEqual(await likesOf(10), [10, 10]);
    });

    test("concurrent likes are not lost", async () => {
      const results = await Promise.all(
        Array.from({ length: 40 }, () => change(10, 1))
      );
      assert.deepEqual(await likesOf(10), [50, 50]);
      assert.deepEqual(
        results.map(({ likes }) => likes).sort((a, b) => a - b),
        Array.from({ length: 40 }, (_, index) => 11 + index)
      );
    });

    test("concurrent likes and unlikes settle on the exact sum", async () => {
      await Promise.all([
        ...Array.from({ length: 30 }, () => change(10, 1)),
        ...Array.from({ length: 15 }, () => change(10, -1)),
      ]);
      assert.deepEqual(await likesOf(10), [25, 25]);
    });

    test("the absolute likes mutation still writes every locale row", async () => {
      await resolveUpdateLikes(strapi, { odId: 10, data: { likes: 4 } });
      assert.deepEqual(await likesOf(10), [4, 4]);
      assert.deepEqual(await change(10, 1), { likes: 5 });
    });
  });
}
