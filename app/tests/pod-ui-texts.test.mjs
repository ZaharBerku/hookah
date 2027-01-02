import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

const get = (obj, path) => path.split(".").reduce((o, k) => o?.[k], obj);

const KEYS = [
  "Breadcrumb.pod",
  "Breadcrumb.pod-systemy",
  "Breadcrumb.kartrydzhi",
  "Delivery.adultsOnly",
  "Product.Units.mah",
  "Product.Units.w",
  "Product.Units.ml",
  "Product.Units.ohm",
  ...[
    "battery",
    "power",
    "cartridgeMl",
    "resistanceOhm",
    "supportedOhm",
    "activation",
    "screen",
    "airflow",
    "drawType",
    "charging",
    "compatibleSeries",
    "kit"
  ].map((k) => `Pod.Specs.labels.${k}`),
  ...["draw", "button", "both"].map((k) => `Pod.Specs.values.activation.${k}`),
  ...["mtl", "rdl", "dtl"].map((k) => `Pod.Specs.values.drawType.${k}`),
  ...["typeC", "microUsb"].map((k) => `Pod.Specs.values.charging.${k}`),
  ...["elfx", "s360", "t360", "ecoNano2", "ecoNanoPro"].map(
    (k) => `Pod.Specs.values.series.${k}`
  ),
  "Pod.Specs.yes",
  "Pod.Specs.no"
];

const strings = (value) =>
  typeof value === "string"
    ? [value]
    : Object.values(value ?? {}).flatMap(strings);

for (const locale of ["uk", "ru"]) {
  const messages = JSON.parse(
    readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
  );

  test(`${locale}: every pod text key exists`, () => {
    for (const key of KEYS) {
      assert.equal(typeof get(messages, key), "string", key);
      assert.ok(get(messages, key).length > 0, key);
    }
  });

  test(`${locale}: the pod menu entry has the two type links`, () => {
    const entry = messages.Nav.menu.find((item) => item.link === "/pod");
    assert.equal(entry.name, messages.Breadcrumb.pod);
    assert.equal(
      entry.name,
      locale === "uk" ? "Под-системи та картриджі" : "Под-системы и картриджи"
    );
    assert.equal(
      entry.list[0].name,
      locale === "uk" ? "Под-системи" : "Под-системы"
    );
    assert.deepEqual(entry.list, [
      { name: messages.Breadcrumb["pod-systemy"], link: "/pod/pod-systemy" },
      { name: messages.Breadcrumb.kartrydzhi, link: "/pod/kartrydzhi" }
    ]);
    assert.equal(messages.Nav.menu.at(-1), entry);
  });

  test(`${locale}: the adults-only line renders only when asked`, () => {
    const { DeliveryInfo } = createLoader({
      "next-intl": {
        useTranslations: (namespace) =>
          createTranslator({ locale, messages, namespace })
      },
      "@/componets/atoms/Icon": { Icon: () => null },
      "@/utils/navigation": {
        Link: ({ href, children }) =>
          React.createElement("a", { href }, children)
      }
    })(resolve(src, "componets/molecules/DeliveryInfo/index.tsx"));
    const line = messages.Delivery.adultsOnly;
    assert.ok(
      renderToStaticMarkup(
        React.createElement(DeliveryInfo, { adultsOnly: true })
      ).includes(line)
    );
    assert.ok(
      !renderToStaticMarkup(React.createElement(DeliveryInfo)).includes(line)
    );
  });
}

test("ru pod texts have no Ukrainian letters", () => {
  const messages = JSON.parse(
    readFileSync(resolve(src, "../messages/ru.json"), "utf8")
  );
  for (const text of [
    ...strings(messages.Pod),
    ...KEYS.filter((k) => !k.startsWith("Pod.")).map((k) => get(messages, k)),
    ...strings(messages.Nav.menu.find((item) => item.link === "/pod"))
  ]) {
    assert.doesNotMatch(text, /[іїєґІЇЄҐ]/, text);
  }
});

test("pod texts avoid promotional words", () => {
  for (const locale of ["uk", "ru"]) {
    const messages = JSON.parse(
      readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
    );
    for (const text of strings(messages.Pod)) {
      assert.doesNotMatch(
        text,
        /найкращ|хіт|вигідн|лучш|хит|выгодн|знижк|скидк/i,
        text
      );
    }
  }
});
