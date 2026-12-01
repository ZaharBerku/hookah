// Runs every storefront GraphQL operation against STRAPI_URL and compares the
// response shape with the recorded Strapi 4 baseline (v4-shapes.json).
// Usage: STRAPI_URL=... API_TOKEN=... node tests/strapi-contract/check-operations.mjs [options]
//   --mutations           also run the likes and order mutations (they write data)
//   --strict              fail when a recorded path is not returned (same data as the baseline)
//   --values <dir>        compare values with saved baseline responses, ignoring ids
//   --save <dir>          save the raw responses
//   --dialect v4 --record write v4-shapes.json from a Strapi 4 server
// STRAPI_CONTRACT_VARIABLES=<file.json> overrides variables per operation.
import { print, visit } from "graphql";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { load, src } from "../helpers/load-ts.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};

const SHAPES_FILE = new URL("./v4-shapes.json", import.meta.url);
const MUTATIONS = new Set(["UPDATE_LIKES_MUTATION", "CREATE_ORDER_MUTATION"]);

const listFilters = {
  category: { name: { eq: "tobacco" } },
  type: { slugType: {} },
  numberOf: { gt: 0 }
};
const shafts = {
  or: [{ name: { startsWith: "Шахта" } }, { name: { startsWith: "шахта" } }]
};
const hookahFilters = {
  category: { name: { eq: "hookah" } },
  type: { slugType: {} }
};

const VARIABLES = {
  GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY: {
    locale: "uk",
    compositeId: "10-accessory-10-uk"
  },
  GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY: { locale: "ru", productOdId: 2 },
  GET_BRAND_BY_SLUG_QUERY: { slug: "alpha-hookah" },
  GET_ALL_BRANDS_QUERY: { category: "hookah" },
  GET_BRANDS_BY_TYPE_SLUG_QUERY: { slugType: "tiutiun", category: "tobacco" },
  GET_FILTER_QUERY: { locale: "ru", page: "hookah" },
  GET_HOOKAH_PRODUCT_BY_COMPOSITE_ID_QUERY: {
    locale: "uk",
    compositeId: "1-hookah-1-uk"
  },
  GET_HOOKAHS_BY_PRODUCT_OD_ID_QUERY: { locale: "uk", productOdId: 5 },
  GET_ORDER_PRODUCTS_QUERY: {
    locale: "uk",
    compositeIds: ["4-tobacco-4-uk", "1-hookah-1-uk"]
  },
  GET_ORDER_BY_KEY_QUERY: { key: "spike-order-1" },
  GET_UNNOTIFIED_ORDERS_QUERY: { limit: 12 },
  CHECK_PROMOCODE: { name: "SPIKE10" },
  GET_TOP_PRODUCTS_QUERY: {
    locale: "uk",
    filters: { numberOf: { gt: 0 } },
    page: 1
  },
  GET_NEW_PRODUCTS_QUERY: {
    locale: "ru",
    filters: { numberOf: { gt: 0 } },
    page: 1
  },
  GET_DISCOUNT_PRODUCTS_QUERY: {
    locale: "uk",
    filters: { discount: { gte: 1 }, numberOf: { gt: 0 } },
    page: 1
  },
  GET_ALL_PRODUCTS_QUERY: { locale: "uk", limit: 10, discountLimit: 1 },
  GET_ALL_PRODUCTS_BY_NAME_QUERY: { locale: "uk", name: "товар", page: 1 },
  GET_SITEMAP_PRODUCTS_QUERY: { page: 1 },
  GET_SITEMAP_TRANSLATIONS_QUERY: { page: 1 },
  SEARCH_PRODUCTS_QUERY: { locale: "ru", name: "товар", limit: 5 },
  GET_PRODUCTS_QUERY: { locale: "uk", filters: listFilters, page: 1 },
  GET_PRODUCTS_RANGE_QUERY: {
    locale: "uk",
    filters: { and: [hookahFilters, { not: shafts }] },
    countFilters: { and: [hookahFilters, shafts] },
    start: 0,
    limit: 24
  },
  GET_CATEGORY_MIN_PRICE_QUERY: {
    filters: {
      category: { name: { eq: "hookah" } },
      numberOf: { gt: 0 },
      price: { gt: 0 }
    },
    discountedFilters: {
      category: { name: { eq: "hookah" } },
      numberOf: { gt: 0 },
      price: { gt: 0 },
      discount: { gte: 1 }
    }
  },
  GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: {
    locale: "uk",
    compositeIds: ["13-hookah-13-uk", "1-hookah-1-uk", "14-tobacco-14-uk"]
  },
  GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY: {
    locale: "uk",
    compositeId: "4-tobacco-4-uk"
  },
  GET_TYPES_BY_CATEGORY_QUERY: { category: "hookah", locale: "uk" },
  GET_TYPES_BY_SLUG_QUERY: { slug: "tiutiun" },
  UPDATE_LIKES_MUTATION: { odId: 2, data: { likes: 42 } },
  CREATE_ORDER_MUTATION: {
    data: {
      name: "Shape",
      lastName: "Check",
      phoneNumber: "+380 00 000 00 09",
      address: "Kyiv",
      department: "NP 9",
      order: [{ compositeId: "8-coal-8-uk", quantity: 1 }],
      promocode: null,
      idempotencyKey: `contract-${Date.now()}`,
      requestHash: "contract",
      publishedAt: new Date().toISOString()
    }
  }
};

