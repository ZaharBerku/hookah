import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { assess, observe } = require("../src/order-tracking/evidence");
const { getDocuments, phoneOf } = require("../src/order-tracking/nova");
const { trackingConfig } = require("../src/order-tracking/sync");
const { progressOf } = require("../src/order-tracking/progress");
const config = require("../config/order-tracking");

const at = Date.parse("2026-12-20T10:00:00Z");
const order = {
  createdAt: "2026-12-18T09:00:00Z", name: "Test", lastName: "User",
  phoneNumber: "+380 50 000 00 00", address: "м. Київ, Київська обл.", department: "Відділення №42",
};
const ttn = "99999999999991";
const phone = "380500000000";
const row = {
  Number: ttn, PhoneRecipient: phone, StatusCode: "9", Status: "Відправлення отримано",
  OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "", DateCreated: "18-12-2026 11:00:00",
  RecipientDateTime: "20.12.2026 12:00:00", RecipientFullName: "User Test Other",
  CityRecipient: "Київ", WarehouseRecipientNumber: "42", PossibilityLightReturn: true, PartialReturnGoods: [],
};
const assessWith = (fields) => assess(order, { ...row, ...fields }, at);
const request = { shipments: [{ ttn }], apiKey: "test-only", phoneNumber: order.phoneNumber };

test("tracking is opt-in and live requires separate verification and a private key", () => {
  const read = (env) => trackingConfig({ config: { get: () => config({ env: (key, fallback) => env[key] ?? fallback }) } });
  const live = { ORDER_TRACKING_MODE: "live", ORDER_TRACKING_NOVA_API_KEY: "local" };
  const verified = { ORDER_TRACKING_VERIFIED: "own-and-partner" };
  assert.equal(read({}).mode, "off");
  assert.equal(read(live).mode, "off");
  assert.equal(read({ ...verified, ORDER_TRACKING_MODE: "live", NEXT_PUBLIC_NOVA_API_KEY: "other" }).mode, "off");
  assert.equal(read({ ...live, ...verified, ORDER_TRACKING_MODE: "LIVE" }).mode, "off");
  assert.equal(read({ ...live, ...verified }).mode, "live");
  assert.equal(read({ ...live, ORDER_TRACKING_MODE: "dry-run" }).mode, "dry-run");
});

test("only receipt codes with a timely recipient collection on a direct document count", () => {
  for (const StatusCode of ["9", 9, 10, "11"]) {
    assert.deepEqual(assessWith({ StatusCode }), { stage: "delivered", identity: "matched" });
  }
  const noReceipt = { RecipientDateTime: "", Status: undefined };
  for (const StatusCode of [4, 41, "5", 6, 7, 8, "101"]) {
    assert.equal(assessWith({ ...noReceipt, StatusCode }).stage, "accepted");
  }
  assert.equal(assessWith({ ...noReceipt, StatusCode: 1 }).stage, "created");
  assert.equal(assessWith({
    ...noReceipt, StatusCode: "1", Status: "Відправник створив накладну, але ще не надав до відправки",
  }).stage, "created");
  for (const StatusCode of [2, 3, 12, 102, 103, 104, 105, 106, 111, 112, 500, "09", "9 ", "9.0", 9.1, [9], null, undefined]) {
    assert.ok(!["created", "accepted", "delivered"].includes(assessWith({ StatusCode }).stage));
  }
  for (const fields of [
    { StatusCode: 7 }, { Status: "Прибув на відділення" }, { Status: "Відправлення отримано після повернення" },
    { Status: "Відправлення отримано відправником" }, { Status: [row.Status] }, { PartialReturnGoods: [{}] },
    { RecipientDateTime: null, ActualDeliveryDate: row.RecipientDateTime },
    { RecipientDateTime: "20.12.2026 12:00:01" }, { RecipientDateTime: "18.12.2026 10:59:59" },
    { RecipientDateTime: "20-12.2026 12:00:00" }, { RecipientDateTime: row.DateCreated },
    { DateCreated: "18-12-2026 10:59:59" }, { DateCreated: "2026-12-20 12:00:01" },
    { DateCreated: undefined }, { RecipientDateTime: "31.11.2026 11:00:00" },
    { OwnerDocumentType: undefined }, { OwnerDocumentType: "Return" }, { OwnerDocumentNumber: ttn },
    { LastCreatedOnTheBasisDocumentType: "Redirecting" }, { CreatedOnTheBasis: ttn },
    { LightReturnNumber: ttn }, { IsLightReturn: true }, { Redelivery: "1" }, { PartialReturnGoods: true },
    { UndeliveryReasons: "refused" }, { LastCreatedOnTheBasisNumber: ttn },
  ]) {
    const result = assessWith(fields);
    assert.notEqual(result.stage, "delivered", JSON.stringify(fields));
    assert.notEqual(result.identity, "missing");
  }
});

const arrival = "Відправлення у місті Київ, орієнтовна доставка до ВІДДІЛЕННЯ-42 21-12. " +
  "Очікуйте додаткове повідомлення про прибуття.";

test("direct codes keep their stage across carrier label changes and omissions", () => {
  for (const [code, stage, ...variants] of [
    [4, "accepted", "Відправлення у місті Київ.", "Відправлення у с. Зелене", "Нова пошта прийняла відправлення"],
    [41, "accepted", "Відправлення у місті Київ.", "Відправлення у м. Київ."],
    [5, "accepted", "Відправлення прямує до м. Дніпро.", "Відправлення прямує до м. Дніпро"],
    [6, "accepted", arrival, "Відправлення у м. Чернівці. Очікуйте повідомлення про прибуття",
      "Відправлення у місті Чернівці. Очікуйте повідомлення про прибуття"],
    [7, "accepted", "Прибув у відділення", "Прибуло у відділення"],
    [8, "accepted", "Прибув на відділення (завантажено в Поштомат)", "Завантажено в поштомат"],
    [101, "accepted", "На шляху до одержувача", "Кур’єр прямує до одержувача"],
    [9, "delivered", row.Status, "Посилку отримано", "Відправлення отримано 19.12.2026"],
    [10, "delivered", row.Status, "Відправлення отримано 20.12.2026. Грошовий переказ відправлено."],
    [11, "delivered", row.Status, "Відправлення отримано 20.12.2026. Грошовий переказ видано одержувачу."],
  ]) {
    const RecipientDateTime = stage === "delivered" ? row.RecipientDateTime : "";
    for (const StatusCode of [code, String(code)]) {
      for (const Status of [...variants, undefined, null, "  ", "Невідомий стан", "New update #2 • " + "…".repeat(300)]) {
        const fields = { StatusCode, Status, RecipientDateTime };
        assert.deepEqual(assessWith(fields), { stage, identity: "matched" }, `${code}: ${Status}`);
        assert.equal(assessWith({ ...fields, RecipientDateTime: RecipientDateTime ? "" : row.RecipientDateTime }).stage, "unknown");
      }
      assert.equal(assessWith({ StatusCode, RecipientDateTime, Status: {} }).stage, "unknown");
    }
  }
});

