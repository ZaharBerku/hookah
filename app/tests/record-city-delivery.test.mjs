import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const script = new URL("../scripts/record-city-delivery.mjs", import.meta.url);
const snapshot = join(src, "utils/catalog/cityDelivery.json");
const recorded = JSON.parse(readFileSync(snapshot, "utf8"));

test("import is inert and only updated cities acquire a new date", async (t) => {
  assert.ok(
    readFileSync(script, "utf8").includes("import.meta.main"),
    "Missing import.meta.main guard for mergeRecording"
  );
  const before = readFileSync(snapshot, "utf8");
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected request")
  );
  const { mergeRecording } = await import(script);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(readFileSync(snapshot, "utf8"), before);

  const previous = structuredClone({
    ...recorded,
    recordedAt: "2026-12-11",
    cities: { kyiv: recorded.cities.kyiv }
  });
  const lutsk = structuredClone(recorded.cities.kharkiv);
  delete previous.cities.kyiv.recordedAt;
  delete lutsk.recordedAt;
  const next = mergeRecording(previous, { lutsk }, "2026-12-22");
  assert.equal(next.recordedAt, "2026-12-11");
  assert.equal(next.sender, recorded.sender);
  assert.deepEqual(next.parcels, recorded.parcels);
  assert.deepEqual(next.cities.kyiv, previous.cities.kyiv);
  assert.equal(next.cities.lutsk.recordedAt, "2026-12-22");
  assert.equal(previous.cities.lutsk, undefined);
  assert.equal(lutsk.recordedAt, undefined);

  const load = createLoader({ "./cityDelivery.json": next });
  const { cityDeliveryOf } = load(join(src, "utils/catalog/cityDelivery.ts"));
  assert.equal(cityDeliveryOf("coal", "lutsk").recordedAt, "2026-12-22");
  assert.equal(cityDeliveryOf("coal", "kyiv").recordedAt, "2026-12-11");
});

function stubNova() {
  const { scenario, sentinel } = process.env;
  let elapsed = 0;
  let lastCall = -1000;
  globalThis.setTimeout = (resolve, delay) => {
    elapsed += delay;
    resolve();
  };
  globalThis.fetch = async (url, options) => {
    const {
      calledMethod,
      methodProperties: props,
      apiKey
    } = JSON.parse(options.body);
    console.log(calledMethod);
    if (
      String(url) !== "https://api.novaposhta.ua/v2.0/json/" ||
      options.redirect !== "error" ||
      apiKey !== sentinel ||
      elapsed - lastCall < 1000
    )
      throw new Error("unexpected request");
    lastCall = elapsed;
    if (scenario === "network") throw new Error(sentinel);
    if (scenario === "failure")
      return Response.json({ success: false, errors: [sentinel] });

    let data;
    if (calledMethod === "getCities") {
      const kyiv = props.FindByString === "Київ";
      data = [
        {
          Description: props.FindByString,
          AreaDescription:
            kyiv || scenario === "area" ? "Київська" : "Харківська",
          SettlementTypeDescription: scenario === "type" ? "село" : "місто",
          Ref: kyiv
            ? "8d5a980d-391c-11dd-90d9-001a92567626"
            : "db5c88e0-391c-11dd-90d9-001a92567626"
        }
      ];
    } else if (calledMethod === "getDocumentPrice") {
      const courier = props.ServiceType === "WarehouseDoors";
      data =
        courier && scenario === "missing"
          ? [{}]
          : [{ Cost: courier ? 152.5 : 92.5 }];
    } else if (calledMethod === "getDocumentDeliveryDate") {
      const [day, month, year] = props.DateTime.split(".").map(Number);
      const date = new Date(Date.UTC(year, month - 1, day + 2));
      data = [
        {
          DeliveryDate: {
            date: scenario === "date" ? "invalid" : date.toISOString()
          }
        }
      ];
    } else if (calledMethod === "getWarehouses") {
      const total = scenario === "empty" ? 0 : 673;
      const size = scenario === "small pages" ? 100 : Number(props.Limit);
      const page = Number(props.Page);
      const start =
        scenario === "repeated page" && page === 2 ? 0 : (page - 1) * size;
      const end =
        scenario === "truncated" && page > 1
          ? start
          : Math.min(start + size, total);
      data = Array.from({ length: end - start }, (_, index) => {
        const id = start + index;
        return {
          Ref: String(scenario === "duplicate point" && id === 500 ? 499 : id),
          CityRef:
            scenario === "wrong city" && id === 600 ? "other" : props.CityRef,
          CategoryOfWarehouse:
            id < 27 ? "Branch" : id < 645 ? "Postomat" : "DropOff",
          WarehouseStatus: "Working",
          PostMachineType:
            id >= 27 && id < 200 ? "ForResidentsOfEntrance" : undefined
        };
      });
      return Response.json({
        success: true,
        data,
        info: { totalCount: String(total) }
      });
    } else throw new Error("unknown method");
    return Response.json({ success: true, data });
  };
}