const overridesFile = process.env.STRAPI_CONTRACT_VARIABLES;
if (overridesFile) {
  Object.assign(VARIABLES, JSON.parse(readFileSync(overridesFile, "utf8")));
}

const operations = readdirSync(resolve(src, "query")).flatMap((file) =>
  Object.entries(load(resolve(src, "query", file))).filter(
    ([, value]) =>
      value?.kind === "Document" &&
      value.definitions.some((d) => d.kind === "OperationDefinition")
  )
);

// Strapi 4 spelling of the same documents, used only to record the baseline.
const toV4 = (document) =>
  visit(document, {
    FragmentDefinition(node) {
      const isEntity = node.selectionSet.selections.some(
        (s) => s.kind === "Field" && s.name.value === "attributes"
      );
      if (!isEntity) return undefined;
      const name = `${node.typeCondition.name.value}Entity`;
      return {
        ...node,
        typeCondition: {
          ...node.typeCondition,
          name: { ...node.typeCondition.name, value: name }
        }
      };
    },
    Field(node) {
      if (!node.name.value.endsWith("_connection")) return undefined;
      const name = node.name.value.slice(0, -"_connection".length);
      const argumentsV4 =
        name === "orders"
          ? [
              {
                kind: "Argument",
                name: { kind: "Name", value: "publicationState" },
                value: { kind: "EnumValue", value: "PREVIEW" }
              },
              ...node.arguments
            ]
          : node.arguments;
      return {
        ...node,
        alias: node.alias?.value === name ? undefined : node.alias,
        name: { ...node.name, value: name },
        arguments: argumentsV4
      };
    }
  });

const typeOf = (value) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

const collectShape = (value, path = "", shape = new Set()) => {
  shape.add(`${path}:${typeOf(value)}`);
  if (Array.isArray(value)) {
    for (const item of value) collectShape(item, `${path}[]`, shape);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      collectShape(item, path ? `${path}.${key}` : key, shape);
    }
  }
  return shape;
};

// Strapi 5 returns an empty to-one relation as null instead of { data: null }.
const isEmptyToOne = (entry, baseline) => {
  const [path, type] = entry.split(/:(?=[a-z]+$)/);
  return (
    type === "null" &&
    baseline.has(`${path}:object`) &&
    (baseline.has(`${path}.data:null`) || baseline.has(`${path}.data:object`))
  );
};

const flatten = (value, path = "", out = []) => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => flatten(item, `${path}[${index}]`, out));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key !== "id") flatten(item, path ? `${path}.${key}` : key, out);
    }
  } else {
    out.push(`${path}=${JSON.stringify(value)}`);
  }
  return out;
};

// { data: null } in v4 and null in v5 describe the same empty relation.
const normalizeEmptyToOne = (value) => {
  if (Array.isArray(value)) return value.map(normalizeEmptyToOne);
  if (!value || typeof value !== "object") return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === "data" && value.data === null) {
    return null;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, normalizeEmptyToOne(item)])
  );
};