test("an explicit contradiction withholds only the current receipt", () => {
  for (const Status of [
    "Відправлення отримано частково", "Відправлення отримано. Не повністю", "Частково отримано", "Отримано частково",
    "Відправлення отримано невідомо ким", "Відправлення отримано після повернення",
    "Відправлення отримано відправником", "Відправлення не отримано", "Не отримано відправником", "Не отримано",
    "Відправлення у відділенні", "Відправлення не прийнято до відправки",
    "Прибув на відділення", "Відправлення очікує на отримувача", "Відмовився від отримання",
    "Відправлення не отримано одержувачем", "Відправлення у відділенні. Одержувач відмовився від отримання",
    "Відправлення повернуто", "Оформлено накладну, очікуємо передачі відправлення",
  ]) {
    for (const StatusCode of [9, 10, 11]) {
      const held = assessWith({ Status, StatusCode });
      assert.ok(["linked", "unknown"].includes(held.stage), Status);
      assert.deepEqual(assess(order, row, at, held), { stage: "delivered", identity: "matched" });
    }
  }
  for (const Status of ["Часткове повернення товару", "Частину посилки повернено", "Відправлення частково повернуто"]) {
    assert.equal(assessWith({ StatusCode: 106, Status }).stage, "linked");
    assert.equal(assessWith({ StatusCode: 106, Status, PartialReturnGoods: [{}] }).stage, "return");
  }
});

test("a numeric date cannot hide a denial of handoff or provide a collection time", () => {
  for (const StatusCode of [4, 41, 5, 6, 7, 8, 101]) {
    const transit = { StatusCode, RecipientDateTime: "" };
    for (const Status of [
      "Відправлення не прийнято 20.12.2026", "Не передано 20.12.2026 12:13.",
      "Відправник створив накладну, але ще не надав до відправки (20.12.2026 12:13:14)",
    ]) {
      const held = assessWith({ ...transit, Status });
      assert.equal(held.stage, "linked", Status);
      const fresh = { ...row, ...transit, Status: "Відправлення у с. Зелене 20.12.2026" };
      assert.equal(assess(order, fresh, at, held).stage, "accepted");
    }
  }
  const Status = "Відправлення отримано (20.12.2026 11:30:00)";
  assert.equal(assessWith({ Status, RecipientDateTime: "" }).stage, "unknown");
});

test("a dated contradiction pauses a direct receipt until the next clean observation", () => {
  for (const StatusCode of [9, 10, 11]) {
    for (const Status of [
      "Відправлення отримано частково (20.12.2026 12:13:14). Грошовий переказ відправлено.",
      "Відправлення не отримано 20.12.2026", "Відправлення отримано відправником 20.12.2026 12:13",
      "Одержувач відмовився від отримання 20-12-2026.", "Прибув на відділення 20.12.2026",
      "Відправлення очікує на отримувача до 20.12.2026", "Відправлення повернуто (20.12.2026)",
      "Відправлення не отримано(2026-12-20 12:13:14)", "Відправлення не отримано20.12.2026 12:13",
    ]) {
      const held = assessWith({ StatusCode, Status });
      assert.equal(held.stage, "linked", Status);
      assert.equal(assess(order, { ...row, StatusCode }, at, held).stage, "delivered");
    }
  }
});

test("arrival notices only contradict receipt codes even with a trailing date", () => {
  for (const label of ["Прибуло у відділення", "Прибув на відділення (завантажено в Поштомат)"]) {
    for (const Status of [label, label + " 20.12.2026 11:01:02", label + " (20.12.2026, 11:01)"]) {
      for (const StatusCode of [4, 7, 8]) {
        assert.equal(assessWith({ StatusCode, Status, RecipientDateTime: "" }).stage, "accepted");
      }
      for (const StatusCode of [9, 10, 11]) {
        const held = assessWith({ StatusCode, Status });
        assert.equal(held.stage, "linked", Status);
        assert.equal(assess(order, { ...row, StatusCode, Status: undefined }, at, held).stage, "delivered");
      }
    }
  }
});

test("a comma in a carrier timestamp preserves explicit holds and ordinary transfer notes", () => {
  const timestamp = " (20.12.2026, 11:01:02)";
  const Status = "Переадресовано" + timestamp;
  assert.equal(assessWith({ StatusCode: 106, Status }).stage, "linked");
  assert.equal(assessWith({ StatusCode: 104, Status: "Оновлено" + timestamp }).stage, "redirected");
  assert.equal(assessWith({ Status, PartialReturnGoods: [{}] }).stage, "return");
  for (const label of ["Відправлення не отримано", "Отримано частково", "Відправлення не передано"]) {
    const held = assessWith({ Status: label + timestamp });
    assert.equal(held.stage, "linked", label);
    assert.equal(assess(order, row, at, held).stage, "delivered");
  }
  for (const label of [
    "Не переадресовано", "Переадресовано раніше", "Грошовий переказ переадресовано",
    "Відправлення отримано. Грошовий переказ: отримано відправником", "Оновлено маршрут",
  ]) {
    const fields = { Status: label + timestamp };
    assert.equal(assessWith({ ...fields, StatusCode: 4, RecipientDateTime: "" }).stage, "accepted", label);
    assert.equal(assessWith({ ...fields, StatusCode: 11 }).stage, "delivered", label);
    assert.equal(assessWith({ ...fields, RecipientDateTime: "" }).stage, "unknown", label);
  }
});

