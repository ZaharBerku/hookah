import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { branchCity, branchLabel, branchRef, settlementCity, staysInCity } =
  load(resolve(src, "lib/branchMap.ts"));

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

const NOVE_BRANCH = "0e4c8773-ffad-11e8-ad0d-005056b24375";
const NOVE_SETTLEMENT = "0e7dda98-4b3a-11e4-ab6d-005056801329";
const NOVE_CITY = "b8515b0a-f6dd-11e8-ad0d-005056b24375";

const noveDivision = {
  name: "Відділення №1 (до 30 кг на одне місце): вул. Кочергіна, 2а",
  externalId: NOVE_BRANCH,
  address:
    "08168, Україна, Київська область, Києво-Святошинський район, село Нове, Кочергіна, 2а",
  addressParts: { city: "село Нове", region: "Києво-Святошинський район" }
};

const noveKyiv = {
  label: "с. Нове, Києво-Святошинський р-н, Київська обл.",
  value: NOVE_SETTLEMENT,
  deliveryCity: NOVE_CITY,
  name: "Нове",
  area: "Київська"
};

test("the carrier's own branch id is read from a map branch", () => {
  assert.equal(branchRef(noveDivision), NOVE_BRANCH);
  assert.equal(branchRef({ externalId: "4820" }), null);
  assert.equal(branchRef({ externalId: 4820 }), null);
  assert.equal(branchRef({}), null);
});

test("a branch record names the exact settlement it belongs to", () => {
  assert.deepEqual(
    settlementCity({
      SettlementRef: NOVE_SETTLEMENT,
      SettlementDescription: "Нове",
      SettlementTypeDescription: "село",
      SettlementRegionsDescription: "Києво-Святошинський",
      SettlementAreaDescription: "Київська",
      CityRef: NOVE_CITY
    }),
    {
      label: "село Нове, Києво-Святошинський, Київська",
      value: NOVE_SETTLEMENT,
      deliveryCity: NOVE_CITY,
      name: "Нове",
      area: "Київська"
    }
  );
});

test("a city without a district is labelled by its name and region", () => {
  assert.equal(
    settlementCity({
      SettlementRef: NOVE_SETTLEMENT,
      SettlementDescription: "Київ",
      SettlementTypeDescription: "місто",
      SettlementRegionsDescription: "",
      SettlementAreaDescription: "Київська",
      CityRef: NOVE_CITY
    }).label,
    "місто Київ, Київська"
  );
});

test("an incomplete branch record gives no settlement", () => {
  const record = {
    SettlementRef: NOVE_SETTLEMENT,
    SettlementDescription: "Нове",
    CityRef: NOVE_CITY
  };
  assert.equal(settlementCity({ ...record, SettlementRef: "" }), null);
  assert.equal(settlementCity({ ...record, CityRef: "oops" }), null);
  assert.equal(settlementCity({ ...record, SettlementDescription: " " }), null);
  assert.equal(settlementCity(undefined), null);
  assert.equal(settlementCity("oops"), null);
});

test("a branch in the chosen settlement keeps the city as it is", () => {
  assert.equal(staysInCity(noveKyiv, noveDivision), true);
  assert.equal(
    staysInCity(
      {
        label: "м. Львів, Львівська обл.",
        value: "a",
        deliveryCity: "b",
        name: "Львів",
        area: "Львівська"
      },
      {
        address:
          "79018, Україна, Львівська область, місто Львів, Городоцька, 359",
        addressParts: { city: "місто Львів", region: "Львівська область" }
      }
    ),
    true
  );
});

test("a namesake in another region or district is a different city", () => {
  assert.equal(
    staysInCity(noveKyiv, {
      address:
        "81000, Україна, Львівська область, Яворівський район, село Нове",
      addressParts: { city: "село Нове", region: "Яворівський район" }
    }),
    false
  );
  assert.equal(
    staysInCity(noveKyiv, {
      address: "08000, Україна, Київська область, Бучанський район, село Нове",
      addressParts: { city: "село Нове", region: "Бучанський район" }
    }),
    false
  );
});

test("another settlement is never taken for the chosen one", () => {
  assert.equal(
    staysInCity(noveKyiv, {
      address: "08168, Україна, Київська область, село Новеньке",
      addressParts: { city: "село Новеньке" }
    }),
    false
  );
  assert.equal(staysInCity(noveKyiv, { addressParts: {} }), false);
  assert.equal(staysInCity(noveKyiv, {}), false);
});

test("the city shown for an unmatched branch carries its district", () => {
  assert.equal(
    branchCity(noveDivision),
    "село Нове, Києво-Святошинський район"
  );
  assert.equal(branchCity({ addressParts: { city: " Нове " } }), "Нове");
  assert.equal(branchCity({ addressParts: { region: "Львівська" } }), "");
  assert.equal(branchCity({}), "");
});