const strapiUrl = process.env.STRAPI_URL || "http://127.0.0.1:1337";
const token = process.env.API_TOKEN;
const dialect = option("--dialect") ?? "v5";
const saveDir = option("--save");
const valuesDir = option("--values");
if (saveDir) mkdirSync(saveDir, { recursive: true });

const runOperation = async (document, variables) => {
  const response = await fetch(`${strapiUrl}/graphql`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({ query: print(document), variables })
  });
  return response.json();
};

const recorded = flag("--record")
  ? {}
  : JSON.parse(readFileSync(SHAPES_FILE, "utf8"));
let failures = 0;

for (const [name, document] of operations) {
  if (MUTATIONS.has(name) && !flag("--mutations")) {
    console.log(`${name}: skipped (mutation)`);
    continue;
  }
  if (!(name in VARIABLES)) {
    console.log(`${name}: FAIL no variables defined for this operation`);
    failures++;
    continue;
  }
  const body = await runOperation(
    dialect === "v4" ? toV4(document) : document,
    VARIABLES[name]
  );
  if (saveDir) {
    writeFileSync(join(saveDir, `${name}.json`), JSON.stringify(body, null, 1));
  }
  if (body.errors?.length || !body.data) {
    const message = (body.errors ?? []).map((e) => e.message).join(" | ");
    console.log(`${name}: FAIL ${message || "no data"}`.slice(0, 600));
    failures++;
    continue;
  }
  const shape = collectShape(body.data);
  if (flag("--record")) {
    recorded[name] = [...shape].sort();
    console.log(`${name}: recorded ${shape.size} paths`);
    continue;
  }
  if (!recorded[name]) {
    console.log(`${name}: FAIL no baseline shape recorded`);
    failures++;
    continue;
  }
  const baseline = new Set(recorded[name]);
  const unexpected = [...shape].filter((entry) => !baseline.has(entry));
  const nullRelations = unexpected.filter((e) => isEmptyToOne(e, baseline));
  const wrong = unexpected.filter((e) => !nullRelations.includes(e));
  const nullPaths = nullRelations.map((e) => e.split(/:(?=[a-z]+$)/)[0]);
  const notReturned = [...baseline].filter(
    (entry) =>
      !shape.has(entry) &&
      !nullPaths.some(
        (path) => entry === `${path}:object` || entry.startsWith(`${path}.`)
      )
  );
  const strictMisses = flag("--strict") ? notReturned : [];
  let valueDiff = [];
  if (valuesDir) {
    const saved = JSON.parse(
      readFileSync(join(valuesDir, `${name}.json`), "utf8")
    );
    const a = flatten(normalizeEmptyToOne(saved.data));
    const b = flatten(normalizeEmptyToOne(body.data));
    const inB = new Set(b);
    const inA = new Set(a);
    valueDiff = [
      ...a.filter((x) => !inB.has(x)).map((x) => `v4 ${x}`),
      ...b.filter((x) => !inA.has(x)).map((x) => `v5 ${x}`)
    ];
  }
  const ok = !wrong.length && !strictMisses.length && !valueDiff.length;
  if (!ok) failures++;
  const notes = [
    nullRelations.length && `${nullRelations.length} empty to-one as null`,
    !flag("--strict") &&
      notReturned.length &&
      `${notReturned.length} baseline paths not exercised by this data`,
    valuesDir && !valueDiff.length && "values identical"
  ].filter(Boolean);
  console.log(
    `${name}: ${ok ? "ok" : "FAIL"}${notes.length ? ` (${notes.join(", ")})` : ""}`
  );
  for (const entry of wrong.slice(0, 5)) console.log(`   unexpected ${entry}`);
  for (const entry of strictMisses.slice(0, 5)) {
    console.log(`   missing ${entry}`);
  }
  for (const entry of valueDiff.slice(0, 6)) {
    console.log(`   value ${entry.slice(0, 200)}`);
  }
  for (const entry of nullRelations) console.log(`   null ${entry}`);
}

if (flag("--record")) {
  writeFileSync(SHAPES_FILE, `${JSON.stringify(recorded, null, 1)}\n`);
}
console.log(failures ? `${failures} operation(s) failed` : "all operations ok");
process.exit(failures ? 1 : 0);