test("a different transit description neither changes acceptance nor supplies a missing receipt time", () => {
  for (const [StatusCode, Status] of [
    [4, "Відправлення у місті Київ."], ["41", "Відправлення у місті Київ."],
    [5, "Відправлення прямує до міста Київ."], [6, arrival],
    [5, "Відправлення прямує до м. Дніпро."],
    [6, "Відправлення у м. Чернівці. Очікуйте повідомлення про прибуття"],
    [7, "Прибув у відділення"], [8, "Прибув на відділення (завантажено в Поштомат)"],
    [101, "На шляху до одержувача"], [4, "Відправлення у місті Кам’янець-Подільський."],
    [5, "Відправлення прямує до міста Біла Церква."],
  ]) {
    const transit = { StatusCode, Status, RecipientDateTime: "" };
    assert.deepEqual(assessWith(transit), { stage: "accepted", identity: "matched" }, Status);
    for (const other of [4, 5, 6, 7]) assert.equal(assessWith({ ...transit, StatusCode: other }).stage, "accepted");
    assert.equal(assessWith({ ...transit, StatusCode: 9 }).stage, "unknown");
    assert.equal(assessWith({ StatusCode, Status }).stage, "unknown");
    assert.equal(assessWith({ ...transit, Status: Status + "; Відправлення отримано частково" }).stage, "linked");
    assert.equal(assessWith({ ...transit, Status: Status + "; Не передано" }).stage, "linked");
    assert.equal(assessWith({ ...transit, PartialReturnGoods: [{}] }).stage, "return");
  }
});

test("a different trustee phone does not block transit or collection", () => {
  for (const [StatusCode, Status] of [
    [5, "Відправлення прямує до м. Київ."],
    [6, "Відправлення у м. Київ. Очікуйте повідомлення про прибуття"],
  ]) {
    const transit = { ...row, StatusCode, Status, RecipientDateTime: "", CreatedOnTheBasis: [] };
    assert.deepEqual(assess(order, transit, at), { stage: "accepted", identity: "matched" });
    const transitResult = assess(order, { ...transit, TrusteeRecipientPhone: "380500000001" }, at);
    assert.equal(transitResult.stage, "accepted");
    assert.equal(transitResult.identity, "matched");
    assert.equal(transitResult.conflicts, undefined);
    assert.deepEqual(assess(order, row, at, transitResult), { stage: "delivered", identity: "matched" });
  }
});

test("a stored trustee conflict is dropped on the next assessment", () => {
  const key = "recipient";
  const transit = { ...row, StatusCode: 5, Status: undefined, RecipientDateTime: "" };
  const previous = { stage: "mismatch", identity: "mismatch", conflicts: { trustee: key }, recipientKey: key };
  assert.equal(assess(order, transit, at, previous, key).stage, "accepted");
  assert.deepEqual(assess(order, null, at, previous, key), { stage: "retry" });
});

test("legacy observers keep address conflicts and terminal redirections blocked without a decision", () => {
  const initial = { ttn, confirmedFor: "recipient" };
  const next = (shipment, fields) =>
    observe(shipment, order, new Map([[ttn, { ...row, ...fields }]]), "recipient", at);
  const different = next(initial, { WarehouseRecipientNumber: "5" });
  assert.equal(different.confirmedFor, null);
  assert.deepEqual(next(different, {}).carrier.conflicts, { branch: "recipient" });
  const redirected = next(initial, { StatusCode: 104 });
  assert.equal(next(redirected, { WarehouseRecipientNumber: "5" }).carrier.stage, "redirected");
  assert.equal(assessWith({ StatusCode: 104, IsReturn: true }).stage, "return");
  assert.equal(assessWith({ StatusCode: 104, DateCreated: "17-12-2026 11:00:00" }).stage, "old");
});

test("legacy checks compare explicit branch numbers independently of the warehouse label", () => {
  for (const [department, number] of [
    ["Пункт №955 (до 10 кг): вул. Хрещатик, 21А", "955"],
    ["Мобільне відділення №6 (до 30 кг)", "6"],
    ["Харьков, отделение №1", "1"], ["НП відділення №5", "5"],
    ["м. Київ, відділення №5", "5"], ["Відділення №5.", "5"],
  ]) {
    const recipient = { ...order, department };
    const same = { ...row, WarehouseRecipient: department, WarehouseRecipientNumber: number };
    assert.equal(assess(recipient, same, at).stage, "delivered", department);
    assert.equal(assess(recipient, { ...same, WarehouseRecipientNumber: "" }, at).stage, "delivered", department);
    const wrong = observe({ ttn }, recipient, new Map([[ttn, row]]), "recipient", at);
    assert.deepEqual(wrong.carrier.conflicts, { branch: "recipient" }, department);
    assert.equal(progressOf({ total: 1, shipments: [{ ...wrong, slot: 1 }] }, "recipient", at).delivered, 0);
    assert.equal(assess(order, same, at).stage, "mismatch", department);
  }
});

