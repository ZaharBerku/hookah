import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { jointSourceOf, listableJointRows, selectJointItems, MAX_JOINT_ITEMS } =
  load(resolve(src, "lib/jointFit.ts"));

const relation = (attributes) => ({ data: { attributes } });
const source = ({
  category = "bong",
  type = "shlify",
  joint = "j18"
} = {}) => ({
  category: relation({ name: category }),
  type: relation({ slugType: type }),
  currentProduct: { bong: relation({ jointSize: joint }) }
});
const row = (compositeId, overrides = {}) => ({
  attributes: {
    name: `Bong ${compositeId}`,
    numberOf: 3,
    price: 1200,
    discount: null,
    compositeId,
    brand: relation({ slug: "boost" }),
    category: relation({ name: "bong" }),
    type: relation({ slugType: "bonhy" }),
    previewImage: relation({
      url: "https://cdn.test/full.webp",
      formats: { w200: { url: "https://cdn.test/w200.webp" } }
    }),
    ...overrides
  }
});

test("a part lists bongs and a bong lists parts of the same joint", () => {
  assert.deepEqual(jointSourceOf(source()), { joint: "j18", role: "part" });
  assert.deepEqual(jointSourceOf(source({ type: "bonhy", joint: "j14" })), {
    joint: "j14",
    role: "bong"
  });
});

test("a gravity bong has no joint section, whatever the case of its name", () => {
  for (const name of ["Водник скляний MISTIQ 35 см", "водник стеклянный"]) {
    assert.equal(jointSourceOf({ ...source({ type: "bonhy" }), name }), null);
  }
  assert.deepEqual(
    jointSourceOf({ ...source({ type: "bonhy" }), name: "Бонг скляний" }),
    { joint: "j18", role: "bong" }
  );
  assert.deepEqual(
    jointSourceOf({ ...source(), name: "Чаша для водника, шліф 18,8 мм" }),
    { joint: "j18", role: "part" }
  );
});

test("a part page does not list a gravity bong among its bongs", () => {
  const rows = [
    row("2011-bong", { name: "Бонг скляний MISTIQ 40 см" }),
    row("2022-bong", { name: "Водник скляний MISTIQ 35 см" })
  ];
  assert.deepEqual(
    listableJointRows(rows, "part").map((item) => item.attributes.compositeId),
    ["2011-bong"]
  );
  assert.equal(listableJointRows(rows, "bong").length, 2);
});

test("no joint section without a known joint or outside bongs and parts", () => {
  for (const attributes of [
    source({ joint: "other" }),
    source({ joint: null }),
    source({ joint: "toString" }),
    source({ type: "trubky" }),
    source({ category: "accessory" }),
    { ...source(), currentProduct: null },
    undefined
  ]) {
    assert.equal(jointSourceOf(attributes), null);
  }
});

test("only products in stock with a price and a route are listed", () => {
  const items = selectJointItems(
    [
      row("1-a"),
      row("2-sold-out", { numberOf: 0 }),
      row("3-no-price", { price: null }),
      row("4-no-brand", { brand: { data: null } }),
      row("1-a"),
      row("5-b", { discount: "10", previewImage: { data: null } })
    ],
    "uk"
  );
  assert.deepEqual(items, [
    {
      compositeId: "1-a",
      href: "/uk/bong/bonhy/boost/1-a",
      name: "Bong 1-a",
      imageUrl: "https://cdn.test/w200.webp",
      price: 1200,
      discount: null
    },
    {
      compositeId: "5-b",
      href: "/uk/bong/bonhy/boost/5-b",
      name: "Bong 5-b",
      imageUrl: null,
      price: 1200,
      discount: 10
    }
  ]);
});

test("the list stops at its limit", () => {
  const rows = Array.from({ length: MAX_JOINT_ITEMS + 3 }, (_, index) =>
    row(`${index + 1}-x`)
  );
  assert.equal(selectJointItems(rows, "ru").length, MAX_JOINT_ITEMS);
  assert.match(selectJointItems(rows, "ru")[0].href, /^\/ru\/bong\//);
});
