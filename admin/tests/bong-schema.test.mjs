import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const readJson = (path) => JSON.parse(read(path));

const bong = () => readJson("src/api/bong/content-types/bong/schema.json").attributes;

const BONG_RELATION = { type: "relation", relation: "oneToOne", target: "api::bong.bong" };

const assertEnum = (attribute, values) => {
  assert.equal(attribute?.type, "enumeration");
  assert.deepEqual([...attribute.enum].sort(), [...values].sort());
};

const assertOrderedEnum = (attribute, values) => {
  assert.equal(attribute?.type, "enumeration");
  assert.deepEqual(attribute.enum, values);
};

test("material lists every bong material without a default", () => {
  const { material } = bong();
  assertEnum(material, ["glass", "acrylic", "silicone", "ceramics", "metal", "wood", "plastic"]);
  assert.equal(material.default, undefined);
});

test("height buckets have no default", () => {
  const { height } = bong();
  assertEnum(height, ["to20", "from21to35", "from36"]);
  assert.equal(height.default, undefined);
});

test("bong carries typed size and feature fields", () => {
  const attributes = bong();
  for (const name of ["heightCm", "diameterMm"]) {
    assert.equal(attributes[name]?.type, "integer", name);
    assert.equal(attributes[name].min, 1, name);
  }
  assert.equal(attributes.percolator.type, "boolean");
  assert.equal(attributes.percolator.default, false);
  assert.equal(attributes.iceNotches?.type, "boolean");
  assert.equal(attributes.iceNotches.default, undefined);
  assertOrderedEnum(attributes.jointSize, ["j14", "j18", "j29", "other"]);
  assertOrderedEnum(attributes.parts, ["p2", "p3", "p4", "p5"]);
});

test("only the bong name is localized", () => {
  for (const [name, attribute] of Object.entries(bong())) {
    assert.equal(attribute.pluginOptions?.i18n?.localized, name === "name", name);
  }
});

test("the product bong component points at one bong", () => {
  const path = "src/components/products/bong.json";
  assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${path} is missing`);
  const component = readJson(path);
  assert.equal(component.collectionName, "components_products_bongs");
  assert.equal(component.info.displayName, "bong");
  assert.deepEqual(component.attributes, { bong: BONG_RELATION });
});

test("the product dynamic zone accepts the bong component", () => {
  const { attributes } = readJson("src/api/product/content-types/product/schema.json");
  assert.deepEqual(attributes.product.components, [
    "products.hookah",
    "products.tobacco",
    "products.coal",
    "products.accessory",
    "products.bong",
    "products.pod",
  ]);
});

test("the current product container links a bong next to the existing relations", () => {
  const { attributes } = readJson("src/components/products/hookah.json");
  assert.deepEqual(attributes.bong, BONG_RELATION);
  for (const name of ["hookah", "tobacco", "coal", "accessory"]) {
    assert.deepEqual(attributes[name], { type: "relation", relation: "oneToOne", target: `api::${name}.${name}` });
  }
});

test("generated types know the bong component and fields", () => {
  assert.ok(read("types/generated/components.d.ts").includes("'products.bong': ProductsBong"));
  const block = read("types/generated/contentTypes.d.ts").match(/interface ApiBongBong [\s\S]*?\n}\n/)?.[0];
  assert.ok(block, "ApiBongBong is missing");
  for (const field of ["heightCm", "jointSize", "diameterMm"]) {
    assert.ok(block.includes(`${field}:`), field);
  }
});