test("legacy verification keeps the first order number even after a street or in a free-form label", () => {
  for (const department of [
    "вул. Соборна 5, №1", "просп. Науки 8 №1", "вул. Соборна, буд. 5, № 1",
    "вул. Соборна 5, №1: всередині відділення №9",
    "Відділення №1, поштомат", "Відділення №1 (не поштомат)", "1-ше відділення",
    "Відділення №1; вул. Соборна, 33", "Відділення №1: бульв. Шевченка, 5, під'їзд №2",
    "Відділення №1: вул. Київська, 24 (Відділення №12)", "Відділення №1 або №2",
  ]) {
    const recipient = { ...order, department };
    const check = (number, PhoneRecipient) => {
      const parcel = { ...row, PhoneRecipient, WarehouseRecipientNumber: number, WarehouseRecipient: "Відділення №" + number };
      return observe({ ttn, slot: 1, confirmedFor: "recipient" }, recipient, new Map([[ttn, parcel]]), "recipient", at);
    };
    for (const contact of [phone, ""]) {
      const same = check("1", contact);
      assert.equal(progressOf({ total: 1, shipments: [same] }, "recipient", at).delivered, 1, department);
      const wrong = check("9", contact);
      assert.deepEqual(wrong.carrier.conflicts, { branch: "recipient" }, department);
      assert.equal(wrong.confirmedFor, null);
      assert.equal(progressOf({ total: 1, shipments: [wrong] }, "recipient", at).delivered, 0, department);
    }
  }
});

test("legacy verification compares the named pickup point on either side of a street or building number", () => {
  for (const [department, branch, other] of [
    ["Нова Пошта 1 Травня 22, відділення 5", "5", "1"],
    ["Нова Пошта 1 Травня 22: відділення №7", "7", "1"],
    ["вул. Соборна, буд. №5, відділення №1", "1", "5"],
    ["проспект Героїв, будинок №16, відділення №4", "4", "16"],
    ["НП 8 Березня, відділення №24", "24", "8"],
    ["вул. 1 Травня №5: відділення: 7", "7", "5"],
    ["вул. Свободи, будинок: №5, відділення №7", "7", "5"],
    ["просп. Героїв, буд.: #5, відділення 7", "7", "5"],
    ["5 відділення, бульвар Шевченка №8", "5", "8"],
    ["5 відділення: 8 Березня 22", "5", "8"],
    ["5 відділення 8 Березня 22", "5", "8"],
    ["5 поштомат, ТЦ №8", "5", "8"],
    ["вул. Соборна №8, 5 відділення", "5", "8"],
    ["вул. Соборна, 22 відділення 5", "5", "22"],
    ["вул. Соборна, 22 відділення Нової Пошти №5", "5", "22"],
    ["вул. Соборна, 22 відділення НП №5", "5", "22"],
    ["вул. Соборна, 22 поштомат Нова Пошта №31", "31", "22"],
    ["вул. Соборна, 22 відділення: №5", "5", "22"],
    ["вул. Соборна, 22 відділення (№5)", "5", "22"],
    ["вул. Соборна, 22 відділення — №5", "5", "22"],
    ["вул. Соборна, 22 відділення номер 5", "5", "22"],
    ["вул. Соборна 22, відділення номер 5", "5", "22"],
    ["Відділення Нової пошти 5", "5", "77"],
    ["5 поштомат 3-й під'їзд", "5", "3"],
    ["Київ №5 відділення 9.00-18.00", "5", "9"],
    ["Київ, 5 відділення НП 200 м від метро", "5", "200"],
    ["вул. Соборна, 22 поштомат (№31, до 20 кг)", "31", "22"],
    ["вул. Соборна, 22 відділення 5 вхід з двору", "5", "22"],
    ["вул. Соборна 22, відділення 5 вхід збоку", "5", "22"],
    ["вул. Соборна 22, кв. 3, відділення 5 вхід збоку", "5", "3"],
    ["8 Березня, 22 відділення 5 вхід збоку", "5", "22"],
    ["вул. Соборна 22, відділення (2 поверх) №5", "5", "77"],
    ["Київ, Оболонь №5, відділення 9.00-18.00", "5", "77"],
    ["вул. Соборна 22, 5 відділення 2 вхід збоку", "5", "2"],
    ["вул. Соборна 22 відділення 5 корпус 2 поверх 3", "5", "22"],
    ["Нова Пошта, Київ 5 поштомат 2-й поверх", "5", "77"],
    ["Київ, Оболонь 5 відділення 2-й поверх", "5", "77"],
    ["5 поштомат 1 поверх 24/7", "5", "1"],
    ["Соборна, 5 відділення - 9.00-18.00", "5", "9"],
    ["вул. Соборна, 8 відділення 5 біля парку", "5", "8"],
  ]) {
    const recipient = { ...order, department };
    const check = (WarehouseRecipientNumber) => assess(recipient, { ...row, WarehouseRecipientNumber }, at);
    assert.equal(check(other).stage, "mismatch", department);
    assert.equal(check(branch).stage, "delivered", department);
    const wrong = { ...row, PhoneRecipient: "", WarehouseRecipientNumber: other };
    const observed = observe({ ttn, confirmedFor: "recipient" }, recipient, new Map([[ttn, wrong]]), "recipient", at);
    assert.equal(observed.confirmedFor, null, department);
    assert.deepEqual(observed.carrier.conflicts, { branch: "recipient" }, department);
  }
});

test("legacy verification cannot clear an uncertain pickup or a conflicting primary type", () => {
  for (const [department, WarehouseRecipientNumber, WarehouseRecipient, field] of [
    ["Соборна, 22 відділення 5 вхід збоку", "", "", "branch"],
    ["Соборна, 22 відділення 5 вхід збоку", "5", "Відділення №5", "branch"],
    ["Київ 02000, Соборна, 22 відділення 5 вхід збоку", "", "", "branch"],
    ["вул. Соборна 22, відділення (2 поверх) №5", "5", "Поштомат №5", "kind"],
    ["5 поштомат, відділення №8", "5", "Відділення №5", "kind"],
  ]) {
    const parcel = { ...row, PhoneRecipient: "", WarehouseRecipientNumber, WarehouseRecipient };
    const shipment = observe({ ttn, slot: 1, confirmedFor: "recipient" }, { ...order, department },
      new Map([[ttn, parcel]]), "recipient", at);
    assert.deepEqual(shipment.carrier.conflicts, { [field]: "recipient" }, department);
    assert.equal(shipment.confirmedFor, null, department);
    assert.equal(progressOf({ total: 1, shipments: [shipment] }, "recipient", at).delivered, 0, department);
  }
});

