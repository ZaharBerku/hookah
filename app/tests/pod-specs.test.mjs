import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { podSpecRows, withSpecRows, podCardLine, hasCardPodLine } = load(
  resolve(src, "utils/catalog/podSpecs.ts")
);
const { buildProductJsonLd } = load(resolve(src, "utils/seo/productJsonLd.ts"));

const messages = (locale) =>
  JSON.parse(
    readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), "utf8")
  );
const uk = messages("uk");
const ru = messages("ru");
const textsOf = (m) => ({ specs: m.Pod.Specs, units: m.Product.Units });
const labels = uk.Pod.Specs.labels;

const elfx = {
  batteryMah: 1000,
  powerW: 30,
  cartridgeMl: 3,
  supportedOhm: "0,6–0,8",
  activation: "draw",
  screen: false,
  airflow: true,
  drawType: "mtl",
  charging: "typeC",
  series: "elfx"
};
const cartridge = {
  resistanceOhm: 0.8,
  cartridgeMl: 3,
  compatibleSeries: "elfx"
};

test("a pod yields rows in the fixed order with units", () => {
  const rows = podSpecRows(elfx, textsOf(uk), "uk");
  assert.deepEqual(rows.slice(0, 3), [
    { key: labels.battery, value: "1000 мАг" },
    { key: labels.power, value: "30 Вт" },
    { key: labels.cartridgeMl, value: "3 мл" }
  ]);
  assert.equal(
    rows.some((r) => r.key === labels.resistanceOhm),
    false
  );
  assert.deepEqual(
    rows.map((r) => r.key),
    [
      labels.battery,
      labels.power,
      labels.cartridgeMl,
      labels.supportedOhm,
      labels.activation,
      labels.screen,
      labels.airflow,
      labels.drawType,
      labels.charging
    ]
  );
  const value = (key) => rows.find((r) => r.key === key).value;
  assert.equal(value(labels.activation), uk.Pod.Specs.values.activation.draw);
  assert.equal(value(labels.screen), uk.Pod.Specs.no);
  assert.equal(value(labels.airflow), uk.Pod.Specs.yes);
  assert.equal(value(labels.charging), uk.Pod.Specs.values.charging.typeC);
});

test("a cartridge shows the resistance with a decimal comma and its series", () => {
  const rows = podSpecRows(cartridge, textsOf(uk), "uk");
  assert.deepEqual(rows, [
    { key: labels.cartridgeMl, value: "3 мл" },
    { key: labels.resistanceOhm, value: "0,8 Ом" },
    { key: labels.compatibleSeries, value: "ELFX" }
  ]);
});

test("Russian rows use Russian labels and units", () => {
  const rows = podSpecRows(elfx, textsOf(ru), "ru");
  assert.deepEqual(rows[0], {
    key: ru.Pod.Specs.labels.battery,
    value: "1000 мАч"
  });
});

test("missing and null fields are skipped", () => {
  assert.deepEqual(podSpecRows(null, textsOf(uk), "uk"), []);
  assert.deepEqual(podSpecRows(undefined, textsOf(uk), "uk"), []);
  assert.deepEqual(
    podSpecRows({ batteryMah: null, powerW: 20 }, textsOf(uk), "uk"),
    [{ key: labels.power, value: "20 Вт" }]
  );
});

test("typed rows replace same-key details without mutating the input", () => {
  const rows = podSpecRows(elfx, textsOf(uk), "uk");
  const product = {
    details: [
      { key: labels.battery, value: "x" },
      { key: "Колір", value: "чорний" }
    ]
  };
  const snapshot = structuredClone(product);
  const merged = withSpecRows(product, rows);
  assert.deepEqual(product, snapshot);
  assert.equal(
    merged.details.filter((d) => d.key === labels.battery).length,
    1
  );
  assert.deepEqual(merged.details[0], {
    key: labels.battery,
    value: "1000 мАг"
  });
  assert.deepEqual(merged.details.at(-1), { key: "Колір", value: "чорний" });
});

test("withSpecRows works for a product without details", () => {
  const rows = [{ key: "a", value: "b" }];
  assert.deepEqual(withSpecRows({}, rows).details, rows);
});

test("the JSON-LD additionalProperty matches the table", () => {
  const rows = podSpecRows(elfx, textsOf(uk), "uk");
  const product = withSpecRows(
    { compositeId: "1-x", numberOf: 3, price: 100, details: [] },
    rows
  );
  const { additionalProperty } = buildProductJsonLd({
    product,
    locale: "uk",
    name: "Pod",
    description: "d",
    image: "https://images.example/p.png",
    brandName: "Elf Bar",
    url: "https://hookahstore.com.ua/uk/pod/pod-systemy/elf-bar/1-x"
  });
  assert.deepEqual(additionalProperty[0], {
    "@type": "PropertyValue",
    name: labels.battery,
    value: "1000 мАг"
  });
  assert.equal(additionalProperty.length, rows.length);
});

test("the card line summarises pods and cartridges only", () => {
  const units = uk.Product.Units;
  const wrap = (pod) => ({
    currentProduct: { pod: { data: { attributes: pod } } }
  });
  assert.equal(
    podCardLine(wrap({ batteryMah: 1000, powerW: 30, cartridgeMl: 3 }), units),
    "1000 мАг · 30 Вт · 3 мл"
  );
  assert.equal(
    podCardLine(wrap({ resistanceOhm: 0.8, cartridgeMl: 3 }), units),
    "0,8 Ом · 3 мл"
  );
  assert.equal(
    podCardLine(
      { product: [{ weight: { data: { attributes: { size: 100 } } } }] },
      units
    ),
    undefined
  );
  assert.equal(podCardLine({}, units), undefined);
  assert.equal(podCardLine(null, units), undefined);
});

test("only a card with pod numbers asks for the line", () => {
  const wrap = (pod) => ({
    currentProduct: { pod: { data: { attributes: pod } } }
  });
  assert.equal(hasCardPodLine(wrap({ powerW: 30 })), true);
  assert.equal(hasCardPodLine(wrap({})), false);
  assert.equal(hasCardPodLine({ currentProduct: {} }), false);
  assert.equal(
    hasCardPodLine({
      product: [{ pod: { data: { attributes: { powerW: 30 } } } }]
    }),
    false
  );
});
