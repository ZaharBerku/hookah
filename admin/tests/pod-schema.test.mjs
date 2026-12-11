import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const readJson = (path) => JSON.parse(read(path));
const pod = () => readJson("src/api/pod/content-types/pod/schema.json").attributes;

const POD_RELATION = { type: "relation", relation: "oneToOne", target: "api::pod.pod" };
const SERIES = ["elfx", "s360", "t360", "ecoNano2", "ecoNanoPro"];

const assertEnum = (attribute, values) => {
  assert.equal(attribute?.type, "enumeration");
  assert.deepEqual([...attribute.enum].sort(), [...values].sort());
};

test("pod enums list their values", () => {
  const a = pod();
  assertEnum(a.battery, ["to1000", "from1000to1499", "from1500"]);
  assertEnum(a.power, ["to20", "from21to40", "from41"]);
  assertEnum(a.activation, ["draw", "button", "both"]);
  assertEnum(a.drawType, ["mtl", "rdl", "dtl"]);
  assertEnum(a.charging, ["typeC", "microUsb"]);
  assertEnum(a.series, SERIES);
  assertEnum(a.compatibleSeries, SERIES);
});

test("pod has no defaults on buckets and flags", () => {
  const a = pod();
  for (const name of ["battery", "power", "screen", "airflow"]) assert.equal(a[name].default, undefined, name);
});

test("pod carries typed numeric fields", () => {
  const a = pod();
  for (const name of ["batteryMah", "powerW"]) {
    assert.equal(a[name].type, "integer", name);
    assert.equal(a[name].min, 1, name);
  }
  for (const name of ["cartridgeMl", "resistanceOhm"]) {
    assert.equal(a[name].type, "decimal", name);
    assert.equal(a[name].min, 0, name);
  }
  assert.equal(a.supportedOhm.type, "string");
  assert.equal(a.kit.type, "text");
});

test("only the pod name and kit are localized", () => {
  for (const [name, attribute] of Object.entries(pod())) {
    assert.equal(attribute.pluginOptions?.i18n?.localized, name === "name" || name === "kit", name);
  }
});

test("the product pod component points at one pod", () => {
  const path = "src/components/products/pod.json";
  assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${path} is missing`);
  const component = readJson(path);
  assert.equal(component.collectionName, "components_products_pods");
  assert.deepEqual(component.attributes, { pod: POD_RELATION });
});

test("the product dynamic zone accepts the pod component last", () => {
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

test("the current product container links a pod next to the existing relations", () => {
  const { attributes } = readJson("src/components/products/hookah.json");
  assert.deepEqual(attributes.pod, POD_RELATION);
  for (const name of ["hookah", "tobacco", "coal", "accessory", "bong"]) {
    assert.deepEqual(attributes[name], { type: "relation", relation: "oneToOne", target: `api::${name}.${name}` });
  }
});

test("generated types know the pod component and fields", () => {
  assert.ok(read("types/generated/components.d.ts").includes("'products.pod': ProductsPod"));
  const block = read("types/generated/contentTypes.d.ts").match(/interface ApiPodPod [\s\S]*?\n}\n/)?.[0];
  assert.ok(block, "ApiPodPod is missing");
  for (const field of ["batteryMah", "compatibleSeries"]) assert.ok(block.includes(`${field}:`), field);
});