test("status six falls back to the ordered pickup number when the carrier only supplies a transit label", () => {
  const transit = { ...row, StatusCode: 6, RecipientDateTime: "", WarehouseRecipientNumber: "" };
  for (const department of [
    "НП: 8 Березня, буд. №16: відділення: №42", "42 відділення, біля школи №8",
    "вул. Соборна, 16 відділення НП №42", "НП 42 або 8 відділення",
    "42 відділення 8-й поверх", "Відділення номер 42", "Поштомат Нової пошти 42",
    "Київ №42 відділення (8-й поверх)", "вул. Соборна, 16 відділення (номер 42, вхід з двору)",
    "Київ (Оболонь) 42 відділення 8 поверх 24/7", "вул. Соборна 16 відділення 42 корпус А",
    "НП Київ 42 відділення 8 вхід збоку", "вул. Соборна 16 відділення 42 корпус 2 поверх 3",
    "вул. Соборна 16, корпус 8, відділення 42 вхід збоку", "вул. Соборна 16, відділення (8 поверх) №42",
  ]) {
    const recipient = { ...order, department };
    assert.equal(assess(recipient, { ...transit, Status: arrival }, at).stage, "accepted", department);
    for (const other of ["8", "16"]) {
      const status = arrival.replace("-42", "-" + other);
      assert.equal(assess(recipient, { ...transit, Status: status }, at).stage, "unknown", department);
    }
  }
});

test("an unstructured description alone is not a branch conflict", () => {
  for (const WarehouseRecipient of ["вул. Соборна, 31", "Доставка кур’єром", "Пункт видачі"]) {
    assert.equal(assessWith({ WarehouseRecipient }).stage, "delivered");
    assert.equal(assess({ ...order, department: "", deliveryType: "courier" },
      { ...row, WarehouseRecipient, WarehouseRecipientNumber: "" }, at).stage, "delivered");
  }
});

test("city tokens remain evidence despite a contact name collision or punctuation", () => {
  for (const [name, lastName, address, CityRecipient] of [
    ["Володимир", "Мельник", "м. Володимир", "Володимир"],
    ["Ольга", "Біла", "м. Біла Церква", "Біла Церква"],
    ["Test", "User", "Київ.", "Київ"],
  ]) {
    const recipient = { ...order, name, lastName, address };
    const parcel = { ...row, CityRecipient, RecipientFullName: name + " " + lastName };
    assert.equal(assess(recipient, parcel, at).stage, "delivered");
    const wrong = observe({ ttn }, recipient, new Map([[ttn, { ...parcel, CityRecipient: "Львів" }]]), "recipient", at);
    assert.equal(wrong.carrier.stage, "mismatch");
    assert.deepEqual(wrong.carrier.conflicts, { city: "recipient" });
  }
});

test("dropping a trustee conflict preserves a disputed recipient phone even without a carrier row", () => {
  const key = "recipient";
  const previous = { stage: "mismatch", identity: "mismatch", conflicts: { trustee: key, phone: key }, recipientKey: key };
  for (const response of [row, null]) {
    const result = assess(order, response, at, previous, key);
    assert.equal(result.stage, "mismatch");
    assert.deepEqual(result.conflicts, { phone: key });
  }
});

test("only a material conflict can veto a direct movement code", () => {
  for (const [StatusCode, Status] of [
    [4, "Відправлення у місті Київ не прийнято."], [4, "Відправлення у місті Не Прийнято."],
    [5, "Відправлення прямує до міста Київ, але ще не надано до відправки."],
    [5, "Відправлення прямує до м. Не Прийнято."], [6, arrival.replace("-42", "-43")],
    [7, "Відправник створив накладну, але ще не надав до відправки"],
    [7, "Відправлення отримано частково"], [101, "На шляху до одержувача лише частина відправлення"],
  ]) assert.notEqual(assessWith({ StatusCode, Status, RecipientDateTime: "" }).stage, "accepted", Status);
  for (const [StatusCode, Status] of [
    [41, "Відправлення у місті."], [41, "Відправлення у місті Невідомо."],
    [5, "Відправлення не прямує до міста Київ."], [5, "Відправлення прямує до міста 123."],
    [6, "Відправлення у м. Чернівці."], [6, "Відправлення у м. Невідомо. Очікуйте повідомлення про прибуття"],
    [6, arrival.replace("21-12", "32-13")], [6, arrival.replace("21-12", "31-02")], [6, arrival.split(". ")[0]],
    [7, "Не прибув у відділення"], [8, "Прибув на відділення (не завантажено в Поштомат)"],
  ]) assert.equal(assessWith({ StatusCode, Status, RecipientDateTime: "" }).stage, "accepted", Status);
});

test("a transfer note cannot replace recipient proof or clear a linked document", () => {
  for (const [StatusCode, Status] of [
    [10, "Відправлення отримано 20.12.2026. Протягом доби ви одержите SMS-повідомлення про надходження " +
      "грошового переказу та зможете отримати його в касі відділення «Нова пошта»."],
    [11, "Відправлення отримано 20.12.2026. Грошовий переказ видано одержувачу."],
    [11, "Відправлення отримано. Грошовий переказ отримано відправником."],
    [11, "Відправлення отримано. Грошовий переказ: отримано відправником (20.12.2026 12:13:14)."],
    [10, "Відправлення отримано. Грошовий переказ — отримано відправником 20.12.2026."],
    [9, "Одержувач не відмовився від отримання 20.12.2026."],
    [11, "Відправлення отримано. Переказ відправнику видано частково."],
    [10, "Відправлення отримано. Платіж не прийнято."],
    [9, "Відправлення отримано. Запит на повернення відхилено."],
    [9, "Відправлення отримано. Зворотня доставка коштів"],
  ]) {
    const fields = { StatusCode, Status };
    assert.deepEqual(assessWith(fields), { stage: "delivered", identity: "matched" });
    assert.equal(assessWith({ ...fields, PhoneRecipient: "" }).identity, "missing");
    assert.equal(assessWith({ ...fields, RecipientDateTime: "" }).stage, "unknown");
    assert.equal(assessWith({ ...fields, Redelivery: 1 }).stage, "linked");
    assert.equal(assessWith({ ...fields, OwnerDocumentType: "MoneyTransfer" }).stage, "linked");
    assert.equal(assessWith({ ...fields, IsReturn: true }).stage, "return");
  }
});

