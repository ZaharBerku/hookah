import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { branchCity, branchLabel, pickSettlement, sameCity } = load(
  resolve(src, "lib/branchMap.ts")
);

test("a branch picked on the map is stored under its full name", () => {
  assert.equal(
    branchLabel({
      name: " Відділення №1: вул. Городоцька, 359 ",
      shortName: "Відділення №1",
      displayAddress: "Львів, Городоцька, 359"
    }),
    "Відділення №1: вул. Городоцька, 359"
  );
});

test("a branch without a full name falls back to its short name and address", () => {
  assert.equal(
    branchLabel({ shortName: "Поштомат №1414", displayAddress: "Назарука, 1" }),
    "Поштомат №1414, Назарука, 1"
  );
  assert.equal(branchLabel({ displayAddress: "Назарука, 1" }), "Назарука, 1");
  assert.equal(branchLabel({}), "");
});

test("a branch name never exceeds the order field", () => {
  assert.equal(branchLabel({ name: "я".repeat(400) }).length, 300);
});

test("the same city is recognised across prefixes, case and apostrophes", () => {
  assert.equal(sameCity("м. Львів", "львів"), true);
  assert.equal(
    sameCity("Кам'янець-Подільський", "Кам’янець-Подільський"),
    true
  );
  assert.equal(sameCity("с. Нове", "Нове"), true);
  assert.equal(sameCity("смт Нове", "НОВЕ"), true);
  assert.equal(sameCity("Львів", "Львівка"), false);
  assert.equal(sameCity("", ""), false);
});

const settlement = (name, area, ref) => ({
  Present: `с. ${name}, ${area} обл.`,
  MainDescription: name,
  Area: area,
  Ref: ref,
  DeliveryCity: `${ref}-city`
});

test("a single settlement with the branch's city name is taken", () => {
  const addresses = [
    settlement("Львівка", "Київська", "a"),
    settlement("Львів", "Львівська", "b")
  ];
  assert.equal(pickSettlement(addresses, "Львів").Ref, "b");
});

test("the region decides between settlements that share a name", () => {
  const addresses = [
    settlement("Нове", "Київська", "a"),
    settlement("Нове", "Львівська", "b")
  ];
  assert.equal(pickSettlement(addresses, "Нове", "Львівська область").Ref, "b");
  assert.equal(pickSettlement(addresses, "Нове", "львівська").Ref, "b");
});

test("no settlement is guessed when the name is ambiguous or absent", () => {
  const addresses = [
    settlement("Нове", "Київська", "a"),
    settlement("Нове", "Львівська", "b")
  ];
  assert.equal(pickSettlement(addresses, "Нове"), undefined);
  assert.equal(pickSettlement(addresses, "Нове", "Одеська"), undefined);
  assert.equal(pickSettlement(addresses, "Старе"), undefined);
  assert.equal(pickSettlement(undefined, "Нове"), undefined);
});

test("the city shown for an unmatched branch carries its region", () => {
  assert.equal(
    branchCity({ addressParts: { city: "Нове", region: "Львівська" } }),
    "Нове, Львівська"
  );
  assert.equal(branchCity({ addressParts: { city: " Нове " } }), "Нове");
  assert.equal(branchCity({ addressParts: { region: "Львівська" } }), "");
  assert.equal(branchCity({}), "");
});