const run = (t, scenario, only = "kharkiv") => {
  const root = mkdtempSync(join(tmpdir(), "city-delivery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  const catalog = join(root, "src/utils/catalog");
  mkdirSync(scripts);
  mkdirSync(catalog, { recursive: true });
  const cli = join(scripts, "record-city-delivery.mjs");
  copyFileSync(script, cli);
  const registry = JSON.parse(
    readFileSync(new URL("nova-cities.uk.json", script), "utf8")
  );
  const cities = registry.filter(({ slug }) =>
    ["kyiv", "kharkiv"].includes(slug)
  );
  writeFileSync(join(scripts, "nova-cities.uk.json"), JSON.stringify(cities));
  const previous = structuredClone(recorded);
  previous.cities.kyiv.days.branch = 3;
  previous.cities.kharkiv.recordedAt = "2026-12-12";
  if (scenario === "sender") previous.sender = "lviv";
  if (scenario === "parcels") previous.parcels.coal.weight = 5;
  const input = join(catalog, "cityDelivery.json");
  const original = JSON.stringify(previous);
  writeFileSync(input, original);
  const full = scenario === "full";
  const output = full ? input : join(root, "out.json");
  if (!full) writeFileSync(output, "untouched");
  const preload = join(root, "preload.mjs");
  writeFileSync(preload, `(${stubNova.toString()})();`);
  const sentinel = "synthetic-secret";
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      "--import",
      preload,
      cli,
      ...(full ? [] : [`--only=${only}`, `--output=${output}`])
    ],
    {
      encoding: "utf8",
      env: {
        scenario,
        sentinel,
        NOVA_API_KEY: sentinel,
        NOVA_API: scenario === "origin" ? "https://example.org/" : ""
      }
    }
  );
  assert.ok(!(stdout + stderr).includes(sentinel));
  if (!full) assert.equal(readFileSync(input, "utf8"), original);
  return {
    status,
    stdout,
    stderr,
    previous,
    output: readFileSync(output, "utf8")
  };
};

test("a subset leaves Kyiv and all other unrequested cities untouched", (t) => {
  const { status, previous, output, stderr, stdout } = run(t, "subset");
  assert.equal(stdout.match(/getDocumentPrice/g)?.length, 10);
  assert.equal(stdout.match(/getDocumentDeliveryDate/g)?.length, 10);
  assert.equal(status, 0, stderr);
  const next = JSON.parse(output);
  assert.match(next.cities.kharkiv.recordedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(next.cities.kharkiv.recordedAt, "2026-12-12");
  assert.deepEqual(next.cities.kharkiv.prices.coal, {
    branch: 92.5,
    courier: 152.5
  });
  assert.deepEqual(next.cities.kharkiv.days, { branch: 2, courier: 2 });
  next.cities.kharkiv = previous.cities.kharkiv;
  assert.deepEqual(next, previous);
});

for (const [scenario, pages] of [
  ["500 + 173", 2],
  ["small pages", 7]
]) {
  test(`collects all 673 warehouse records with ${scenario}`, (t) => {
    const { status, output, stdout, stderr } = run(t, scenario);
    assert.equal(status, 0, stderr);
    assert.equal(stdout.match(/getWarehouses/g)?.length, pages);
    const city = JSON.parse(output).cities.kharkiv;
    assert.equal(city.branches, 27);
    assert.equal(city.postomats, 445);
  });
}

test("a full refresh drops old dates and applies the Kyiv override", (t) => {
  const { status, output, stderr } = run(t, "full");
  assert.equal(status, 0, stderr);
  const next = JSON.parse(output);
  assert.deepEqual(Object.keys(next.cities), ["kyiv", "kharkiv"]);
  assert.deepEqual(next.cities.kyiv.days, { branch: 1, courier: 1 });
  assert.equal(next.cities.kharkiv.recordedAt, undefined);
  assert.notEqual(next.recordedAt, "2026-12-11");
});

for (const [scenario, only] of [
  ["unknown", "unknown"],
  ["duplicate", "kyiv,kyiv"],
  ["area", "kyiv,kharkiv"],
  ["type"],
  ["missing"],
  ["date"],
  ["empty"],
  ["truncated"],
  ["repeated page"],
  ["wrong city"],
  ["duplicate point"],
  ["sender"],
  ["parcels"],
  ["failure"],
  ["network"],
  ["origin"]
]) {
  test(`rejects ${scenario} without replacing output or leaking credentials`, (t) => {
    const { status, output, stdout } = run(t, scenario, only);
    assert.equal(status, 1);
    assert.equal(output, "untouched");
    if (scenario === "area") assert.match(stdout, /getWarehouses\ngetCities/);
    if (scenario === "failure" || scenario === "network")
      assert.equal(stdout.match(/getCities/g)?.length, 3);
    if (
      ["unknown", "duplicate", "sender", "parcels", "origin"].includes(scenario)
    )
      assert.equal(stdout, "");
  });
}