test("explicit regions and distinct name tokens must agree", () => {
  const location = { ...order, address: "с. Іванівка, Київська обл." };
  for (const CityRecipient of ["Іванівка (Одеська обл.)", "с. Іванівка, Одеська область"]) {
    assert.equal(assess(location, { ...row, CityRecipient }, at).stage, "mismatch");
  }
  for (const CityRecipient of ["Іванівка (Київська область)", "Іванівка"]) {
    assert.equal(assess(location, { ...row, CityRecipient }, at).identity, "matched");
  }
  assert.equal(assess({ ...location, address: "Іванівка" },
    { ...row, CityRecipient: "Іванівка (Одеська обл.)" }, at).identity, "matched");
  const repeated = { ...order, name: "Test", lastName: "Test" };
  assert.equal(assess(repeated, row, at).stage, "mismatch");
  assert.equal(assess(repeated, { ...row, RecipientFullName: "Test Test" }, at).identity, "matched");
});

test("inflected explicit regions agree in either direction without hiding other regions", () => {
  const match = (expected, actual, previous) => assess({ ...order, address: "с. Іванівка, " + expected },
    { ...row, CityRecipient: "Іванівка (" + actual + ")" }, at, previous);
  for (const [expected, actual] of [
    ["Київська обл.", "Київській області"], ["Київська обл.", "Київської обл."],
    ["Київська обл.", "Київською областю"], ["Київська обл.", "Київську область"],
    ["Донецька область", "Донецької обл."], ["Запорізька обл.", "Запорізькій області"],
    ["Івано-Франківська обл.", "Івано-Франківської області"],
  ]) {
    assert.equal(match(expected, actual).identity, "matched", actual);
    assert.equal(match(actual, expected).identity, "matched", expected);
    assert.ok(match(expected, "Одеській області").conflicts.region);
  }
  const conflict = match("Київська обл.", "Одеської обл.");
  assert.ok(conflict.conflicts.region);
  assert.equal(match("Київська обл.", "Київської обл.", conflict).stage, "mismatch");
  assert.equal(match("Одеська обл.", "Одеській області", conflict).identity, "matched");
});

test("compatible masked names and initials require review and cannot erase visible conflicts", () => {
  const recipient = { ...order, name: "Іван", lastName: "Петренко" };
  const withName = (RecipientFullName, extra, previous) =>
    assess(recipient, { ...row, RecipientFullName, ...extra }, at, previous);
  for (const name of ["***", "Петренко І.", "Петренко І. М.", "П*******о І***", "І. Петренко", "І*** Петренко", "*** І***"]) {
    assert.equal(withName(name).identity, "missing", name);
    assert.equal(withName(name, { PhoneRecipient: "" }).identity, "missing");
    assert.equal(withName(name, { RecipientFullNameEW: "Петренко Петро" }).stage, "mismatch");
    assert.equal(withName(name, { WarehouseRecipientNumber: 7 }).stage, "mismatch");
  }
  for (const name of ["Петренко П.", "К*******о І***", "Петренко Петро", "*** Коваленко"]) {
    assert.equal(withName(name).stage, "mismatch", name);
  }
  assert.equal(withName("Петренко І.", {}, withName("Петренко Петро")).stage, "mismatch");
  assert.equal(withName("???").stage, "unknown");
});

test("compares explicit recipient evidence, never the request phone, sender or masked suffix", () => {
  assert.equal(phoneOf("0500000000"), phone);
  assert.equal(phoneOf("38050000000000"), null);
  assert.equal(assessWith({ PhoneRecipient: "", Phone: phone, PhoneSender: phone }).identity, "missing");
  assert.equal(assessWith({ PhoneRecipient: "", TrusteeRecipientPhone: phone }).identity, "missing");
  assert.equal(assessWith({ PhoneRecipient: "38050*****00" }).identity, "missing");
  for (const fields of [
    { PhoneRecipient: "38050*****01" }, { PhoneRecipient: "380500000001" }, { PhoneRecipient: "0000" },
    { RecipientFullName: "Another Client" }, { PhoneRecipient: "", CityRecipient: "Львів" },
    { RecipientFullNameEW: "Another Client" },
    { WarehouseRecipientNumber: 7 }, { WarehouseRecipient: "Відділення №7" },
  ]) assert.equal(assessWith(fields).identity, "mismatch");
});

test("only an empty basis list clears the link check and other evidence still applies", () => {
  const direct = { CreatedOnTheBasis: [], Redelivery: 0 };
  assert.deepEqual(assessWith(direct), { stage: "delivered", identity: "matched" });
  assert.equal(assessWith({ ...direct, RecipientDateTime: undefined }).stage, "unknown");
  assert.equal(assessWith({ ...direct, TrusteeRecipientPhone: "380500000001" }).stage, "delivered");
  assert.equal(assessWith({ ...direct, PartialReturnGoods: [{}] }).stage, "return");
  assert.equal(assessWith({ ...direct, ReturnNumber: ttn }).stage, "return");
  for (const fields of [
    { Redelivery: 1 }, { CreatedOnTheBasisNumber: [] }, { LastCreatedOnTheBasisDocumentType: "Return" },
    { OwnerDocumentNumber: [] }, { UndeliveryReasonsDate: [] }, { UndeliveryReasonsSubtypeDescription: [] },
  ]) assert.equal(assessWith({ ...direct, ...fields }).stage, "linked");
  for (const CreatedOnTheBasis of [[ttn], [{}], [null], [[]], { length: 0 }, "[]", null, false, 0, ""]) {
    assert.equal(assessWith({ CreatedOnTheBasis }).stage, "linked");
  }
});

test("an empty undelivery reasons list allows a proven receipt", () => {
  assert.deepEqual(assessWith({
    CreatedOnTheBasis: [], PartialReturnGoods: [], UndeliveryReasons: [],
    UndeliveryReasonsDate: "", UndeliveryReasonsSubtypeDescription: "", Redelivery: 0,
  }), { stage: "delivered", identity: "matched" });
});

test("ambiguous links and failed attempts do not prove a return or a collection", () => {
  assert.deepEqual(assessWith({ StatusCode: 106 }), { stage: "linked" });
  assert.deepEqual(assessWith({ StatusCode: "106", IsReturn: true }), { stage: "return" });
  for (const Status of ["Відправлення повернуто", "Відмова від отримання", "Переадресовано"]) {
    assert.deepEqual(assessWith({ StatusCode: "106", Status }), { stage: "linked" });
  }
  for (const fields of [
    { Redelivery: 1 }, { RedeliveryNum: ttn }, { RedeliverySum: "500" }, { OwnerDocumentNumber: ttn },
    { LastCreatedOnTheBasisDocumentType: "MoneyTransfer" }, { LastCreatedOnTheBasisNumber: ttn },
    { CreatedOnTheBasis: ttn }, { UndeliveryReasons: "attempt" }, { UndeliveryReasonsSubtypeDescription: "absent" },
    { UndeliveryReasons: [{}] }, { UndeliveryReasons: ["x"] }, { UndeliveryReasons: [[]] },
    { UndeliveryReasons: [null] }, { UndeliveryReasons: { length: 0 } }, { UndeliveryReasons: "[]" },
    { IsReturn: "unknown" }, { LightReturnNumber: "pending" },
  ]) {
    for (const StatusCode of [7, 9, 10, 11]) {
      assert.deepEqual(assessWith({ StatusCode, ...fields }), { stage: "linked" });
    }
  }
  for (const fields of [
    { IsReturn: true }, { ReturnNumber: ttn }, { LightReturnNumber: ttn }, { PartialReturnGoods: [{}] },
    { StatusCode: 105 },
  ]) assert.equal(assessWith({ ...fields, Redelivery: 1 }).stage, "return");
  for (const Status of ["Відправлення отримано відправником", "Відправлення повернуто", "Не отримано"]) {
    assert.equal(assessWith({ Status, Redelivery: 1 }).stage, "linked");
  }
  assert.equal(assessWith({ Redelivery: 1, PhoneRecipient: "380500000001" }).stage, "mismatch");
  assert.equal(assessWith({ RecipientFullName: "***" }).identity, "missing");
  assert.notEqual(assessWith({ CityRecipient: {} }).stage, "delivered");
});

test("settlement prefixes normalize safely and only known spelling variants with exact phones allow review", () => {
  const recipient = { ...order, name: "Іван", lastName: "Петренко" };
  const parcel = { ...row, RecipientFullName: "Петренко Іван" };
  for (const prefix of ["м.", "м ", "с. ", "с ", "смт ", "смт. ", "с-ще ", "с-ще. ", "сел ", "селище "]) {
    assert.equal(assess({ ...recipient, address: prefix + "Козин, обл." },
      { ...parcel, CityRecipient: "Козин" }, at).identity, "matched", prefix);
  }
  for (const fields of [
    { address: "Киев" }, { address: "г. Киев, Киевская обл." }, { address: "Kyiv" },
    { name: "Ivan", lastName: "Petrenko" }, { name: "Иван" },
  ]) {
    const variant = { ...recipient, ...fields };
    assert.equal(assess(variant, parcel, at).identity, "missing");
    for (const extra of [
      { PhoneRecipient: "" }, { PhoneRecipient: "38050*****00" }, { PhoneRecipient: "380500000001" },
      { WarehouseRecipientNumber: 44 },
      { WarehouseRecipient: "Відділення 43" }, { RecipientFullNameEW: "Петренко Петро" },
      { CityRecipient: "Львів" },
    ]) assert.ok(["mismatch", "unknown"].includes(assess(variant, { ...parcel, ...extra }, at).stage));
  }
  for (const fields of [
    { address: "Суми" }, { name: "Petro" }, { name: "Ivan", lastName: "Petryk" }, { department: "Відділення 43" },
  ]) assert.equal(assess({ ...recipient, ...fields }, parcel, at).stage, "mismatch");
});

test("one bounded POST matches by number and keeps secrets out of the URL", async () => {
  let call;
  const fetchImpl = async (url, options) => {
    call = { url, options };
    return Response.json({ success: true, errors: [], data: [row] });
  };
  assert.deepEqual((await getDocuments({ ...request, fetchImpl })).get(ttn), row);
  assert.equal(call.url, "https://api.novaposhta.ua/v2.0/json/");
  assert.equal(call.options.redirect, "error");
  assert.equal(call.options.method, "POST");
  assert.ok(call.options.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(call.options.body), {
    apiKey: request.apiKey, modelName: "TrackingDocument", calledMethod: "getStatusDocuments",
    methodProperties: { Documents: [{ DocumentNumber: ttn, Phone: phone }] },
  });
  call = null;
  for (const shipments of [[], [{ ttn: "junk" }], [{ ttn }, { ttn }],
    Array.from({ length: 100 }, (_, i) => ({ ttn: String(99000000000000 + i) }))]) {
    assert.equal(await getDocuments({ ...request, shipments, fetchImpl }), null);
  }
  assert.equal(call, null);
});

test("drops conflicting, oversized, malformed, unsuccessful or ambiguous replies", async () => {
  const body = { success: true, data: [row] };
  for (const extra of [
    { success: "true" }, { success: false }, { errors: ["error"] }, { warnings: ["warning"] },
    { errorCodes: [1] }, { data: {} }, { data: [row, row] }, { data: [row, { Number: "unknown" }] },
    { data: [null] }, { data: [{ ...row, Number: Number(ttn) }] }, { noise: "x".repeat(2_100_000) },
  ]) {
    assert.equal(await getDocuments({ ...request, fetchImpl: async () => Response.json({ ...body, ...extra }) }), null);
  }
  for (const fetchImpl of [
    async () => new Response("bad json"), async () => Response.json(body, { status: 429 }),
    async () => { throw new Error(request.apiKey); },
    async () => Response.json(body, { headers: { "content-length": "3000000" } }),
  ]) assert.equal(await getDocuments({ ...request, fetchImpl }), null);
});

test("counts verified, fresh, contiguous slots and exposes only a fixed problem vocabulary", () => {
  const slot = (slot) => ({ slot, carrier: { stage: "delivered", identity: "matched", checkedAt: at, recipientKey: "key" } });
  const progress = (shipments) => progressOf({ shipments, total: 2 }, "key", at);
  assert.equal(progress([slot(1), slot(3)]).problem, "slots");
  assert.equal(progress([slot(1), slot(1)]).problem, "slots");
  assert.equal(progress([slot(1), { slot: 2, carrier: { ...slot(2).carrier, stage: ttn } }]).problem, "unknown");
  assert.equal(progress([slot(1), { slot: 2, carrier: { ...slot(2).carrier, recipientKey: "other" } }]).delivered, 1);
  assert.equal(progressOf({ shipments: [slot(1)], total: 1 }, "key", at + 1800001).problem, "stale");
  const daily = (elapsed) =>
    progressOf({ shipments: [slot(1)], total: 1, daily: true }, "key", at + elapsed).problem;
  assert.equal(daily(172800000), null);
  assert.equal(daily(172800001), "stale");
});

test("problem priority is stable across slots, missing parcels and manual holds", () => {
  const problems = ["refused", "return", "redirected", "deleted", "old", "mismatch", "linked",
    "slots", "verify", "manual", "unknown", "stale", "retry"];
  const check = (pair) => {
    const shipments = pair.filter((problem) => !["slots", "manual"].includes(problem)).map((problem, i) => ({
      slot: i + 1,
      carrier: {
        stage: problem === "verify" ? "delivered" : problem,
        identity: "missing", checkedAt: problem === "stale" ? 0 : at, recipientKey: "key",
      },
    }));
    const total = shipments.length + Number(pair.includes("slots"));
    return progressOf({ total, shipments }, "key", at, pair.includes("manual")).problem;
  };
  for (const [i, first] of problems.entries()) {
    for (const second of problems.slice(i + 1)) {
      assert.equal(check([first, second]), first, first + " before " + second);
      assert.equal(check([second, first]), first, second + " before " + first);
    }
  }
});

test("code 4 accepts changing transit labels only on an eligible direct row", () => {
  const transit = { StatusCode: 4, RecipientDateTime: "", Status: "Відправлення у с. Зелене" };
  for (const Status of [
    transit.Status, "ВІДПРАВЛЕННЯ У М. ТЕРНОПІЛЬ.", "Відправлення у селищі Нове Село.",
    "Відправлення у с. новий старий майдан", "Посилку прийнято для подальшого перевезення",
    "Accepted for sending", "Прийнято", "Прийнято для доставки", "Parcel accepted for delivery",
    "Відправлення знаходиться в іншому населеному пункті", "Відправлення у с. Прибузьке", undefined,
    "", "?", "nonsense", "Unknown", "Відправлення у с. Невідомо", "Відправлення у місті.",
    "Відправлення у с. Зелене пошкоджено", "Accepted but damaged", "Пошкоджене відправлення прийнято",
    "Відправлення у м. Київ, недоставлено", "Shipment accepted but undeliverable", "Shipment redirected",
    "Відправлення у с. Повернення", "Відправлення у с. Відмовне", "Відправлення у с. Прибуткове",
  ]) {
    for (const StatusCode of ["4", 4]) {
      assert.deepEqual(assessWith({ ...transit, StatusCode, Status }), { stage: "accepted", identity: "matched" }, Status);
    }
  }
  for (const Status of [
    {}, 4, "Відправлення у с. Зелене не передано", "Відправлення у місті Київ, неприйнято",
    "Оформлено накладну, очікуємо передачі відправлення", "Відправник створив накладну, але ще не надав до відправки",
    "Прийнято лише частину відправлення", "Відправлення прийнято частково", "Не принято к отправке",
    "Відправлення у місті Київ, відхилено", "Відправлення повернуто", "Відмова від отримання",
    "Переадресовано", "Not yet accepted", "Accepted in part", "Parcel awaiting handover", "Shipment was not handed over",
    "Прийнято, але накладну анульовано", "Прийнято до повернення",
  ]) assert.notEqual(assessWith({ ...transit, Status }).stage, "accepted", JSON.stringify(Status));
  for (const fields of [
    { StatusCode: "4x" }, { StatusCode: "04" }, { StatusCode: undefined }, { StatusCode: 1 },
    { OwnerDocumentType: "Return" }, { DateCreated: "01-12-2026 12:00:00" },
    { DateCreated: "22-12-2026 12:00:00" }, { RecipientDateTime: row.RecipientDateTime },
    { PhoneRecipient: "380500000009" }, { WarehouseRecipientNumber: "77" },
  ]) assert.notEqual(assessWith({ ...transit, ...fields }).stage, "accepted");
});

test("payment and receipt wording on code 4 cannot upgrade dispatch to collection or rescue invalid codes", () => {
  for (const Status of [
    "Shipment accepted by recipient", "Parcel accepted by consignee", "Відправлення прийнято адресатом",
    "Посылка принята клиентом", "Платіж прийнято", "Накладну прийнято", "Payment accepted",
    "Відправлення отримано", "Відправлення передано кур’єру", "Відправлення у відділенні",
    "Прибув на відділення", "Посилка в дорозі", "Shipment received by recipient", "Відправлення у м. Київ, видано",
    "Accepted (", "Accepted .....", "abc accepted xyz", "Відправлення у с. Зелене)",
  ]) {
    const fields = { Status, RecipientDateTime: "" };
    assert.equal(assessWith({ ...fields, StatusCode: 4 }).stage, "accepted", Status);
    assert.equal(assessWith({ Status, StatusCode: 4 }).stage, "unknown", Status);
    for (const StatusCode of [undefined, 3, "04", "4 ", 4.1, [4]]) {
      assert.equal(assessWith({ ...fields, StatusCode }).stage, "unknown", Status);
    }
  }
});
