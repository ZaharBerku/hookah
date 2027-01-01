import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { BLOCKED, reviewObservation, provenReceipt } = require("../src/order-tracking/evidence");
const { destinationChecks } = require("../src/order-tracking/destination");
const { recipientKey } = require("../src/order-tracking/store");

const ttn = "99999999999991";
const order = {
  createdAt: "2026-12-18T09:00:00Z", name: "Іван", lastName: "Петренко",
  phoneNumber: "380500000000", address: "м. Київ, Київська обл.", department: "Відділення №1",
};
const key = recipientKey(order);
const row = {
  Number: ttn, PhoneRecipient: order.phoneNumber, RecipientFullName: "Петренко Іван",
  StatusCode: "9", Status: "Відправлення отримано", RecipientDateTime: "20.12.2026 12:00:00",
  OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "", DateCreated: "18-12-2026 11:00:00",
  CityRecipient: "Київ", WarehouseRecipientNumber: "1",
};
const changed = { WarehouseRecipientNumber: "5" };
const hidden = { ...changed, PhoneRecipient: "", RecipientFullName: "" };
const redirect = { StatusCode: 104, Status: "Переадресовано", RecipientDateTime: "" };
const initial = { shipment: { ttn, slot: 1 } };
const poll = ({ shipment, review }, fields, recipient = order) => {
  const rows = fields && new Map([[ttn, { ...row, ...fields }]]);
  const at = (shipment.carrier?.checkedAt ?? Date.parse("2026-12-20T11:00:00Z")) + 1000;
  return reviewObservation(shipment, recipient, rows, recipientKey(recipient), at, review);
};
const approve = ({ shipment, review }) => {
  assert.equal(review?.phase, "pending");
  return { shipment, review: { ...review, phase: "approved" } };
};

test("delivery evidence checks the actual recipient in both stored formats and hides both contacts", () => {
  const actual = { name: "Олена", lastName: "Коваль", phone: "380670000111" };
  const fresh = { PhoneRecipient: actual.phone, RecipientFullName: "Коваль Олена" };
  const current = { ...order, otherRecipient: actual };
  const actualKey = recipientKey(current);
  assert.notEqual(actualKey, key);
  assert.equal(actualKey, recipientKey({ ...current, name: "Buyer", phoneNumber: "380679990001" }));
  for (const otherRecipient of [actual, JSON.stringify(actual)]) {
    const recipient = { ...order, otherRecipient };
    assert.equal(recipientKey(recipient), actualKey);
    assert.equal(provenReceipt(poll(initial, fresh, recipient).shipment, actualKey), true);
    assert.equal(poll(initial, {}, recipient).review.phase, "identity");
    const pending = poll(initial, { ...fresh, ...changed }, recipient);
    assert.equal(pending.review.phase, "pending");
    assert.equal(poll(approve(pending), { ...fresh, ...changed, PhoneRecipient: order.phoneNumber }, recipient).review.phase, "identity");
    assert.equal(poll(approve(pending), { ...fresh, ...changed, RecipientFullName: "Іван Петренко" }, recipient).review.phase, "identity");
    const redacted = destinationChecks({ ...recipient, address: order.lastName }, { ...hidden, CityRecipient: actual.name });
    assert.equal(redacted.original.city, null);
    assert.equal(redacted.destination.city, null);
  }
});

test("a hidden recipient and a new branch wait for the exact approved destination", () => {
  const pending = poll(initial, hidden);
  assert.equal(pending.review?.phase, "pending");
  assert.equal(pending.review.summary.verifyRecipient, true);
  assert.equal(pending.shipment.carrier.stage, "mismatch");
  const yes = approve(pending);
  assert.equal(poll(yes, { ...changed, PhoneRecipient: "380500000001" }).review.phase, "identity");
  const fresh = poll(yes, hidden);
  assert.equal(provenReceipt(fresh.shipment, key), true);
  assert.equal(fresh.shipment.confirmedFor, null);
  assert.equal(provenReceipt(poll({ shipment: fresh.shipment }, hidden).shipment, key), false);
});

test("the question identifies the changed fields and contains only parsed place data", () => {
  for (const [fields, disputed] of [
    [{ CityRecipient: "м. Львів" }, ["city"]],
    [{ CityRecipient: "Київ (Одеської обл.)" }, ["region"]],
    [changed, ["branch"]],
    [{ WarehouseRecipient: "Поштомат №1" }, ["kind"]],
    [{ ...changed, CityRecipient: "Луцьк" }, ["city", "branch"]],
  ]) {
    const pending = poll(initial, fields);
    assert.deepEqual(pending.review?.disputed, disputed);
    assert.equal(pending.review.recipientKey, key);
    assert.equal(provenReceipt(poll(approve(pending), fields).shipment, key), true);
  }
  const pending = poll(initial, {
    CityRecipient: "Луцьк (Волинській області)", WarehouseRecipientNumber: 51,
    WarehouseRecipient: 'Поштомат "Нова Пошта" №51: вул. Галицька, 200', TrusteeRecipientPhone: "380500000001",
  }, { ...order, department: "Відділення №1: вул. Соборна, 33" });
  assert.deepEqual(pending.review.summary, {
    order: { city: "Київ", region: "Київська", branch: "1", kind: "warehouse" },
    carrier: { city: "Луцьк", region: "Волинська", branch: "51", kind: "locker" },
    verifyRecipient: false,
  });
  assert.doesNotMatch(JSON.stringify(pending.review), /Галицька|Соборна|Петренко|Іван|38050000000|99999999999991/);
});

test("an abbreviated order point and a separately supplied locker number remain comparable", () => {
  const abbreviated = poll(initial, changed, { ...order, department: "НП №1" });
  assert.deepEqual(abbreviated.review?.disputed, ["branch"]);
  const locker = poll(initial, { WarehouseRecipient: "Поштомат" });
  assert.deepEqual(locker.review?.disputed, ["kind"]);
  assert.equal(locker.review.destination.branch, "1");
  assert.equal(poll(approve(locker), { WarehouseRecipient: "Поштомат №1" }).shipment.carrier.stage, "delivered");
});

test("alternate pickup descriptions support a scoped decision without exposing address text", () => {
  const description = "Пункт №955 (до 10 кг): вул. Хрещатик, 21А";
  const fields = { WarehouseRecipientNumber: "955", WarehouseRecipient: description };
  const pending = poll(initial, { ...fields, WarehouseRecipientNumber: "" });
  assert.deepEqual(pending.review?.disputed, ["branch"]);
  assert.equal(pending.review.destination.branch, "955");
  assert.doesNotMatch(JSON.stringify(pending.review), /Хрещатик|21А/);
  const yes = approve(poll(initial, { WarehouseRecipientNumber: 955 }));
  for (const WarehouseRecipient of [
    description, "Доставка кур’єром", "вул. Соборна, 31", "вул. Соборна, буд. №30",
    "Відділення №955: вул. Соборна, магазин №8", "Відділення №955: вул. Соборна, поштомат №6",
  ]) {
    const fresh = poll(yes, { ...fields, WarehouseRecipient });
    assert.equal(fresh.review, yes.review);
    assert.equal(provenReceipt(fresh.shipment, key), true);
  }
  for (const WarehouseRecipient of [
    "Пункт №956", "Пункт №955, інший №956", "НП відділення №955b", ["Відділення №956"],
    "Відділення №955 (поштомат №955)", "Відділення: №955, відділення №6: вул. Соборна",
    "Відділення: №955b: вул. Соборна", "Пункт видачі: Відділення №6: вул. Соборна",
    "Відділення 'Нова Пошта' 955b", "Відділення №955 НП 9.00-18.00", "Відділення №955 НП 200 м від метро",
  ]) {
    const contradictory = { ...fields, WarehouseRecipient };
    assert.equal(poll(initial, contradictory).review, null);
    assert.equal(provenReceipt(poll(yes, contradictory).shipment, key), false);
  }
});

test("a street or a conflicting order label never authorizes a blind branch change", () => {
  for (const department of [
    "вул. Соборна, 22 відділення Нової Пошти №1b",
    "вул. Соборна, 22 відділення (№1b, біля парку)",
    "Київ (Оболонь) №1b відділення 2 поверх 24/7", "1b 8 відділення 2-й поверх",
    "Відділення номер 1b", "Поштомат Нової пошти 1a",
    "вул. Соборна 5, №1", "Відділення №1 або №2", "Відділення №1b",
    "вул. Соборна, буд. №5, відділення №1 або №2", "НП 5 Травня: відділення №1b",
    "Київ (Київська обл.) 42: всередині відділення №8",
  ]) {
    const recipient = { ...order, department };
    const wrong = poll(initial, hidden, recipient);
    assert.equal(wrong.shipment.carrier.stage, "mismatch", department);
    assert.equal(wrong.review, null);
    assert.doesNotMatch(JSON.stringify(wrong.shipment.carrier), /Соборна|Петренко|38050000000|99999999999991/);
  }
});

test("a named pickup before or after an address supplies both the comparison and the displayed order point", () => {
  for (const [department, branch, kind, otherBranch = "99", city = "Луцьк"] of [
    ["Нова Пошта 1 Травня 22: відділення №7", "7", "warehouse"],
    ["НП 8 Березня, відділення 24", "24", "warehouse"],
    ["1-го Травня 22, буд. #16; відділення: №4", "4", "warehouse"],
    ["вул. Соборна, буд. №5, поштомат №31: всередині відділення №18", "31", "locker"],
    ["вул. Соборна, 22 відділення Нової Пошти №5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 відділення НП №5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 поштомат Нова Пошта №31", "31", "locker", "22", "Київ"],
    ["вул. Соборна, 22 відділення: №5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 відділення: 5 біля парку", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 відділення (№5)", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 відділення (5)", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 відділення — №5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 відділення номер 5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна 22 відділення номер 5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна 22, відділення номер 5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, №22, відділення Нової пошти 5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, №22, відділення 5", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 відділення №5 м Київ", "5", "warehouse", "22", "Київ"],
    ["Соборна 22, поштомат НП 5", "5", "locker", "22", "Київ"],
    ["Соборна №22, відділення Нової пошти 5", "5", "warehouse", "22", "Київ"],
    ["Соборна, №22, поштомат номер 5", "5", "locker", "22", "Київ"],
    ["Соборна №22 відділення НП 5", "5", "warehouse", "22", "Київ"],
    ["Відділення Нової пошти 5", "5", "warehouse", "77", "Київ"],
    ["Поштомат Нової пошти 5", "5", "locker", "77", "Київ"],
    ["Відділення номер 5", "5", "warehouse", "77", "Київ"],
    ["Відділення НП: номер 5", "5", "warehouse", "77", "Київ"],
    ["Почтомат Новой почты 5", "5", "locker", "77", "Київ"],
    ["вул. Соборна 22 поштомат НП: №31", "31", "locker", "22"],
    ["вул. Соборна, №22 відділення НП №5", "5", "warehouse", "22", "Київ"],
    ["НП 8 Березня, 22 поштомат — №31", "31", "locker", "22", "Київ"],
    ["Поштомат №31: вул. Соборна, буд. №5, відділення №18", "31", "locker"],
    ["5 відділення", "5", "warehouse", "7", "Київ"],
    ["НП 5 відділення", "5", "warehouse", "7", "Київ"],
    ["1 відділення", "1", "warehouse", "5"],
    ["5 відділення, бульвар Шевченка №8", "5", "warehouse", "8", "Київ"],
    ["5 відділення: 8 Березня 22", "5", "warehouse", "8", "Київ"],
    ["5 відділення 8 Березня 22", "5", "warehouse", "8", "Київ"],
    ["Соборна, 5 відділення - 9.00-18.00", "5", "warehouse", "9", "Київ"],
    ["5 відділення 9.00-18.00", "5", "warehouse", "9", "Київ"],
    ["Відділення №5: 9.00-18.00", "5", "warehouse", "9", "Київ"],
    ["5 відділення 2-й поверх", "5", "warehouse", "2", "Київ"],
    ["5 поштомат 3-й під'їзд", "5", "locker", "3", "Київ"],
    ["вул. Соборна, 5 відділення (10 кг)", "5", "warehouse", "10", "Київ"],
    ["вул. Соборна, 5 відділення (8 поверх)", "5", "warehouse", "8", "Київ"],
    ["вул. Соборна, 5 відділення: 8 Березня 22", "5", "warehouse", "8", "Київ"],
    ["НП: 5 відділення 8 березня", "5", "warehouse"],
    ["5-те відділення", "5", "warehouse"],
    ["5 відд., бульвар Шевченка №8", "5", "warehouse"],
    ["5 відд, бульвар Шевченка №8", "5", "warehouse", "8", "Київ"],
    ["5 відділення 40-річчя Перемоги 8", "5", "warehouse", "40", "Київ"],
    ["Соборна, 22 відділення НП №5", "5", "warehouse", "22", "Київ"],
    ["Соборна, 22 відділення: №5", "5", "warehouse", "22", "Київ"],
    ["бульвар Шевченка, 22 відділення НП №5", "5", "warehouse", "22", "Київ"],
    ["бульвар Шевченка №8, 5 відділення", "5", "warehouse", "8", "Київ"],
    ["бульвар Шевченка №8, відділення №5", "5", "warehouse", "8", "Київ"],
    ["площа Незалежності №8, відділення №5", "5", "warehouse", "8", "Київ"],
    ["пр-т Миру №8, відділення №5", "5", "warehouse", "8", "Київ"],
    ["вулиця Соборна №8, відділення №5", "5", "warehouse", "8", "Київ"],
    ["вул. Соборна, 22 або №5 відділення", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна 22 або №5 відділення (2-й поверх)", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 або НП 5 відділення", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна, 22 або 5 відділення", "5", "warehouse", "22", "Київ"],
    ["вул. Соборна №8, 5 відділення", "5", "warehouse", "8", "Київ"],
    ["Нова Пошта 5 поштомат, ТЦ №8", "5", "locker", "8", "Київ"],
    ["Поштомат №5, ТЦ №8", "5", "locker"],
    ["5 поштомат: всередині відділення №8", "5", "locker"],
    ["Відділення №5, 2 відділення банку", "5", "warehouse"],
  ]) {
    const recipient = { ...order, department };
    const same = poll(initial, { WarehouseRecipientNumber: branch }, recipient);
    assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, department);
    const other = poll(initial, { CityRecipient: city, WarehouseRecipientNumber: otherBranch }, recipient);
    assert.equal(other.shipment.carrier.stage, "mismatch", department);
    assert.equal(other.review?.phase, "pending", department);
    assert.deepEqual(other.review.disputed, city === "Київ" ? ["branch"] : ["city", "branch"], department);
    assert.deepEqual(other.review.summary.order, { city: "Київ", region: "Київська", branch, kind }, department);
    assert.doesNotMatch(JSON.stringify(other.review), /Травня|Березня|Соборна|Шевченка|ТЦ|всередині/);
    const opposite = kind === "locker" ? "Відділення №" : "Поштомат №";
    const wrongKind = poll(initial, { WarehouseRecipientNumber: branch, WarehouseRecipient: opposite + branch }, recipient);
    assert.deepEqual(wrongKind.review?.disputed, ["kind"], department);
    assert.equal(provenReceipt(wrongKind.shipment, recipientKey(recipient)), false);
  }
});

test("units and opening hours after a numbered pickup cannot replace its number or type", () => {
  for (const prefix of [
    "вул. Соборна, 5 відділення", "вул. Соборна 22, №5 відділення",
    "Київ №5 відділення", "Київ 5 відділення", "Київ НП #5 відділення",
    "5-те відділення", "Відділення №5", "Відділення номер 5",
  ]) {
    for (const separator of [" ", " - ", ": ", " НП ", ", "]) {
      for (const tail of [
        "8 поверх", "2-й поверх", "8 під'їзд", "3-й під’їзд", "2 вхід", "2-й корпус",
        "24/7", "9:00-18:00", "9.00-18.00", "8 кг", "8 м", "8 хв", "8 Березня 22",
      ]) {
        const department = prefix + separator + tail;
        const recipient = { ...order, department };
        assert.equal(provenReceipt(poll(initial, changed, recipient).shipment, recipientKey(recipient)), true, department);
        const other = poll(initial, { ...hidden, ...redirect, WarehouseRecipientNumber: tail.match(/^\d+/)[0] }, recipient);
        assert.equal(other.review?.summary?.order.branch, "5", department);
        assert.equal(other.review.summary.order.kind, "warehouse", department);
      }
    }
  }
});

const checkHeldPickup = (recipient, WarehouseRecipientNumber, WarehouseRecipient) => {
  const held = poll(initial, { WarehouseRecipientNumber, WarehouseRecipient }, recipient);
  assert.equal(held.shipment.carrier.stage, "mismatch", recipient.department);
  assert.equal(held.review, null, recipient.department);
};

const checkHeldHours = (department) => {
  for (const number of ["7", "24"]) {
    checkHeldPickup({ ...order, department }, number, "Відділення №" + number);
    checkHeldPickup({ ...order, department }, number, "Поштомат №" + number);
  }
};

test("round-the-clock hours between pickup types preserve the first numbered branch", () => {
  for (const department of ["5 відділення 24/7 поштомат", "5 відділення 24 / 7 поштомат"]) {
    const recipient = { ...order, department };
    checkHeldPickup(recipient, "24", "Відділення №24");
    checkHeldPickup(recipient, "7", "Поштомат №7");
    checkHeldPickup(recipient, "5", "Поштомат №5");
    const same = poll(initial, { ...changed, WarehouseRecipient: "Відділення №5" }, recipient);
    assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, department);
  }
});

test("round-the-clock hours before a different numbered pickup cannot identify the first point", () => {
  const recipient = { ...order, department: "Поштомат 24/7 відділення №5" };
  checkHeldPickup(recipient, "24", "Поштомат №24");
  checkHeldPickup(recipient, "7", "Відділення №7");
  checkHeldPickup(recipient, "5", "Відділення №5");
  checkHeldPickup(recipient, "", "");
});

test("an abbreviated branch after hours still competes with the first locker", () => {
  for (const department of ["5 поштомат 24/7 відд.", "Поштомат №5 24 / 7 відд."]) {
    const recipient = { ...order, department };
    const same = poll(initial, { ...changed, WarehouseRecipient: "Поштомат №5" }, recipient);
    assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, department);
    checkHeldPickup(recipient, "5", "Відділення №5");
    checkHeldPickup(recipient, "8", "Відділення №8");
    checkHeldHours(department);
  }
});

const checkDescribedPickup = (department, branch, kind, ...otherNumbers) => {
  const recipient = { ...order, department };
  const currentKey = recipientKey(recipient);
  const same = poll(initial, { WarehouseRecipientNumber: branch }, recipient);
  assert.equal(provenReceipt(same.shipment, currentKey), true, department);
  const opposite = kind === "locker" ? "Відділення №" : "Поштомат №";
  const wrongKind = poll(initial, { WarehouseRecipientNumber: branch, WarehouseRecipient: opposite + branch }, recipient);
  assert.deepEqual(wrongKind.review?.disputed, ["kind"], department);
  assert.equal(provenReceipt(wrongKind.shipment, currentKey), false, department);
  for (const WarehouseRecipientNumber of otherNumbers) {
    for (const [fields, verifyRecipient] of [[{}, false], [{ ...hidden, ...redirect }, true]]) {
      const wrong = poll(initial, { ...fields, WarehouseRecipientNumber }, recipient);
      assert.equal(provenReceipt(wrong.shipment, currentKey), false, department);
      assert.equal(wrong.review?.phase, "pending", department);
      assert.deepEqual(wrong.review.disputed, ["branch"], department);
      assert.deepEqual(wrong.review.summary, {
        order: { city: "Київ", region: "Київська", branch, kind },
        carrier: { city: "Київ", region: null, branch: WarehouseRecipientNumber, kind: null },
        verifyRecipient,
      }, department);
    }
  }
};

test("round-the-clock hours do not supply a second number before a repeated branch type", () => {
  checkDescribedPickup("5 відділення 24/7 відділення", "5", "warehouse", "7", "24");
});

test("leading hours leave a numbered locker available for a scoped decision", () => {
  for (const department of [
    "24/7 поштомат №5", "24 / 7 поштомат №5", "24/7, поштомат №5", "24/7 Нова Пошта поштомат №5",
    "Київ НП 24/7 поштомат №5", "Київ 24 / 7, поштомат №5", "вул. Тестова 22 НП 24/7 поштомат №5",
  ]) {
    checkDescribedPickup(department, "5", "locker", "7", "24");
    const recipient = { ...order, department };
    const same = poll(initial, { ...changed, WarehouseRecipient: "Поштомат №5" }, recipient);
    assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, department);
  }
});

test("a city prefix keeps the numbered pickup distinct from a parenthetical unit or distance", () => {
  checkDescribedPickup("Київ 5 відділення (2-й поверх)", "5", "warehouse", "2");
  checkDescribedPickup("Київ 5 відділення (до 30 кг)", "5", "warehouse", "30");
  checkDescribedPickup("Київ №5, відділення 9.00-18.00", "5", "warehouse", "9");
  checkDescribedPickup("Київ №5 поштомат 3-й під’їзд", "5", "locker", "3");
  checkDescribedPickup("Київ #5 відділення 10 кг", "5", "warehouse", "10");
  checkDescribedPickup("Київ, 5 відділення Нової пошти 200 м від метро", "5", "warehouse", "200");
  checkDescribedPickup("Київ, 5 відділення НП 200 м від метро", "5", "warehouse", "200");
  checkDescribedPickup("вул. Соборна, 22 відділення НП 5 м Київ", "5", "warehouse", "22");
});

test("consecutive descriptions cannot turn a floor or entrance into a pickup number", () => {
  for (const detail of ["24/7", "9:00-18:00", "200 м від метро", "10 кг", "8 Березня 22", "2-й під'їзд"]) {
    checkDescribedPickup("5 поштомат 1 поверх " + detail, "5", "locker", "1");
    checkDescribedPickup("Київ №5 відділення НП 1 поверх " + detail, "5", "warehouse", "1");
  }
  checkDescribedPickup("вул. Соборна, 5 відділення 2 під'їзд 1 поверх", "5", "warehouse", "2", "1");
  checkDescribedPickup("5 поштомат НП 1 поверх 200 м від метро", "5", "locker", "1", "200");
});

test("compound locations preserve the pickup number and type before a description", () => {
  const qualified = ["Київська обл., м. Бровари", "Київ (Оболонь)", "Київ, 3-й мікрорайон"];
  for (const place of ["Київ, Оболонь", ...qualified]) {
    checkDescribedPickup(place + " 5 відділення 2-й поверх", "5", "warehouse", "2", "77");
    checkDescribedPickup(place + " НП №5 поштомат (1 поверх 24/7)", "5", "locker", "1", "77");
  }
  for (const place of [...qualified, "Київ, Оболонський район", "Київська обл., місто Бровари"]) {
    checkDescribedPickup(place + " 5 відділення 9:00-18:00", "5", "warehouse", "9", "77");
  }
  checkDescribedPickup("Київ, Оболонь №5 відділення 9:00-18:00", "5", "warehouse", "9", "77");
  checkDescribedPickup("Київ (мікрорайон №3) 5 відділення 2-й поверх", "5", "warehouse", "3", "2");
  checkDescribedPickup("Київ, Оболонь,5 відділення 2 поверх", "5", "warehouse", "2");
});

test("a location inside a pickup description cannot change the primary type or number", () => {
  checkDescribedPickup("5 поштомат 2 поверх, всередині відділення №18", "5", "locker", "2", "18");
  checkDescribedPickup("Київ (Оболонь) 5 поштомат НП 1 поверх 24/7, всередині відділення №18", "5", "locker", "18");
  checkDescribedPickup("вул. Соборна №22, 5 поштомат 2 поверх, всередині відділення №18", "5", "locker", "22", "18");
});

test("a pickup after the order city or a complete address survives entrance directions", () => {
  for (const prefix of ["", "Київ, ", "м. Київ ", "Kyiv, ", "Київ №", "вул. Соборна 22, "]) {
    checkDescribedPickup(prefix + "5 відділення 2 вхід збоку", "5", "warehouse", "2");
    checkDescribedPickup(prefix + "5 поштомат 2 вхід через арку", "5", "locker", "2");
  }
  checkDescribedPickup("Київ 5 відділення (2 вхід збоку)", "5", "warehouse", "2");
  checkDescribedPickup("5 відділення 2 вхід з двору", "5", "warehouse", "2");
  checkDescribedPickup("вул. Соборна 22 або №5 відділення 2 вхід збоку", "5", "warehouse", "2", "22");
});

test("a comma separates address details from a numbered pickup before entrance directions", () => {
  checkDescribedPickup("вул. Соборна 22, корпус 3, відділення 5 вхід збоку", "5", "warehouse", "3", "22");
  checkDescribedPickup("вул. Соборна 22, кв. 3, відділення 5 вхід збоку", "5", "warehouse", "3", "22");
  checkDescribedPickup("Київ 22, відділення 5 вхід збоку", "5", "warehouse", "22");
});

test("a calendar street name still needs its house number before the pickup", () => {
  checkDescribedPickup("8 Березня, 22 відділення 5 вхід збоку", "5", "warehouse", "8", "22");
});

test("a marked pickup after a parenthesized floor retains its number and type", () => {
  checkDescribedPickup("вул. Соборна 22, відділення (2 поверх) №5", "5", "warehouse", "2", "22", "77");
});

test("a marked pickup after a separated description still identifies the ordered point", () => {
  for (const detail of ["(2 поверх),", "(2 поверх) -", "2 поверх,", "(вхід збоку)", "(9.00-18.00)"]) {
    checkDescribedPickup("вул. Соборна 22, відділення " + detail + " №5", "5", "warehouse", "2", "22", "77");
  }
  checkDescribedPickup("вул. Соборна 22, поштомат (2 поверх), №5", "5", "locker", "2", "77");
});

test("a marked pickup after a weight limit, hours or entrance directions retains its number and type", () => {
  for (const detail of ["(до 30 кг)", "(до 30 кг),", "(30 кг)", "до 30 кг,", "9.00-18.00,", "вхід збоку,", "(до 30 кг) -"]) {
    checkDescribedPickup("вул. Соборна 22, відділення " + detail + " №5", "5", "warehouse", "9", "22", "30", "77");
  }
  checkDescribedPickup("вул. Соборна 22, поштомат (до 30 кг) №5", "5", "locker", "30", "77");
});

test("a marked pickup separated by a comma after the city or street address precedes the entrance number", () => {
  for (const place of ["Київ", "вул. Соборна 22,"]) {
    checkDescribedPickup(place + " №5, відділення 2 вхід збоку", "5", "warehouse", "2", "22");
  }
  for (const place of ["вул. Соборна №22", "вул. Соборна 22, кв. №3", "Соборна №22"]) {
    checkDescribedPickup(place + ", відділення 5 вхід збоку", "5", "warehouse", "22", "3");
  }
});

test("a marked pickup after a district survives a comma and opening hours", () => {
  checkDescribedPickup("Київ, Оболонь №5, відділення 9.00-18.00", "5", "warehouse", "9", "77");
});

test("additional numbered components leave the pickup on the same side of its label", () => {
  for (const detail of ["корпус 2", "корпус 2 поверх 3", "корпус 2 вхід з двору"]) {
    checkDescribedPickup("вул. Соборна 22 відділення 5 " + detail, "5", "warehouse", "22", "2");
    checkDescribedPickup("вул. Соборна №22, відділення 5 " + detail, "5", "warehouse", "22", "2");
    checkDescribedPickup("Соборна 22, поштомат 5 " + detail, "5", "locker", "22", "2");
    checkDescribedPickup("Київ 5 відділення " + detail, "5", "warehouse", "2", "77");
  }
});

test("only a numbered brand before the city competes with a described pickup", () => {
  checkDescribedPickup("Нова Пошта Київ 5 відділення 2-й поверх", "5", "warehouse", "2", "77");
  checkDescribedPickup("Нова Пошта, Київ 5 поштомат 9.00-18.00", "5", "locker", "9", "77");
  checkDescribedPickup("НП Київ 5 поштомат 2 вхід збоку", "5", "locker", "2", "77");
  for (const department of [
    "Нова Пошта 8, Київ 5 відділення 2-й поверх", "Нова Пошта 8, вул. Соборна 22 відділення 5 вхід збоку",
    "Нова Пошта 8, вул. Соборна 22, відділення (2 поверх) №5",
  ]) {
    const recipient = { ...order, department };
    const first = poll(initial, { WarehouseRecipientNumber: "8" }, recipient);
    assert.equal(provenReceipt(first.shipment, recipientKey(recipient)), true, department);
    const other = poll(initial, changed, recipient);
    assert.equal(other.shipment.carrier.stage, "mismatch", department);
    assert.equal(other.review, null, department);
  }
});

test("a location colon protects the described locker from a nested warehouse", () => {
  checkDescribedPickup("5 поштомат 2 поверх: вул. Соборна 22, відділення №18", "5", "locker", "2", "18");
  for (const department of ["5 поштомат 9:00-18:00, поштомат №8", "5 поштомат 2 поверх, НП: №8"]) {
    const other = poll(initial, { WarehouseRecipientNumber: "8" }, { ...order, department });
    assert.equal(other.shipment.carrier.stage, "mismatch", department);
    assert.equal(other.review, null, department);
  }
});

test("a house before an unnumbered pickup supplies neither a house nor a floor for comparison", () => {
  for (const [department, kind, sameKind, opposite] of [
    ["вул. Соборна 22, відділення", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення вхід збоку", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення 2 поверх", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна №22, відділення 2 поверх", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення (2 поверх) буд. №7", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення (2 поверх), буд. №7", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення (2 поверх): магазин №7", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення (2 поверх): поштомат №8", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення до 30 кг, буд. №7", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення 9.00-18.00: магазин №7", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22 24/7 відділення", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22 24 / 7 поштомат", "locker", "Поштомат", "Відділення"],
    ["вул. Соборна 22, відділення вхід збоку, магазин №7", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна 22, відділення (до 30 кг біля аптеки №7)", "warehouse", "Відділення", "Поштомат"],
    ["вул. Соборна №22, поштомат 2 поверх", "locker", "Поштомат", "Відділення"],
  ]) {
    const recipient = { ...order, department, deliveryType: "warehouse" };
    const same = poll(initial, { ...changed, WarehouseRecipient: sameKind + " №5" }, recipient);
    assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, department);
    const other = poll(initial, { ...changed, WarehouseRecipient: opposite + " №5" }, recipient);
    assert.deepEqual(other.review?.disputed, ["kind"], department);
    assert.deepEqual(other.review.summary.order, { city: "Київ", region: "Київська", branch: null, kind });
    assert.equal(destinationChecks(recipient, {}).branch, null);
  }
});

const checkUncertainPickup = (department) => {
  const recipient = { ...order, department, deliveryType: "warehouse" };
  const currentKey = recipientKey(recipient);
  const visible = { WarehouseRecipientNumber: "77", WarehouseRecipient: "Відділення №77" };
  assert.equal(destinationChecks(recipient, {}).branch, null);
  const prior = approve(poll(initial, visible));
  prior.review.recipientKey = currentKey;
  prior.shipment.carrier.recipientKey = currentKey;
  prior.shipment.confirmedFor = currentKey;
  for (const state of [initial, prior]) {
    for (const fields of [changed, { WarehouseRecipientNumber: "22" }, visible, { WarehouseRecipientNumber: "" }]) {
      const address = destinationChecks(recipient, { ...row, ...fields }, state.review?.destination);
      assert.equal(address.original.branch, null);
      assert.equal(address.checks.branch, "mismatch");
      assert.equal(address.changed, true);
      assert.equal(address.canAsk, false);
      assert.equal(address.exact, false);
      const result = poll(state, fields, recipient);
      assert.equal(result.review, null);
      assert.deepEqual(result.shipment.carrier.conflicts, { branch: currentKey });
      assert.equal(result.shipment.confirmedFor, null);
      assert.equal(provenReceipt(result.shipment, currentKey), false);
    }
    const moved = poll(state, { ...visible, ...redirect }, recipient);
    assert.equal(moved.review?.phase, "redirected");
    assert.equal(moved.review.summary, null);
    assert.equal(provenReceipt(moved.shipment, currentKey), false);
  }
  assert.equal(poll(initial, { ...visible, PhoneRecipient: "380500000001" }, recipient).review?.phase, "identity");
  assert.equal(poll(prior, { ...visible, StatusCode: 105 }, recipient).shipment.carrier.stage, "return");
};

test("hours alone or with conflicting unnumbered types cannot establish a pickup", () => {
  for (const department of [
    "24/7", "24 / 7", "24/7 НП", "24/7 магазин №5", "Київ НП 24 / 7 магазин №5",
    "Відділення 24/7 поштомат", "Поштомат 24 / 7 відд.", "Поштомат/відділення 24/7", "Відділення 24 / 7 поштомат №5",
  ]) {
    checkUncertainPickup(department);
    checkHeldHours(department);
  }
});

test("a two-way pickup ambiguity blocks both candidates, missing points and prior consent", () => {
  checkUncertainPickup("Соборна, 22 відділення 5 вхід збоку");
  const prefixed = { ...order, department: "Київ, Соборна, 22 відділення 5 вхід збоку", deliveryType: "warehouse" };
  const result = poll(initial, { WarehouseRecipientNumber: "22" }, prefixed);
  assert.deepEqual(result.shipment.carrier.conflicts, { branch: recipientKey(prefixed) });
  assert.equal(result.review, null);
});

test("a postal code cannot resolve a two-way pickup ambiguity", () => {
  checkUncertainPickup("Київ 02000, Соборна, 22 відділення 5 вхід збоку");
});

test("only direct evidence after an order correction clears an uncertain pickup", () => {
  const recipient = { ...order, department: "Соборна, 22 відділення 5 вхід збоку" };
  const blocked = poll(initial, { WarehouseRecipientNumber: "" }, recipient);
  const corrected = { ...recipient, address: "м. Соборна" };
  const incomplete = poll(blocked, { CityRecipient: "Соборна", WarehouseRecipientNumber: "" }, corrected);
  assert.deepEqual(incomplete.shipment.carrier.conflicts, { branch: recipientKey(recipient) });
  const direct = poll(incomplete, { CityRecipient: "Соборна", WarehouseRecipientNumber: "22" }, corrected);
  assert.equal(provenReceipt(direct.shipment, recipientKey(corrected)), true);
  const wrong = poll(initial, { ...changed, CityRecipient: "Соборна" }, corrected);
  assert.equal(wrong.review?.summary.order.branch, "22");
  const edited = { ...recipient, department: "Відділення №77: вул. Соборна 22" };
  const resolved = poll(blocked, { WarehouseRecipientNumber: "77" }, edited);
  assert.equal(provenReceipt(resolved.shipment, recipientKey(edited)), true);
});

test("a street number before a pickup cannot displace its number before an access direction", () => {
  for (const prefix of ["вул. Соборна 22, ", "вул. Соборна 22 ", "вул. Соборна, 22 "]) {
    for (const detail of ["вхід збоку", "вхід через арку", "вхід від парку", "вхід з двору", "корпус А", "корпус 2"]) {
      checkDescribedPickup(prefix + "відділення 5 " + detail, "5", "warehouse", "22");
      checkDescribedPickup(prefix + "поштомат НП 5 " + detail, "5", "locker", "22");
    }
  }
});

test("a marked pickup inside parentheses outranks the house and any following description", () => {
  checkDescribedPickup("вул. Соборна, 22 відділення (№5, біля парку)", "5", "warehouse", "22");
  checkDescribedPickup("вул. Соборна 22, відділення (№5, біля парку)", "5", "warehouse", "22");
  checkDescribedPickup("вул. Соборна 22 відділення (номер 5, до 30 кг)", "5", "warehouse", "22", "30");
  checkDescribedPickup("Соборна, 22 поштомат НП (#31, вхід з двору)", "31", "locker", "22");
});

test("access directions and separately numbered components follow the pickup after a house", () => {
  for (const marker of ["№", "#", "номер ", "Нової пошти ", "НП ", ""]) {
    for (const component of ["вхід з двору", "корпус 2", "поверх 2"]) {
      checkDescribedPickup("вул. Соборна, 22 відділення " + marker + "5 " + component, "5", "warehouse", "22", "2");
    }
  }
  checkDescribedPickup("вул. Соборна, 22 поштомат №31 вхід", "31", "locker", "22");
  checkDescribedPickup("Соборна 22, відділення 5 вхід з двору", "5", "warehouse", "22");
  checkDescribedPickup("вул. Соборна №22, відділення 5 корпус 2", "5", "warehouse", "22", "2");
  checkDescribedPickup("вул. Соборна, 5 відділення - 2 вхід", "5", "warehouse", "2");
  checkDescribedPickup("Київ 5 поштомат (вхід 2)", "5", "locker", "2");
});

test("a brand or number word without a clear pickup cannot supply a new point for a decision", () => {
  for (const department of [
    "Нової пошти 5", "НП номер 5", "номер 5", "Відділення Нової пошти 2-й поверх",
    "Поштомат Нової пошти 1/2", "Поштомат Нової пошти 24/7", "Відділення НП 9.00-18.00",
  ]) {
    const result = poll(initial, { ...hidden, ...redirect, WarehouseRecipientNumber: "77" }, { ...order, department });
    assert.equal(result.review?.phase, "redirected", department);
  }
});

test("both checkout locker labels retain their type and a safe display across hidden redirects", () => {
  for (const department of ["Поштомат 'Нова Пошта' №35035", "Почтомат 'Новая Почта' №35035"]) {
    const recipient = { ...order, department };
    const fields = { WarehouseRecipientNumber: "35035", WarehouseRecipient: "Поштомат №35035" };
    assert.equal(provenReceipt(poll(initial, fields, recipient).shipment, recipientKey(recipient)), true);
    const other = poll(initial, { ...fields, WarehouseRecipient: "Відділення №35035" }, recipient);
    assert.deepEqual(other.review?.disputed, ["kind"], department);
    const pending = poll(initial, { ...hidden, ...redirect, WarehouseRecipientNumber: "35036" }, recipient);
    assert.deepEqual(pending.review?.summary.order, { city: "Київ", region: "Київська", branch: "35035", kind: "locker" });
    assert.equal(pending.review.summary.verifyRecipient, true);
    assert.doesNotMatch(JSON.stringify(pending.review), /Пошта|Почта/);
  }
});

test("a numbered locker needs a fresh direct receipt after a hidden recipient redirect", () => {
  for (const [department, branch, other] of [
    ["5 поштомат, ТЦ №8", "5", "8"],
    ["вул. Соборна, 22 поштомат Нової Пошти №31", "31", "22"],
  ]) {
    const recipient = { ...order, department };
    const fields = { ...hidden, WarehouseRecipientNumber: other };
    const pending = poll(initial, { ...fields, ...redirect }, recipient);
    assert.deepEqual(pending.review?.summary, {
      order: { city: "Київ", region: "Київська", branch, kind: "locker" },
      carrier: { city: "Київ", region: null, branch: other, kind: null },
      verifyRecipient: true,
    });
    const yes = approve(pending);
    const repeated = poll(yes, { ...fields, ...redirect }, recipient);
    assert.equal(repeated.review, yes.review);
    assert.equal(repeated.shipment.carrier.stage, "redirected");
    assert.equal(provenReceipt(repeated.shipment, recipientKey(recipient)), false);
    assert.equal(provenReceipt(poll(repeated, fields, recipient).shipment, recipientKey(recipient)), true);
  }
});

test("competing order points keep the first number for comparison only", () => {
  for (const department of [
    "5 або 8 відділення", "НП 5 або 8 відділення", "5 чи 8 поштомат", "5 і 8 відділення",
    "5 або 8 відділення - 2 поверх", "вул. Соборна 22, 5 або 8 відділення: 2 поверх",
    "5 або 8 відділення - 2-й поверх", "5 чи 8 поштомат 9.00-18.00",
    "Київ, 5 або 8 відділення (2-й поверх)", "Київ 5 або 8 відділення (2-й поверх)",
    "Київ (Оболонь) 5 або 8 відділення 2 поверх 24/7", "5 або 8 відділення НП 2 поверх 24/7",
    "відділення 2 поверх, №5, поштомат №8", "5 відділення 2 поверх, або №8", "5 поштомат 2 поверх, поштомат №8", "5 відділення 1 поверх, інший №8",
    "5 відділення 2 поверх (відділення №8)", "5 відділення 2 поверх - №8",
    "вул. Соборна 22, відділення (2 поверх) №5 або №8", "Київ, Оболонь №5, відділення 9.00-18.00, або №8",
    "Київ, Оболонь №5, відділення (2 поверх) №8",
    "вул. Соборна 22, відділення (2 поверх), №5 або №8",
    "вул. Соборна 22, відділення (до 30 кг) №5 або №8", "вул. Соборна 22, відділення 9.00-18.00, №5 або №8",
    "вул. Соборна, 22 відділення (№5 або №8, біля парку)",
    "Відділення 5 або 8 відділення",
    "Відділення номер 5 або 8", "Поштомат Нової пошти 5 або 8",
    "№5, відділення номер 8", "НП №5, відділення номер 8", "НП, №5, відділення номер 8",
    "Нова Пошта: 5 та 8 відділення", "НП №5 й №8 відділення", "5 или 8 отделение", "НП 5 и НП 8 почтомат",
    "вул. Соборна, 22 відділення НП №5 або №8", "вул. Соборна, 22 відділення НП №5 або 8",
    "5 відділення або №8", "5 відділення, №8", "5 відділення, або №8",
    "5 відділення або 8 відділення", "5 відділення, поштомат №8", "Відділення №5 чи відділення №8",
    "5 відділення й №8", "5 відділення, відд. №8", "5 відділення, ТЦ №9, або №8",
  ]) {
    const recipient = { ...order, department };
    assert.equal(provenReceipt(poll(initial, changed, recipient).shipment, recipientKey(recipient)), true, department);
    const wrong = poll(initial, { WarehouseRecipientNumber: "8" }, recipient);
    assert.equal(wrong.shipment.carrier.stage, "mismatch", department);
    assert.equal(wrong.review, null, department);
    const masked = poll(initial, { ...hidden, WarehouseRecipientNumber: "8", ...redirect }, recipient);
    assert.equal(masked.review?.phase, "redirected", department);
  }
});

test("competing numbers of one pickup type cannot prove receipt at the opposite type", () => {
  for (const [department, WarehouseRecipient] of [
    ["Відділення №5 або 8 відділення", "Поштомат №5"],
    ["Поштомат №5, 8 поштомат", "Відділення №5"],
    ["5 або 8 відділення", "Поштомат №5"],
    ["НП 5 чи 8 поштомат", "Відділення №5"],
  ]) {
    const recipient = { ...order, department };
    const wrong = poll(initial, { ...changed, WarehouseRecipient }, recipient);
    assert.equal(wrong.shipment.carrier.stage, "mismatch", department);
    assert.equal(wrong.review, null, department);
    assert.equal(provenReceipt(poll(initial, changed, recipient).shipment, recipientKey(recipient)), true, department);
  }
});

test("mixed pickup alternatives keep only the first typed number for comparison", () => {
  for (const [department, primary, other] of [
    ["5 відділення, поштомат №8", "Відділення", "Поштомат"],
    ["5 поштомат, відділення №8", "Поштомат", "Відділення"],
  ]) {
    const recipient = { ...order, department };
    const receipt = (state) => provenReceipt(state.shipment, recipientKey(recipient));
    assert.equal(receipt(poll(initial, changed, recipient)), true);
    assert.equal(receipt(poll(initial, { ...changed, WarehouseRecipient: primary + " №5" }, recipient)), true);
    for (const number of ["5", "8"]) {
      const wrong = poll(initial, { WarehouseRecipientNumber: number, WarehouseRecipient: other + " №" + number }, recipient);
      assert.equal(receipt(wrong), false, department);
      assert.equal(wrong.review, null);
    }
  }
  const untyped = { ...order, department: "№5, поштомат №8" };
  const first = poll(initial, { ...changed, WarehouseRecipient: "Відділення №5" }, untyped);
  assert.equal(provenReceipt(first.shipment, recipientKey(untyped)), true);
});

test("competing carrier numbers cannot be resolved by preferring the named pickup", () => {
  const WarehouseRecipient = "Нова Пошта 1 Травня 22, відділення 5";
  const approved = approve(poll(initial, changed));
  for (const WarehouseRecipientNumber of ["1", "5"]) {
    const fields = { WarehouseRecipient, WarehouseRecipientNumber };
    const result = poll(initial, fields);
    assert.equal(result.review, null);
    assert.equal(provenReceipt(result.shipment, key), false);
    assert.equal(provenReceipt(poll(approved, fields).shipment, key), false);
  }
});

test("only the primary pickup heading identifies the branch, including after a label colon", () => {
  for (const WarehouseRecipient of [
    "1-ше відділення", "Відділення №1; вул. Соборна, 33", "Відділення: №1",
    "Відділення №1, 2 відділення банку",
    "Відділення: 1: бульв. Шевченка, 5, під'їзд №2", "Пункт видачі: Відділення №1: вул. Соборна",
    "Відділення №1: вул. Київська, 24 (Відділення №12)", "Відділення №1: бульв. Шевченка, 5, під'їзд №2",
  ]) {
    const fields = { WarehouseRecipient, WarehouseRecipientNumber: "" };
    assert.equal(provenReceipt(poll(initial, fields).shipment, key), true, WarehouseRecipient);
    const recipient = { ...order, department: "Відділення №9" };
    const pending = poll(initial, fields, recipient);
    assert.equal(pending.review?.destination.branch, "1", WarehouseRecipient);
    assert.equal(provenReceipt(pending.shipment, recipientKey(recipient)), false);
    const yes = approve(pending);
    const fresh = poll(yes, { WarehouseRecipient: "Відділення №1" }, recipient);
    assert.equal(provenReceipt(fresh.shipment, recipientKey(recipient)), true);
    const conflict = poll(yes, { WarehouseRecipient, WarehouseRecipientNumber: "9" }, recipient);
    assert.equal(conflict.review, null);
    assert.equal(provenReceipt(conflict.shipment, recipientKey(recipient)), false);
  }
});

test("a locker inside a warehouse keeps its own number and type across polls", () => {
  const description = 'Поштомат "Нова Пошта" №39339: вул. Хрещатик, 16а, всередині відділення №543';
  const fields = { WarehouseRecipient: description, WarehouseRecipientNumber: "39339" };
  for (const department of [description, "Поштомат №39339"]) {
    const recipient = { ...order, department };
    assert.equal(provenReceipt(poll(initial, fields, recipient).shipment, recipientKey(recipient)), true);
    const other = poll(initial, { WarehouseRecipientNumber: "543", WarehouseRecipient: "Відділення №543" }, recipient);
    assert.equal(provenReceipt(other.shipment, recipientKey(recipient)), false);
    assert.deepEqual(other.review?.disputed, ["branch", "kind"]);
    assert.equal(other.review.summary.order.branch, "39339");
    assert.doesNotMatch(JSON.stringify(other.review), /Хрещатик|16а/);
  }
  const recipient = { ...order, department: "Поштомат №1" };
  const pending = poll(initial, { ...hidden, WarehouseRecipientNumber: "39339" }, recipient);
  const yes = approve(pending);
  const fresh = poll(yes, { ...hidden, ...fields }, recipient);
  assert.equal(fresh.review, yes.review);
  assert.equal(provenReceipt(fresh.shipment, recipientKey(recipient)), true);
  assert.equal(poll(fresh, { ...fields, WarehouseRecipientNumber: "543" }, recipient).review, null);
  assert.doesNotMatch(JSON.stringify([fresh.review, fresh.shipment.carrier]), /Хрещатик|16а|"543"|Петренко|38050000000/);
});

test("single-quoted locker labels distinguish a warehouse with the same number on either side", () => {
  const locker = "Поштомат 'Нова Пошта' №35035";
  const warehouse = "Відділення №35035";
  for (const [department, WarehouseRecipient] of [[locker, warehouse], [warehouse, locker]]) {
    const recipient = { ...order, department };
    const fields = { WarehouseRecipient, WarehouseRecipientNumber: "35035" };
    const pending = poll(initial, fields, recipient);
    assert.deepEqual(pending.review?.disputed, ["kind"]);
    assert.equal(provenReceipt(pending.shipment, recipientKey(recipient)), false);
    assert.equal(provenReceipt(poll(approve(pending), fields, recipient).shipment, recipientKey(recipient)), true);
  }
  const other = poll(initial, { WarehouseRecipientNumber: "777" }, { ...order, department: locker });
  assert.deepEqual(other.review?.disputed, ["branch"]);
  assert.equal(other.review.summary.order.kind, "locker");
  const noMarker = { WarehouseRecipient: "Поштомат 'Нова Пошта' 35035: вул. Соборна, 31", WarehouseRecipientNumber: "" };
  assert.equal(poll(initial, noMarker).review?.destination.branch, "35035");
});

test("a pickup point with a longer label still supplies its explicit number", () => {
  const fields = { WarehouseRecipient: "Пункт видачі №555, вул. Чорновола 41", WarehouseRecipientNumber: "" };
  const pending = poll(initial, fields);
  assert.equal(pending.review?.destination.branch, "555");
  assert.equal(provenReceipt(poll(approve(pending), fields).shipment, key), true);
  assert.doesNotMatch(JSON.stringify(pending.review), /Чорновола/);
});

test("a redacted matching city stays bound to the order and cannot hide a change", () => {
  const recipient = { ...order, name: "Володимир", address: "м. Володимир" };
  const fields = { ...hidden, CityRecipient: "Володимир" };
  const pending = poll(initial, fields, recipient);
  assert.deepEqual(pending.review?.disputed, ["branch"]);
  assert.equal(pending.review.summary.order.city, null);
  assert.equal(pending.review.summary.carrier.city, null);
  assert.doesNotMatch(JSON.stringify(pending.review), /Володимир/);
  const yes = approve(pending);
  const currentKey = recipientKey(recipient);
  assert.equal(provenReceipt(poll(yes, fields, recipient).shipment, currentKey), true);
  for (const CityRecipient of ["", "Львів", "Петренко"]) {
    const next = poll(yes, { ...fields, CityRecipient }, recipient);
    assert.equal(provenReceipt(next.shipment, currentKey), false);
    assert.notEqual(next.review?.phase, "pending");
  }
});

test("the same question survives spelling, masks and outages without trusting transit or trustee fields", () => {
  const fields = {
    CityRecipient: "м. Кам’янець-Подільський", WarehouseRecipientNumber: null, WarehouseRecipient: "Відділення №5",
    PhoneRecipient: "38050*****00", RecipientFullName: "Петренко І.", TrusteeRecipientPhone: "380500000001",
  };
  const pending = poll(initial, fields);
  assert.equal(pending.review?.summary.verifyRecipient, true);
  const retry = poll(pending, null);
  assert.equal(retry.review, pending.review);
  const again = poll(retry, { ...fields, CityRecipient: "Кам'янець-Подільський" });
  assert.equal(again.review, pending.review);
  const accepted = poll(approve(again), {
    ...fields, StatusCode: 5, Status: "Відправлення прямує до міста Львів.", RecipientDateTime: "",
  });
  assert.equal(accepted.shipment.carrier.stage, "accepted");
  assert.equal(provenReceipt(accepted.shipment, key), false);
  assert.equal(provenReceipt(poll(accepted, fields).shipment, key), true);
});

test("an approval is dormant on incomplete or indirect observations and survives serialization", () => {
  const fields = { ...hidden, CityRecipient: "Одеса (Одеська обл.)", WarehouseRecipient: "Поштомат №5" };
  let state = JSON.parse(JSON.stringify(approve(poll(initial, fields))));
  for (const partial of [
    null, { CityRecipient: "" }, { CityRecipient: "Одеса" }, { WarehouseRecipient: "" },
    { WarehouseRecipient: "", WarehouseRecipientNumber: "" }, { OwnerDocumentNumber: "99999999999992" },
    { DateCreated: null }, { StatusCode: undefined }, { Status: {} }, { RecipientDateTime: "" },
  ]) {
    const next = poll(state, partial && { ...fields, ...partial });
    assert.equal(next.review, state.review);
    assert.equal(provenReceipt(next.shipment, key), false);
    assert.notEqual(next.shipment.carrier.identity, "missing");
    state = next;
  }
  const fresh = poll(state, { ...fields, CityRecipient: "м. Одеса, Одеської області", Status: "Невідомо" });
  assert.equal(fresh.review, state.review);
  assert.equal(provenReceipt(fresh.shipment, key), true);
  assert.equal(provenReceipt(fresh.shipment, "other"), false);
});

test("an outage after a proven receipt neither renews the proof nor revokes an earlier collection", () => {
  const fresh = poll(approve(poll(initial, hidden)), hidden);
  for (const fields of [null, { ...hidden, StatusCode: "106" }, { ...hidden, CityRecipient: "" }]) {
    const retry = poll(fresh, fields);
    assert.equal(retry.review, fresh.review);
    assert.equal(BLOCKED.has(retry.shipment.carrier.stage), false);
    assert.equal(provenReceipt(retry.shipment, key), false);
    assert.equal(provenReceipt(poll(retry, hidden).shipment, key), true);
  }
  const conflict = poll(fresh, { WarehouseRecipientNumber: "7" });
  assert.equal(BLOCKED.has(conflict.shipment.carrier.stage), true);
});

test("compatible recipient variants with a hidden phone can use consent for the shown point only", () => {
  for (const extra of [
    { RecipientFullName: "Petrenko Ivan" }, { RecipientFullNameEW: "Петренко Иван" },
    { RecipientFullName: "Петренко І." }, { CityRecipient: "Kyiv" },
  ]) {
    const fields = { ...hidden, PhoneRecipient: "38050*****00", ...extra };
    const pending = poll(initial, fields);
    assert.equal(pending.review?.phase, "pending");
    assert.equal(pending.review.summary.verifyRecipient, true);
    const yes = approve(pending);
    assert.equal(provenReceipt(poll(yes, fields).shipment, key), true);
    assert.equal(provenReceipt(poll(yes, { ...fields, WarehouseRecipientNumber: "" }).shipment, key), false);
    assert.equal(poll(yes, { ...fields, RecipientFullNameEW: "Петренко Петро" }).review.phase, "identity");
  }
});

test("unreadable name data leave approval dormant and preserve an earlier collection", () => {
  const fresh = poll(approve(poll(initial, hidden)), hidden);
  for (const RecipientFullName of ["Петренко Іван (ФОП)", "???", { name: "Petrenko" }]) {
    const fields = { ...changed, RecipientFullName };
    const waiting = poll(fresh, fields);
    assert.equal(waiting.review, fresh.review);
    assert.equal(waiting.shipment.carrier.stage, "unknown");
    assert.equal(BLOCKED.has(waiting.shipment.carrier.stage), false);
    assert.equal(provenReceipt(waiting.shipment, key), false);
    assert.equal(provenReceipt(poll(waiting, hidden).shipment, key), true);
    const pending = poll(initial, fields);
    assert.equal(pending.review?.summary.verifyRecipient, true);
    assert.equal(provenReceipt(poll(approve(pending), fields).shipment, key), false);
    assert.equal(poll(fresh, { ...fields, PhoneRecipient: "380500000001" }).review.phase, "identity");
  }
});

test("a different point replaces the question even after approval, a partial change or a return to the order point", () => {
  const first = poll(initial, changed);
  for (const state of [first, approve(first), poll(approve(first), changed)]) {
    for (const fields of [{}, { ...changed, CityRecipient: "Львів" }, { WarehouseRecipientNumber: "6" },
      { ...changed, WarehouseRecipient: "Поштомат №5" }, { ...changed, CityRecipient: "Київ (Одеська обл.)" }]) {
      const next = poll(state, fields);
      assert.equal(next.review?.phase, "pending");
      assert.notDeepEqual(next.review.destination, state.review.destination);
      assert.equal(provenReceipt(next.shipment, key), false);
    }
    const partial = poll(state, { CityRecipient: "", WarehouseRecipientNumber: "6" });
    assert.equal(partial.review?.phase, "mismatch");
    assert.equal(partial.review.summary, null);
    const later = poll(poll(partial, null), changed);
    assert.equal(later.review?.phase, "pending");
    assert.notEqual(later.review, state.review);
  }
  const edited = poll(approve(first), changed, { ...order, street: "New" });
  assert.equal(edited.review.phase, "pending");
  assert.notEqual(edited.review.recipientKey, key);
});

test("a new point replaces obsolete region and type disputes without weakening the current decision", () => {
  for (const first of [{ CityRecipient: "Київ (Одеська обл.)" }, { WarehouseRecipient: "Поштомат №1" }]) {
    const pending = poll(initial, first);
    const yes = approve(pending);
    for (const prior of [pending, yes, poll(yes, first)]) {
      const omitted = poll(prior, {});
      assert.equal(omitted.review, prior.review);
      assert.equal(provenReceipt(omitted.shipment, key), false);
      const fields = { ...changed, CityRecipient: "Луцьк" };
      const next = poll(omitted, fields);
      assert.equal(next.review?.phase, "pending");
      assert.deepEqual(next.review.disputed, ["city", "branch"]);
      assert.equal(provenReceipt(next.shipment, key), false);
      const fresh = poll(approve(next), fields);
      assert.equal(provenReceipt(fresh.shipment, key), true);
      const back = poll(fresh, changed);
      assert.deepEqual(back.review?.disputed, ["branch"]);
      assert.equal(provenReceipt(back.shipment, key), false);
      assert.equal(provenReceipt(poll(approve(back), changed).shipment, key), true);
    }
  }
});

test("returning to the order point requires a decision against the previous reported point", () => {
  const fields = { ...changed, CityRecipient: "Луцьк" };
  const pending = poll(initial, fields);
  for (const prior of [pending, approve(pending), poll(approve(pending), fields)]) {
    const back = poll(prior, {});
    assert.equal(back.review?.phase, "pending");
    assert.deepEqual(back.review.disputed, ["city", "branch"]);
    assert.deepEqual(back.review.summary.previous, {
      phase: prior.review.phase, destination: { city: "Луцьк", branch: "5", kind: null, region: null },
    });
    assert.equal(back.review.summary.carrier.city, "Київ");
    assert.equal(back.review.summary.carrier.branch, "1");
    assert.equal(poll(back, {}).review, back.review);
    assert.equal(provenReceipt(back.shipment, key), false);
    const approved = approve(back);
    assert.equal(provenReceipt(poll(approved, {}).shipment, key), true);
    assert.equal(poll(approved, fields).review?.phase, "pending");
  }
});

test("a contradictory partial row retires the question and carries safe context across an outage", () => {
  const fields = { ...changed, WarehouseRecipient: "Відділення №5: вул. Соборна, 23" };
  const pending = poll(initial, fields);
  for (const prior of [pending, approve(pending)]) {
    const retired = poll(prior, { CityRecipient: "", WarehouseRecipientNumber: "6" });
    assert.equal(retired.review?.phase, "mismatch");
    assert.equal(retired.review.summary, null);
    assert.equal(provenReceipt(retired.shipment, key), false);
    const retry = poll(JSON.parse(JSON.stringify(retired)), null);
    assert.deepEqual(retry.review, retired.review);
    assert.doesNotMatch(JSON.stringify(retry.shipment.carrier), /Соборна|Петренко|Іван|38050000000|99999999999991/);
    const back = poll(retry, {});
    assert.equal(back.review?.phase, "pending");
    assert.deepEqual(back.review.disputed, ["branch"]);
    assert.deepEqual(back.review.summary.previous, { phase: prior.review.phase, destination: prior.review.destination });
    assert.equal(provenReceipt(back.shipment, key), false);
    assert.equal(provenReceipt(poll(approve(back), {}).shipment, key), true);
    const same = poll(retry, fields);
    assert.equal(same.review?.phase, "pending");
    assert.notEqual(same.review, prior.review);
    assert.equal(provenReceipt(same.shipment, key), false);
    assert.equal(poll(retry, {}, { ...order, street: "New" }).review, null);
  }
});

test("an interrupted return can be asked again without comparing the original to itself", () => {
  const previous = approve(poll(initial, changed));
  const original = approve(poll(previous, {}));
  const retired = poll(original, { CityRecipient: "", WarehouseRecipientNumber: "6" });
  const back = poll(retired, {});
  assert.equal(back.review?.phase, "pending");
  assert.equal(back.review.summary.previous.destination.branch, "5");
  assert.equal(back.review.summary.carrier.branch, "1");
  assert.equal(provenReceipt(back.shipment, key), false);
  assert.equal(provenReceipt(poll(approve(back), {}).shipment, key), true);
});

test("new location evidence cannot broaden an approval that never specified the region or type", () => {
  const recipient = { ...order, address: "Іванівка", department: "1" };
  const fields = { ...changed, CityRecipient: recipient.address };
  const yes = approve(poll(initial, fields, recipient));
  for (const extra of [{ CityRecipient: "Іванівка (Одеська обл.)" }, { WarehouseRecipient: "Поштомат №5" }]) {
    const state = poll(yes, { ...fields, ...extra }, recipient);
    assert.equal(state.review.phase, "pending");
    assert.equal(provenReceipt(state.shipment, recipientKey(recipient)), false);
  }
  assert.equal(provenReceipt(poll(yes, fields, recipient).shipment, key), false);
});

test("a visible conflict on either name or the phone trumps the question and stays until corrected", () => {
  const pending = poll(initial, hidden);
  for (const [field, value, reason] of [
    ["PhoneRecipient", "38050*****01", "phone"], ["RecipientFullName", "Інший Покупець", "name"],
    ["RecipientFullNameEW", "Петренко П.", "nameEW"],
  ]) {
    const conflict = poll(approve(pending), { ...changed, ...redirect, [field]: value });
    assert.equal(conflict.review?.phase, "identity");
    assert.deepEqual(conflict.review.disputed, [reason]);
    assert.doesNotMatch(JSON.stringify(conflict.review), /Петренко|Покупець|38050/);
    const missing = poll(poll(conflict, null), hidden);
    const visible = poll(missing, { ...changed, RecipientFullNameEW: row.RecipientFullName });
    assert.equal(visible.review.phase, "identity");
    assert.equal(provenReceipt(visible.shipment, key), false);
  }
  const corrected = { ...order, phoneNumber: "380500000001" };
  const conflict = poll(initial, { ...changed, PhoneRecipient: corrected.phoneNumber });
  const incomplete = poll(conflict, hidden, corrected);
  assert.equal(incomplete.review.phase, "identity");
  assert.equal(poll(incomplete, { ...changed, PhoneRecipient: corrected.phoneNumber }, corrected).review.phase, "pending");
});

test("a legacy conflict needs fresh evidence and a legacy trustee dispute is harmless", () => {
  const legacy = (conflicts) => ({ shipment: { ttn, carrier: { stage: "mismatch", recipientKey: key, conflicts } } });
  for (const conflicts of [undefined, { phone: key }, { nameEW: key, city: key }]) {
    assert.equal(poll(legacy(conflicts), changed).review?.phase, "identity");
  }
  const waiting = poll(legacy({ trustee: key, branch: key }), { WarehouseRecipientNumber: "" });
  assert.equal(waiting.review, null);
  assert.deepEqual(waiting.shipment.carrier.conflicts, { branch: key });
  assert.equal(poll(waiting, changed).review.phase, "pending");
  const different = poll(legacy({ region: key }), { ...changed, CityRecipient: "Луцьк" });
  assert.deepEqual(different.review?.disputed, ["city", "branch"]);
  assert.equal(poll(legacy({ branch: key, region: key }), changed).review, null);
  assert.equal(provenReceipt(poll(legacy({ trustee: key }), {}).shipment, key), true);
});

test("a redirect needs a known new point, then direct proof even after yes", () => {
  for (const signal of [
    redirect, { ...redirect, StatusCode: "7" }, { ...redirect, Status: undefined },
    { ...redirect, Status: "Updated routing information" }, { Status: "  ПЕРЕАДРЕСОВАНО  !  " },
  ]) {
    const unknown = poll(initial, signal);
    assert.equal(unknown.review?.phase, "redirected");
    assert.equal(poll(unknown, {}).shipment.carrier.stage, "redirected");
    const pending = poll(unknown, { ...signal, ...changed });
    const again = poll(pending, { ...signal, ...changed });
    assert.equal(again.review, pending.review);
    const yes = approve(again);
    const waiting = poll(yes, { ...signal, ...changed });
    assert.equal(waiting.review, yes.review);
    assert.equal(provenReceipt(waiting.shipment, key), false);
    const fresh = poll(waiting, changed);
    assert.equal(provenReceipt(fresh.shipment, key), true);
    assert.equal(poll(fresh, { ...signal, WarehouseRecipientNumber: "6" }).review.phase, "pending");
  }
});

test("a dated standalone redirect still needs a fresh direct poll after approval", () => {
  for (const signal of [
    { StatusCode: 4, RecipientDateTime: "", Status: "Переадресовано 20.12.2026" },
    { StatusCode: "7", RecipientDateTime: "", Status: "Переадресовано 20.12.2026 11:01:02" },
    { StatusCode: 9, Status: "Переадресовано (20.12.2026, 11:01:02)" },
    { StatusCode: "10", Status: "ПЕРЕАДРЕСОВАНО(2026-12-20 11:01:02)!" },
    { StatusCode: 11, Status: "Переадресовано20-12-2026." },
  ]) {
    const unknown = poll(initial, signal);
    assert.equal(unknown.shipment.carrier.stage, "redirected", signal.Status);
    assert.equal(unknown.review?.phase, "redirected");
    const fields = { ...signal, ...changed };
    const pending = poll(unknown, fields);
    assert.equal(pending.review?.destination?.branch, "5");
    const yes = approve(pending);
    const repeated = poll(yes, fields);
    assert.equal(repeated.review, yes.review);
    assert.equal(repeated.shipment.carrier.stage, "redirected");
    assert.equal(provenReceipt(repeated.shipment, key), false);
    assert.doesNotMatch(JSON.stringify(repeated), /Переадресовано|2026-|20[.-]12|11:01/iu);
    assert.equal(poll(repeated, { ...fields, PhoneRecipient: "380500000001" }).review?.phase, "identity");
    assert.equal(provenReceipt(poll(repeated, changed).shipment, key), true);
  }
});

test("negated and incidental mentions cannot create a redirect, refusal or return", () => {
  for (const Status of [
    "Відправлення не переадресовано", "Переадресовано раніше, пункт не змінено",
    "Відмова від отримання відсутня", "Одержувач не відмовився від отримання",
    "Відправлення не повернуто", "Повернення товару доступне", "Повернуто кошти за доставку",
  ]) {
    const fresh = poll(initial, { Status });
    assert.equal(fresh.review, null, Status);
    assert.equal(provenReceipt(fresh.shipment, key), true, Status);
    assert.equal(provenReceipt(poll(fresh, {}).shipment, key), true);
  }
});

test("a redirect-specific link permits a question but never acceptance or collection", () => {
  const link = { LastCreatedOnTheBasisDocumentType: "Redirecting" };
  for (const signal of [redirect, { ...redirect, StatusCode: "7" }, { ...redirect, Status: undefined }]) {
    const fields = { ...signal, ...changed, ...link };
    const pending = poll(initial, fields);
    assert.equal(pending.review?.phase, "pending");
    assert.equal(pending.shipment.carrier.stage, "redirected");
    assert.equal(poll(pending, fields).review, pending.review);
    const yes = approve(pending);
    const repeat = poll(yes, fields);
    assert.equal(repeat.review, yes.review);
    assert.equal(repeat.shipment.carrier.stage, "redirected");
    for (const extra of [{}, { StatusCode: "7", Status: "Прибув на відділення", RecipientDateTime: "" }]) {
      const linked = poll(repeat, { ...changed, ...link, ...extra });
      assert.equal(linked.shipment.carrier.stage, "linked");
      assert.equal(linked.review, yes.review);
      assert.equal(provenReceipt(poll(linked, changed).shipment, key), true);
    }
    for (const extra of [
      { Number: "99999999999992" }, { OwnerDocumentNumber: "99999999999992" },
      { LastCreatedOnTheBasisNumber: "99999999999992" }, { CreatedOnTheBasis: [{}] },
      { Redelivery: 1 }, { IsReturn: true }, { LastCreatedOnTheBasisDocumentType: "MoneyTransfer" },
      { PhoneRecipient: "380500000001" }, { DateCreated: "17-12-2026 11:00:00" },
      { StatusCode: 2 }, { StatusCode: 102 }, { StatusCode: 106 }, { CityRecipient: "" },
    ]) {
      const response = { ...fields, ...extra };
      assert.notEqual(poll(initial, response).review?.phase, "pending");
      assert.equal(provenReceipt(poll(yes, response).shipment, key), false);
    }
  }
});

test("redirect date and payer metadata permit only a scoped question for an explicit redirect", () => {
  const date = { LastCreatedOnTheBasisDateTime: "20-12-2026 08:19:00" };
  const payer = { LastCreatedOnTheBasisPayerType: "Recipient" };
  const link = { LastCreatedOnTheBasisDocumentType: "Redirecting" };
  for (const metadata of [date, payer, { ...date, ...payer }]) {
    for (const signal of [redirect, { ...redirect, StatusCode: "7" }]) {
      const fields = { ...hidden, ...signal, ...link, ...metadata };
      const pending = poll(initial, fields);
      assert.equal(pending.review?.phase, "pending");
      assert.deepEqual(pending.review.disputed, ["branch"]);
      assert.equal(pending.shipment.carrier.stage, "redirected");
      assert.doesNotMatch(JSON.stringify([pending.review, pending.shipment.carrier]), /LastCreated|08:19:00|"Recipient"/);
      const yes = approve(pending);
      const repeat = poll(yes, fields);
      assert.equal(repeat.review, yes.review);
      assert.equal(repeat.shipment.carrier.stage, "redirected");
      assert.equal(provenReceipt(repeat.shipment, key), false);
      for (const extra of [{}, { StatusCode: "7", Status: "Прибув на відділення", RecipientDateTime: "" }]) {
        const linked = poll(repeat, { ...hidden, ...metadata, ...link, ...extra });
        assert.equal(linked.shipment.carrier.stage, "linked");
        assert.equal(provenReceipt(linked.shipment, key), false);
        assert.equal(provenReceipt(poll(linked, hidden).shipment, key), true);
      }
      assert.notEqual(poll(initial, { ...hidden, ...signal, ...metadata }).review?.phase, "pending");
    }
  }
  for (const extra of [
    { Number: "99999999999992" }, { LastCreatedOnTheBasisNumber: "99999999999992" },
    { LastCreatedOnTheBasisDateTime: [] }, { LastCreatedOnTheBasisPayerType: {} },
    { LastCreatedOnTheBasisPayerTypeRef: "unclassified" }, { LastCreatedOnTheBasisDocumentType: "MoneyTransfer" },
    { OwnerDocumentNumber: "99999999999992" }, { Redelivery: 1 }, { IsReturn: true },
    { PhoneRecipient: "380500000001" }, { StatusCode: 2 }, { StatusCode: 102 }, { CityRecipient: "" },
  ]) {
    const result = poll(initial, { ...changed, ...redirect, ...link, ...date, ...payer, ...extra });
    assert.notEqual(result.review?.phase, "pending");
    assert.equal(provenReceipt(result.shipment, key), false);
  }
});

test("resolving a phone conflict does not resolve a simultaneous unknown redirect", () => {
  const recipient = { ...order, phoneNumber: "380500000001" };
  const fields = { PhoneRecipient: recipient.phoneNumber };
  const conflict = poll(initial, { ...redirect, ...fields });
  assert.equal(conflict.review.phase, "identity");
  const corrected = poll(poll(conflict, null), fields, recipient);
  assert.equal(corrected.shipment.carrier.stage, "redirected");
  assert.equal(corrected.review.phase, "redirected");
  assert.equal(poll(corrected, { ...fields, ...changed }, recipient).review.phase, "pending");
});

test("terminal carrier evidence wins over redirection and cannot be reversed by a later delivery", () => {
  const approved = approve(poll(initial, changed));
  for (const [fields, stage] of [
    [{ PartialReturnGoods: [{}] }, "return"], [{ ReturnNumber: "99999999999992" }, "return"],
    [{ StatusCode: 105 }, "return"], [{ StatusCode: 102 }, "refused"],
    [{ DateCreated: "17-12-2026 11:00:00" }, "old"], [{ StatusCode: "2" }, "deleted"],
  ]) {
    const terminal = poll(approved, { ...changed, ...redirect, ...fields });
    assert.equal(terminal.shipment.carrier.stage, stage);
    assert.equal(terminal.review?.phase ?? null, ["old", "deleted"].includes(stage) ? stage : null);
    const later = poll(terminal, changed);
    assert.equal(later.shipment.carrier.stage, stage);
    assert.equal(later.review, terminal.review);
  }
});

test("malformed, ambiguous and linked records cannot open or authorize an address decision", () => {
  const approved = approve(poll(initial, changed));
  for (const extra of [
    { WarehouseRecipient: "Відділення №6" }, { WarehouseRecipientNumber: "99999999999992" },
    { WarehouseRecipient: "Відділення №5 (поштомат №6)" }, { WarehouseRecipient: "Відділення №6, відділення №5" },
    { WarehouseRecipientNumber: "5b" }, { WarehouseRecipientNumber: [5] }, { CityRecipient: {} },
    { CityRecipient: "Київ, Одеська обл., Київська обл." }, { CityRecipient: "Іван Петренко" },
    { CityRecipient: "вул. Соборна 5" }, { CityRecipient: "вулиця Соборна" }, { CityRecipient: "Київ, Петренко обл." },
    { CityRecipient: "***" },
    { Number: "99999999999992" }, { OwnerDocumentNumber: "99999999999992" }, { StatusCode: 106 },
    { LastCreatedOnTheBasisDocumentType: "MoneyTransfer" }, { CreatedOnTheBasis: ["99999999999992"] },
  ]) {
    for (const signal of [{}, redirect]) {
      const fields = { ...changed, ...signal, ...extra };
      assert.notEqual(poll(initial, fields).review?.phase, "pending", JSON.stringify(extra));
      assert.equal(provenReceipt(poll(approved, fields).shipment, key), false);
    }
  }
});

test("status six checks the agreed branch and never uses a transit city or label as a destination", () => {
  const transit = (number) => ({
    StatusCode: "6", RecipientDateTime: "", Status: "Відправлення у місті Львів, орієнтовна доставка до відділення-" +
      number + " 21-12. Очікуйте додаткове повідомлення про прибуття.",
  });
  const exact = { ...changed, ...transit(5) };
  const yes = approve(poll(initial, exact));
  assert.equal(poll(yes, exact).shipment.carrier.stage, "accepted");
  const different = "Оновлення — доставка до відділення №5, час уточнюємо";
  const absent = { ...transit(5), WarehouseRecipientNumber: "", Status: different };
  assert.equal(poll(initial, absent).shipment.carrier.stage, "unknown");
  assert.equal(poll(initial, { ...absent, StatusCode: 5 }).shipment.carrier.stage, "accepted");
  assert.equal(poll(yes, { ...exact, Status: different }).shipment.carrier.stage, "accepted");
  assert.equal(poll(yes, { ...exact, Status: "Виїхало з відділення-1" }).shipment.carrier.stage, "accepted");
  for (const fields of [{ ...changed, ...transit(1) }, { WarehouseRecipientNumber: "", ...transit(5) }]) {
    assert.notEqual(poll(initial, fields).review?.phase, "pending");
    assert.notEqual(poll(yes, fields).shipment.carrier.stage, "accepted");
  }
});

test("a new transit label allows a real address question and fresh proof at the approved point", () => {
  const handoff = { StatusCode: 4, Status: "Нова пошта прийняла відправлення", RecipientDateTime: "" };
  const pending = poll(initial, { ...hidden, ...handoff });
  assert.equal(pending.review?.summary.verifyRecipient, true);
  assert.equal(pending.review.destination.branch, "5");
  assert.deepEqual(pending.review.disputed, ["branch"]);
  assert.ok(!JSON.stringify(pending).includes(handoff.Status));
  const yes = approve(pending);
  assert.equal(provenReceipt(yes.shipment, key), false);
  const transit = { StatusCode: 6, RecipientDateTime: "", Status: "Змінився час доставки до відділення-1!" };
  for (const WarehouseRecipientNumber of ["5", ""]) {
    const fields = { ...hidden, WarehouseRecipientNumber, ...transit };
    assert.notEqual(poll(initial, fields).review?.phase, "pending");
    const held = poll(yes, fields);
    assert.equal(held.review, yes.review);
    assert.notEqual(held.shipment.carrier.stage, "accepted");
  }
  const moving = poll(yes, { ...hidden, ...transit, Status: "Очікуйте оновлення від кур’єра" });
  assert.equal(moving.shipment.carrier.stage, "accepted");
  assert.equal(moving.shipment.carrier.destinationApproved, true);
  assert.equal(provenReceipt(moving.shipment, key), false);
  let current = poll(moving, { ...hidden, Status: "Посилку отримано" });
  assert.equal(provenReceipt(current.shipment, key), true);
  for (const fields of [
    null, { Number: "99999999999992" }, { Status: "Відправлення отримано відправником" },
    { Status: "Відправлення отримано частково" },
    { Status: "Відправлення отримано частково 20.12.2026" },
    { Status: "Відправлення повернуто" }, { Status: "Відмовився від отримання" },
    { StatusCode: 106, Status: "Часткове повернення товару" },
  ]) {
    current = poll(current, fields && { ...hidden, ...fields });
    assert.equal(current.review, yes.review);
    assert.equal(BLOCKED.has(current.shipment.carrier.stage), false);
    assert.equal(provenReceipt(current.shipment, key), false);
  }
  const fresh = poll(current, { ...hidden, Status: "Відмова від отримання відсутня" });
  assert.equal(provenReceipt(fresh.shipment, key), true);
  const returned = poll(fresh, { ...hidden, StatusCode: 106, PartialReturnGoods: [{}] });
  assert.equal(returned.review, null);
  assert.equal(returned.shipment.carrier.stage, "return");
  assert.equal(provenReceipt(poll(returned, hidden).shipment, key), false);
});

test("no known change leaves the existing missing-identity and spelling checks intact", () => {
  for (const fields of [
    { PhoneRecipient: "" }, { RecipientFullName: "Петренко І." }, { CityRecipient: "Kyiv" },
  ]) {
    const result = poll(initial, fields);
    assert.equal(result.review, null);
    assert.equal(result.shipment.carrier.identity, "missing");
    assert.equal(provenReceipt(result.shipment, key), false);
  }
  for (const extra of [{ CityRecipient: "Kyiv" }, { RecipientFullName: "Petrenko Ivan" }]) {
    const variant = poll(initial, { PhoneRecipient: "", ...extra });
    assert.equal(variant.review, null);
    assert.equal(variant.shipment.carrier.stage, "unknown");
    assert.equal(provenReceipt(variant.shipment, key), false);
  }
  assert.equal(poll(initial, { CityRecipient: "смт. Київ", WarehouseRecipientNumber: "" }).review, null);
});

test("a marked number outside a complete pickup qualifier governs the point on either side of a house", () => {
  for (const [noun, kind] of [["відділення", "warehouse"], ["поштомат", "locker"]]) {
    for (const prefix of ["", "Київ, ", "вул. Соборна 22, ", "вул. Соборна 22 ", "вул. Соборна, 22 "]) {
      for (const detail of [
        "вхід з двору, №5", "вхід через арку #5", "до 30 кг №5", "30кг№5", "9:00 - 18:00, №5",
        "9.00–18.00 #5", "(до 30 кг): №5", "(до 30 кг на одне місце) №5", "24/7 №5",
        "корпус 2 №5", "(2 поверх). №5", "(до 30 кг біля аптеки №7) №5", "(біля кав’ярні №7) №5",
      ]) checkDescribedPickup(prefix + noun + " " + detail, "5", kind, "2", "7", "9", "22", "24", "30", "77");
    }
  }
  checkDescribedPickup("вул. Соборна 22, відділення (до 30 кг біля аптеки) №7", "7", "warehouse", "5", "22");
  checkDescribedPickup("вул. Соборна 22; поштомат вхід з двору, #917", "917", "locker", "77");
});

test("secondary address components and landmarks preserve only the unnumbered pickup type", () => {
  for (const [noun, kind, other] of [["відділення", "warehouse", "Поштомат"], ["поштомат", "locker", "Відділення"]]) {
    for (const prefix of [
      "", "Київ, ", "вул. Соборна №22а, ", "вул. Соборна 22а, ", "вул. Соборна 22/3, ", "вул. Соборна 22, кв. 3, ",
      "вул. Соборна 22, корпус 3, ", "вул. Соборна 22, поверх 3, ",
    ]) {
      for (const detail of [
        "", " 2 поверх", " (біля кав’ярні №7)", " (до 30 кг біля аптеки №7)", " (2 поверх), магазин №7",
        " вхід №7", " 9:00-18:00, буд. №7", " вхід з двору, магазин №7", " 24/7", " 24 / 7",
      ]) {
        const department = prefix + noun + detail;
        const recipient = { ...order, department, deliveryType: "warehouse" };
        const same = poll(initial, { ...changed, WarehouseRecipient: noun + " №5" }, recipient);
        assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, department);
        const wrong = poll(initial, { ...changed, WarehouseRecipient: other + " №5" }, recipient);
        assert.equal(wrong.review?.summary?.order?.kind, kind, department);
        assert.equal(wrong.review.summary.order.branch, null, department);
        assert.equal(provenReceipt(wrong.shipment, recipientKey(recipient)), false, department);
      }
    }
  }
});

test("abbreviations and a verified city retain the pickup type and number", () => {
  for (const department of [
    "відд. 5", "відд.5", "відд 5", "від. 5", "отд. 5", "відділення (5)", "відділення - 5",
    "відділення н.5", "вул. Соборна 22, відд. 5", "відд. 2 поверх, №5",
    "Київ 5 відділення", "Київ (Київська обл.) 5 відділення", "вул. Соборна 22 5 відділення",
  ]) checkDescribedPickup(department, "5", "warehouse", "2", "22", "77");
  checkDescribedPickup("відділення 5 поверх 2", "5", "warehouse", "2", "77");
  checkDescribedPickup("м. Київ 5 поштомат", "5", "locker", "77");
  const abbreviated = { ...order, department: "відд. 2 поверх" };
  const opposite = poll(initial, { ...changed, WarehouseRecipient: "Поштомат №5" }, abbreviated);
  assert.equal(opposite.review?.summary?.order?.kind, "warehouse");
  assert.equal(opposite.review.summary.order.branch, null);
  assert.equal(provenReceipt(poll(initial, changed, abbreviated).shipment, recipientKey(abbreviated)), true);
});

test("unknown details and unclear number ownership do not authorize a guessed pickup", () => {
  for (const department of [
    "вул. Соборна 22, відділення 2 поверх, 5", "Соборна 22а, 5, відділення 9.00-18.00",
    "відділення з додатковим уточненням №5", "вул. Соборна 22, поштомат з додатковим уточненням №5",
    "вул. Соборна 22 відділення", "вул. Соборна 22 відділення вхід №7", "відділення (до 30 кг №5)", "відділення (якийсь опис №5)",
  ]) checkUncertainPickup(department);
  for (const department of ["Оболонь 5 відділення", "Львів 5 відділення", "Оболонь 5 поштомат"]) {
    const recipient = { ...order, department };
    const opposite = department.endsWith("поштомат") ? "Відділення №5" : "Поштомат №5";
    for (const fields of [{ WarehouseRecipientNumber: "77" }, { ...changed, WarehouseRecipient: opposite }]) {
      const result = poll(initial, fields, recipient);
      assert.equal(provenReceipt(result.shipment, recipientKey(recipient)), false, department);
      assert.equal(result.review, null, department);
    }
  }
});

test("a slash or sentence boundary introduces only a competing numbered pickup", () => {
  for (const separator of [" / ", ". ", ", "]) {
    const department = "5 відділення 2 поверх" + separator + "поштомат №8";
    const recipient = { ...order, department };
    assert.equal(provenReceipt(poll(initial, changed, recipient).shipment, recipientKey(recipient)), true, department);
    for (const number of ["5", "8"]) {
      const other = poll(initial, { WarehouseRecipientNumber: number, WarehouseRecipient: "Поштомат №" + number }, recipient);
      assert.equal(provenReceipt(other.shipment, recipientKey(recipient)), false, department);
      assert.equal(other.review, null, department);
    }
  }
  checkDescribedPickup("5 відділення 9.00-18.00 / буд. №8", "5", "warehouse", "8", "9");
});

const checkCompetingPickups = (department) => {
  const recipient = { ...order, department };
  const currentKey = recipientKey(recipient);
  const primary = { WarehouseRecipientNumber: "42" };
  for (const fields of [primary, { ...primary, WarehouseRecipient: "Відділення №42" }]) {
    assert.equal(provenReceipt(poll(initial, fields, recipient).shipment, currentKey), true, department);
  }
  for (const fields of [
    { WarehouseRecipientNumber: "77" }, { WarehouseRecipientNumber: "8" }, { ...primary, WarehouseRecipient: "Поштомат №42" },
  ]) {
    const held = poll(initial, fields, recipient);
    assert.equal(held.shipment.carrier.stage, "mismatch", department);
    assert.equal(held.review, null, department);
  }
};

test("adjacent typed alternatives keep the first point for comparison without offering consent", () => {
  for (const separator of [" / ", ". ", ", ", "/"]) {
    for (const [first, second] of [
      ["42 відділення", "8 відділення"], ["Відділення №42", "8 поштомат"], ["42 відділення", "Поштомат №8"],
    ]) checkCompetingPickups(first + separator + second);
  }
  checkDescribedPickup("42 відділення. 8 Березня 22", "42", "warehouse", "8", "22");
  checkDescribedPickup("42 відділення / буд. 8", "42", "warehouse", "8");
});

test("a prefix or tight separator cannot promote the second named pickup", () => {
  for (const department of [
    "Київ НП 42 відділення / 8 відділення", "м. Київ НП 42 відділення. 8 відділення",
    "Київ. НП 42 відділення, 8 відділення", "вул. Тестова, 22 НП 42 відділення / 8 відділення",
    "Київ 42 відділення / 8 поштомат", "Київ НП 42 відділення або 8 відділення",
    "Київ відділення №42 / 8 відділення", "Львів НП 42 відділення / 8 відділення",
    "відділення номер 42/8 відділення", "вул. Тестова, 22 відділення номер 42/8 відділення",
  ]) checkCompetingPickups(department);
  checkDescribedPickup("Київ НП 42 відділення / 42 відділення", "42", "warehouse", "8");
  checkDescribedPickup("Київ НП 42 поштомат: всередині відділення №8", "42", "locker", "8", "77");
});

test("a street without a house number keeps the first typed pickup before a second heading", () => {
  for (const department of [
    "вул. Тестова, 42 відділення / Відділення №8", "вул. Тестова, НП 42 відділення. Відділення №8",
    "вул. Тестова, НП 42 відділення / Поштомат №8",
  ]) checkCompetingPickups(department);
  checkUncertainPickup("вул. Тестова 22 відділення / Відділення №8");
  checkUncertainPickup("вул. Тестова 22, відділення, Відділення №8");
});

test("a comma with a conjunction or a branded second heading keeps the first pickup for comparison", () => {
  for (const department of [
    "Київ НП 42 відділення, або 8 відділення", "Київ НП 42 відділення / НП відділення №8",
    "Київ НП 42 відділення, чи Нова Пошта поштомат №8",
  ]) checkCompetingPickups(department);
});

test("a conjunction touching punctuation still separates competing pickup numbers", () => {
  checkCompetingPickups("Київ НП 42 відділення,або 8 відділення");
  checkCompetingPickups("Київ НП 42 відділення;або 8 відділення");
});

const checkPickupComparison = (department, primary, first = "42", ...others) => {
  const recipient = { ...order, department, deliveryType: "warehouse" };
  const currentKey = recipientKey(recipient);
  for (const number of new Set([first, "42", "8", "22", "77", "24", "7", ...others])) {
    for (const type of ["Відділення", "Поштомат", ""]) {
      const matches = primary != null && number === first && (!type || type === primary);
      for (const code of [4, 9]) {
        const { shipment, review } = poll(initial, {
          StatusCode: code, Status: "", RecipientDateTime: code === 9 ? row.RecipientDateTime : "",
          WarehouseRecipientNumber: number, WarehouseRecipient: type && type + " №" + number,
        }, recipient);
        const context = [department, code, type, number].join(" ");
        const stage = code === 9 ? "delivered" : "accepted";
        assert.equal(shipment.carrier.stage, matches ? stage : "mismatch", context);
        assert.equal(provenReceipt(shipment, currentKey), matches && code === 9, context);
        assert.equal(review, null, context);
      }
    }
  }
  const numeric = destinationChecks(recipient, { ...row, WarehouseRecipientNumber: first });
  assert.equal(numeric.original.branch, null, department);
  assert.equal(numeric.destination.kind, null, department);
};

test("a marked carrier number in parentheses belongs to the preceding pickup type", () => {
  for (const brand of ["НП", "Нова Пошта"]) {
    checkDescribedPickup("Київ 42 відділення (" + brand + " №8)", "8", "warehouse", "42");
    checkDescribedPickup("Київ 42 поштомат (" + brand + " №8)", "8", "locker", "42");
    checkDescribedPickup("Соборна 22 відділення (" + brand + " №5)", "5", "warehouse", "22");
  }
  checkDescribedPickup("Київ 42 відділення (№8)", "8", "warehouse", "42");
  checkDescribedPickup("Київ 42 відділення (НП№8)", "8", "warehouse", "42");
});

test("a direction to a numbered pickup keeps its type before building and weight details", () => {
  checkDescribedPickup("у 42 поштомат, під'їзд 5", "42", "locker", "5");
  checkDescribedPickup("на 42 відділення до 30 кг", "42", "warehouse", "30");
  checkDescribedPickup("Київ, Оболонь №42 відділення, корпус 2", "42", "warehouse", "2");
  checkDescribedPickup("Київ, Оболонь 5 відділення 2-й поверх", "5", "warehouse", "2");
});

test("a direction after an unmarked civic number cannot turn a landmark into a pickup", () => {
  for (const direction of ["на 42 відділення", "у 42 поштомат", "в 42 відділення"]) {
    const department = "Соборна 22, " + direction + ", магазин №8";
    checkPickupComparison(department, null);
    checkUncertainPickup(department);
  }
  checkPickupComparison("Соборна 22,на 42 відділення, магазин №8", null);
  checkPickupComparison("Соборна,на 42 відділення, магазин №8", null);
  checkPickupComparison("вул. Соборна 22, на 42 відділення, магазин №8", "Відділення");
});

test("a later landmark cannot resolve two unmarked numbers separated by free text", () => {
  for (const link of ["до", "з", "від", "біля", "забрати з", "самовивіз"]) {
    const department = "Соборна 22, " + link + " 42 відділення, магазин №8";
    checkPickupComparison(department, null, "8", "99");
    checkUncertainPickup(department);
  }
  checkPickupComparison("Соборна 22, самовивіз 42 поштомат, магазин #8", null, "8");
  checkPickupComparison("Соборна 22, Київ 42 відділення, магазин №8", null, "8");
});

test("a single marked direction after a civic number identifies its own pickup", () => {
  for (const marker of ["№", "#"]) {
    const department = "Соборна 22, на " + marker + "42 відділення";
    checkDescribedPickup(department, "42", "warehouse", "22", "99");
    checkDescribedPickup("Соборна 22, у " + marker + "42 поштомат", "42", "locker", "22", "99");
    const accepted = poll(initial, {
      StatusCode: 4, Status: "", RecipientDateTime: "", WarehouseRecipientNumber: "42", WarehouseRecipient: "Відділення №42",
    }, { ...order, department, deliveryType: "warehouse" });
    assert.equal(accepted.shipment.carrier.stage, "accepted", department);
    assert.equal(accepted.review, null, department);
  }
  checkPickupComparison("Соборна 22, на №42 відділення, поштомат №8", null);
  checkPickupComparison("Соборна 22, на №42 або №8 відділення", null);
});

test("a bare name after a city cannot verify a possible house number before opening hours", () => {
  for (const [department, number] of [
    ["Київ, Соборна 22 відділення 9:00-18:00", "22"],
    ["Київ, Оболонь 5 відділення 9:00-18:00", "5"],
    ["Київ, Нова Соборна 22 поштомат (9.00–18.00)", "22"],
  ]) {
    checkPickupComparison(department, null, number, "9", "18");
    checkUncertainPickup(department);
  }
});

test("punctuation and initials cannot turn a house before opening hours into a pickup", () => {
  for (const place of [
    "Київ, Б. Хмельницького", "Київ, 8 Березня", "Київ, ім. Шевченка", "Київ, Соборна/Франка",
    "Київ (центр) Соборна", "Київ, М. Грушевського", "Київська обл., м. Київ, М. Грушевського",
  ]) {
    const department = place + " 22 відділення 9:00-18:00";
    checkPickupComparison(department, null, "22", "9", "18", "99");
    checkUncertainPickup(department);
  }
});

test("a matching city keeps its pickup across punctuation after a parenthesized district", () => {
  for (const separator of ["-", "/", "."]) {
    for (const [noun, kind] of [["відділення", "warehouse"], ["поштомат", "locker"]]) {
      const heading = "Київ (Оболонь) " + separator + " 42 " + noun;
      for (const department of [heading, heading + " Нової пошти"]) {
        checkDescribedPickup(department, "42", kind, "99");
        const result = poll(initial, {
          StatusCode: 4, Status: "", RecipientDateTime: "", WarehouseRecipientNumber: "99", WarehouseRecipient: noun + " №99",
        }, { ...order, department, deliveryType: "warehouse" });
        assert.equal(result.shipment.carrier.stage, "mismatch", department);
        assert.equal(result.review?.summary.order.branch, "42", department);
        assert.equal(result.review.summary.order.kind, kind, department);
      }
    }
  }
});

const checkPickupEvidence = (department, kind, branch = "42") => {
  const recipient = { ...order, department, deliveryType: "warehouse" };
  for (const code of [4, 9]) {
    for (const [type, name] of [["warehouse", "Відділення"], ["locker", "Поштомат"]]) {
      for (const number of ["42", "99", "8"]) {
        const { shipment, review } = poll(initial, {
          StatusCode: code, Status: "", RecipientDateTime: code === 9 ? row.RecipientDateTime : "",
          WarehouseRecipientNumber: number, WarehouseRecipient: name + " №" + number,
        }, recipient);
        const label = [department, code, name, number].join(" ");
        const matches = (!branch || number === branch) && (!kind || type === kind);
        const stage = code === 9 ? "delivered" : "accepted";
        assert.equal(shipment.carrier.stage, matches ? stage : "mismatch", label);
        assert.equal(provenReceipt(shipment, recipientKey(recipient)), matches && code === 9, label);
        if (matches) assert.equal(review, null, label);
        else {
          assert.equal(review?.phase, "pending", label);
          assert.deepEqual(review.summary.order, { city: "Київ", region: "Київська", branch, kind }, label);
        }
      }
    }
  }
};

test("a comma before the pickup type keeps the carrier number separate from the street", () => {
  for (const prefix of ["вул. Соборна, НП №42", "8 Березня 22, НП-42", "8 Березня, НП 42"]) {
    for (const brand of ["", " Нової пошти"]) {
      checkPickupEvidence(prefix + ", відділення" + brand, "warehouse");
      checkPickupEvidence(prefix + ", поштомат" + brand, "locker");
    }
  }
});

test("a separated or quoted carrier introduces the number before the pickup type", () => {
  for (const prefix of [
    "вул. Соборна, НП, №42", "вул. Соборна, «Нова Пошта», №42", "НП-№ 42", "Нова Пошта - 42",
    "8 Березня 22, НП, №42", "НП номер 42", "Нової пошти 42", "НП, 42",
  ]) {
    checkPickupEvidence(prefix + ", відділення", "warehouse");
    checkPickupEvidence(prefix + ",поштомат 9.00-18.00", "locker");
  }
  checkPickupEvidence("Київ, «Нова Пошта», 42 відділення", "warehouse");
  checkPickupEvidence("вул. Соборна, №42, відділення", "warehouse", null);
  checkPickupEvidence("8 Березня, 42, відділення", "warehouse", null);
});

test("a possible district number constrains both fields without supplying a question", () => {
  for (const prefix of ["Київ, Оболонь, 42", "Київ, Оболонь №42", "8 Березня 22, №42"]) {
    checkPickupComparison(prefix + ", відділення", "Відділення");
    checkPickupComparison(prefix + ", поштомат", "Поштомат");
  }
  checkPickupComparison("Київ, Оболонь, 42, поштомат 9.00-18.00", "Поштомат");
  checkPickupComparison("№42, відділення, поштомат №8", null);
});

test("a numbered landmark cannot replace an earlier possible pickup", () => {
  for (const department of ["42 школа №8", "42 магазин АТБ №8", "Київ, 42, школа №8", "35035 під'їзд №3"]) {
    checkPickupComparison(department, null, "42", "35035", "3");
  }
  checkPickupComparison("відділення, 42, школа №8", "Відділення");
  for (const department of ["НП 42 школа №8", "НП, 42, школа №8"]) {
    const recipient = { ...order, department };
    for (const number of ["42", "8"]) {
      const result = poll(initial, { WarehouseRecipientNumber: number }, recipient);
      assert.equal(provenReceipt(result.shipment, recipientKey(recipient)), number === "42", department);
      assert.equal(result.review, null, department);
    }
  }
  for (const department of ["2 поверх №42", "8 Березня №42", "35-річчя Перемоги №42", "до 30 кг №42"]) {
    const recipient = { ...order, department };
    const result = poll(initial, { WarehouseRecipientNumber: "42" }, recipient);
    assert.equal(provenReceipt(result.shipment, recipientKey(recipient)), true, department);
  }
});

test("punctuation on a landmark cannot turn its number into a pickup", () => {
  for (const detail of ["магазин «АТБ»", 'ТЦ "Глобус"', "шк.", "школа,", "магазин АТБ,", "маг. «Тест»,"]) {
    checkPickupComparison("42 " + detail + " №8", null);
    checkPickupComparison("Київ 42 відділення, " + detail + " №8", "Відділення");
  }
  checkPickupComparison("склад 42, магазин «АТБ» №8", null);
  checkPickupComparison("відділення, 42, школа, №8", "Відділення");
});

test("a carrier number before a quoted landmark remains available only for comparison", () => {
  const recipient = { ...order, department: "НП 42 магазин «АТБ» №8", deliveryType: "warehouse" };
  for (const code of [4, 9]) {
    for (const number of ["8", "42", "99"]) {
      const { shipment, review } = poll(initial, {
        StatusCode: code, Status: "", RecipientDateTime: code === 9 ? row.RecipientDateTime : "",
        WarehouseRecipientNumber: number, WarehouseRecipient: "Відділення №" + number,
      }, recipient);
      const stage = code === 9 ? "delivered" : "accepted";
      assert.equal(shipment.carrier.stage, number === "42" ? stage : "mismatch");
      assert.equal(provenReceipt(shipment, recipientKey(recipient)), number === "42" && code === 9);
      assert.equal(review, null);
    }
  }
});

test("a clear street number or opening hours cannot swallow a comma-separated pickup", () => {
  for (const prefix of ["вул. Соборна 22, 42", "вул. 8 Березня 22, 42", "вул. Соборна, НП №42"]) {
    checkPickupEvidence(prefix + ", відділення", "warehouse");
    checkPickupEvidence(prefix + ", поштомат 24/7", "locker");
    checkPickupEvidence(prefix + ", поштомат 2 вхід збоку", "locker");
    checkPickupEvidence(prefix + ", відділення Нової пошти 2 поверх", "warehouse");
    checkPickupEvidence(prefix + ", поштомат 9:00-18:00", "locker");
    checkPickupComparison(prefix + ", відділення, школа №8", "Відділення", "42", "99");
  }
});

test("the ordered city binds the number across a comma without borrowing a school number", () => {
  for (const city of ["Київ (Оболонь) - ", "Київ (Оболонь) / ", "Київ (Оболонь). ", "Київ, "]) {
    for (const [name, kind] of [["Відділення", "warehouse"], ["Поштомат", "locker"]]) {
      for (const brand of ["", " Нової пошти"]) {
        const point = city + "42, " + name + brand;
        checkPickupEvidence(point, kind);
        for (const detail of [", школа №8", " при школі №8"]) {
          checkPickupComparison(point + detail, name, "42", "99");
        }
      }
    }
  }
});

test("an ambiguous ordinal or a second number before a comma cannot grant a pickup", () => {
  for (const name of ["відділення", "поштомат"]) {
    for (const brand of ["", " Нової пошти"]) {
      checkPickupComparison("вул. Соборна №22, 42е, " + name + brand, null, "42", "99");
      checkPickupComparison("8 Березня, 42е, " + name + brand, null, "42", "99");
      checkPickupComparison("вул. 8 Березня, 42е, " + name + brand, null, "42", "99");
    }
  }
  for (const department of [
    "вул. Соборна, 22 склад 42", "вул. Соборна 22. НП-42", "вул. Соборна 22, 42 віділення",
    "Київ, 42, 8, відділення", "Київ, 42, НП №8, відділення", "вул. Соборна 22, 42, НП №8, відділення",
    "Київ, 42 або 8, поштомат", "вул. Соборна 22, 42", "НП-42, вхід з магазину №8", "Київ, 42, поштомат №8", "Київ, 42, відділення, поштомат №8",
  ]) checkPickupComparison(department, null, "42", "99");
});

test("street components leave only an explicit postal number for matching and consent", () => {
  for (const department of [
    "вул. Соборна, д. 22", "вул. Соборна, дім 22", "ул. Соборная, дом 22",
    "вул. Соборна 22, корп. 3", "вул. Героїв 95-ї бригади 22",
  ]) checkPickupEvidence(department, null, null);
  for (const department of [
    "вул. Соборна 22, корп. 3, НП №42", "НП №42, вул. Соборна, 22, прим. 3",
  ]) checkPickupEvidence(department, null);
});

test("a marked city pickup, a branded heading and an entrance at the end retain their point", () => {
  for (const department of ["Київ — №42 відділення", "42. відділення Нової пошти", "відділення вхід з торця №42"]) {
    checkPickupEvidence(department, "warehouse");
  }
});

test("a regional prefix or a parenthesized street cannot verify a house before hours", () => {
  for (const place of [
    "Київська обл., М. Грушевського", "Київська обл., С. Бандери", "Київська обл., Г. Сковороди",
    "Київ, Соборна (центр)", "Київ (центр) Соборна (кут)",
  ]) {
    const department = place + " 22 відділення 9:00-18:00";
    checkPickupComparison(department, null, "22", "9", "18", "99");
    checkUncertainPickup(department);
  }
});

test("a trailing description cannot erase an unresolved number before the pickup type", () => {
  for (const department of [
    "Київ — 42 відділення Нової пошти", "Київ, Оболонь 42 відділення Нової пошти",
    "Київ, Оболонь 42 відділення на площі", "Київ — 42 відділення 200 м від метро",
    "Київ — 42 поштомат біля парку", "Соборна 22 — НП 42 відділення, магазин №8",
    "Київ — 42 відділення, школа №8", "42е відділення, вхід з магазину №8",
    "42е поштомат, 2 поверх, №8", "42е відділення 9:00-18:00 №8",
  ]) {
    checkPickupComparison(department, null, "8", "99", "200");
    checkUncertainPickup(department);
  }
});

test("a calendar street explains only its own number before a pickup", () => {
  for (const department of [
    "8 Березня, 42е відділення", "8 Березня, 42е поштомат Нової пошти",
    "8 Березня 42е відділення 2 поверх", "вул. 8 Березня, 42е відділення, магазин №8",
  ]) checkPickupComparison(department, null, "8", "99");
});

test("an unsupported numeric label after a street cannot disappear with the address", () => {
  for (const label of ["НП-42", "склад 42", "віділення 42"]) {
    for (const separator of [", ", "; ", " — ", " "]) {
      checkPickupComparison("вул. Соборна 22" + separator + label, null, "99");
    }
  }
  checkPickupComparison("вул. Соборна №22, НП-42", null, "22", "99");
  checkPickupComparison("вул. Соборна 22а склад 42", null, "99");
  checkPickupComparison("вул. Соборна 22/3 НП-42", null, "99");
  checkPickupComparison("відділення вул. Соборна 22, склад 42", null, "99");
});

test("a numbered landmark cannot replace an unsupported numeric label after a street", () => {
  checkPickupComparison("вул. Соборна 22, склад 42, магазин №8", null, "8", "99");
  checkPickupComparison("вул. 8 Березня 22, НП-42, вхід з магазину №8", null, "8", "99");
});

test("a marker attached to a landmark at the entrance cannot supply the pickup number", () => {
  for (const department of [
    "вул. Соборна 22, відділення, вхід з магазину №8", "поштомат вхід з магазину #8",
    "Київ, відділення вхід з аптеки №8", "відділення вхід через магазин №8",
  ]) {
    checkPickupComparison(department, null, "8", "99");
    checkUncertainPickup(department);
  }
  checkDescribedPickup("відділення вхід з магазину, №42", "42", "warehouse", "8");
  checkDescribedPickup("поштомат вхід через арку #42", "42", "locker", "8");
  checkDescribedPickup("відділення №42, вхід з магазину №8", "42", "warehouse", "8");
});

test("unrecognized numeric prefixes cannot leave only an unnumbered pickup type", () => {
  for (const department of [
    "42е відділення", "42 поштове відділення", "42 НП відділення", "42 - відділення",
    "42. відділення", "42відділення", "42/відділення", "42е поштомат",
  ]) {
    checkPickupComparison(department, null, "99");
    checkUncertainPickup(department);
  }
});

test("unexpected punctuation before a pickup cannot discard its number even before opening hours", () => {
  for (const prefix of ["Київ —", "Київ –", "Київ +", "Київ 📦", "ТЦ «Глобус»,", "вул. Соборна, 22 —"]) {
    for (const suffix of ["", " 9:00-18:00"]) {
      checkPickupComparison(prefix + " 42 відділення" + suffix, null, "99", "9", "18");
    }
  }
  checkDescribedPickup("Київ - 42 відділення", "42", "warehouse", "99");
});

test("an unexplained number in a warehouse field cannot authorize an arbitrary destination", () => {
  for (const department of [
    "віділення 42", "склад 42", "НП-42", "відділення «42»",
    "вул. Соборна 22, відділення «42»", "відділення «42»: вул. Соборна, 22",
  ]) {
    checkPickupComparison(department, null, "99");
    checkUncertainPickup(department);
  }
});

test("street and courier addresses and weight limits do not supply a pickup number", () => {
  for (const [department, deliveryType] of [
    ["вул. 8 Березня 22", "warehouse"], ["8 Березня, відділення", "warehouse"],
    ["вул. 8 Березня, відділення", "warehouse"], ["до 30 кг", "warehouse"],
    ["вул. Соборна, 22а", "warehouse"], ["вул. Соборна 22, кв. 3", "warehouse"],
    ["вул. Соборна 22, корпус 3", "warehouse"], ["вул. Соборна 22, оф. 3", "warehouse"],
    ["Соборна 22", "courier"], ["", "courier"],
  ]) {
    const recipient = { ...order, department, deliveryType };
    assert.equal(destinationChecks(recipient, {}).branch, null, department);
    const result = poll(initial, { WarehouseRecipientNumber: "99", WarehouseRecipient: "Відділення №99" }, recipient);
    assert.equal(provenReceipt(result.shipment, recipientKey(recipient)), true, department);
    assert.equal(result.review, null, department);
  }
});

test("a time, a bank or an unmarked house before hours or building details supplies no pickup", () => {
  for (const department of [
    "після 18 на 5 відділення", "на 42 відділення банку, поштомат №5", "Соборна 22 відділення, корпус 2",
    "Соборна 22 відділення, корпус 2, поштомат №8", "Київ, Соборна 22 відділення, корпус 2",
    "Київ, Оболонь 42 відділення, корпус 2", "Соборна 22 відділення 24/7", "Соборна 22 відділення 9:00-18:00",
    "Київ, Соборна 22 відділення 24/7",
  ]) {
    checkPickupComparison(department, null);
    checkUncertainPickup(department);
  }
});

test("the type immediately after an unmarked number following a colon identifies the pickup", () => {
  for (const ending of ["", ", Київ", " 24/7"]) {
    checkPickupComparison("Відділення: 8 поштомат" + ending, "Поштомат", "8");
  }
  checkPickupComparison("Відд.: 8 поштомат", "Поштомат", "8");
  checkPickupComparison("Поштомат: 8 відділення", "Відділення", "8");
  checkPickupComparison("Відділення: №42 поштомат", "Відділення");
});

test("a city or carrier on the heading preserves the adjacent pickup type after a colon", () => {
  for (const prefix of ["Київ, ", "Нова Пошта, "]) {
    checkPickupComparison(prefix + "відділення: 8 поштомат", "Поштомат", "8");
    checkPickupComparison(prefix + "поштомат: 8 відділення", "Відділення", "8");
  }
  for (const brand of ["НП", "Нова Пошта"]) {
    checkPickupComparison("Відділення " + brand + ": 8 поштомат 24/7", "Поштомат", "8");
    checkPickupComparison("Київ, Поштомат " + brand + ": 8 відділення", "Відділення", "8");
  }
});

test("a bank, generic label or independently numbered point cannot override a typed heading", () => {
  checkPickupComparison("Поштомат НП: 8 відділення банку №42", "Поштомат", "8");
  checkPickupComparison("Київ, відділення: 8 пункт видачі", "Відділення", "8");
  checkPickupComparison("Київ, поштомат: 8 пункт видачі", "Поштомат", "8");
  checkPickupComparison("Київ, відділення: 8 поштомат №42", "Відділення", "8");
  checkPickupComparison("Відділення НП: 8 поштомат 42", "Відділення", "8");
  checkPickupComparison("Відділення НП: 8 поштомат (НП №42)", "Відділення", "8");
  checkPickupComparison("Відділення НП: 8 поштомат «НП» №42", "Відділення", "8");
});

test("a spaced slash before a floor, schedule or weight preserves the displayed pickup", () => {
  for (const [detail, number] of [["2 поверх", "2"], ["9:00-18:00", "9"], ["30 кг", "30"]]) {
    checkDescribedPickup("вул. Тестова 22, відділення 42 / " + detail, "42", "warehouse", number, "22");
  }
  checkDescribedPickup("вул. Тестова 22, поштомат 42 / 2 поверх", "42", "locker", "2", "22");
});

test("an unmarked slash pair after a house stays uncertain without a separate, complete detail", () => {
  for (const pair of ["42/8", "42 / 8", "42/2 поверх", "42 / 9:00-18:00, 8 поштомат"]) {
    checkPickupComparison("вул. Тестова 22, відділення " + pair, null);
  }
});

test("an unnumbered heading can repeat the type of the only numbered pickup", () => {
  for (const heading of ["Доставка у відділення", "Відділення"]) {
    checkDescribedPickup(heading + " Нової Пошти, 42 відділення", "42", "warehouse", "8");
  }
  checkPickupComparison("відділення / 42 відділення", "Відділення");
});

test("a repeated heading cannot turn a bank, a detail or an alternative into a pickup", () => {
  for (const suffix of [
    ", 42 відділення банку №8", ", відділення 2 поверх", " або 42 відділення",
    " / 42 відділення, або №8", " / 42 відділення (біля поштомата №8)",
  ]) checkPickupComparison("Відділення" + suffix, null);
});

test("a number attached to a separate landmark cannot displace the city's typed pickup", () => {
  checkPickupComparison("Київ НП 42 відділення, АТБ №8", "Відділення");
  checkPickupComparison("Київ 42 відділення, школа №8", "Відділення");
  checkPickupComparison("Київ 42 поштомат, школа №8", "Поштомат");
  checkPickupComparison("Київ НП 42 поштомат (всередині відділення 42)", "Поштомат");
  checkDescribedPickup("Київ 42 поштомат - 8", "8", "locker", "42");
  checkDescribedPickup("42 відділення №8", "8", "warehouse", "42");
});

test("quoted and abbreviated landmarks cannot supply a later pickup number", () => {
  for (const detail of ["магазин «Тест» №8", 'магазин "Тест" №8', "магазин 'Тест' №8", "шк. №8"]) {
    checkPickupComparison("Київ 42 відділення, " + detail, "Відділення");
    checkPickupComparison("Київ 42 поштомат, " + detail, "Поштомат");
    checkPickupComparison("Соборна 22 відділення, " + detail, null);
  }
});

test("a second carrier or alternative number constrains only the first typed pickup", () => {
  for (const noun of ["Відділення", "Поштомат"]) {
    for (const alternative of ["НП №8", "Нова Пошта №8", "«НП» №8", "інший №8", "НП 8"]) {
      checkPickupComparison("Київ НП 42 " + noun + ", " + alternative, noun);
      checkPickupComparison("Київ 42 " + noun + ", " + alternative, noun);
      checkPickupComparison(noun + " №42, " + alternative, noun);
    }
    checkPickupComparison("Соборна 22 " + noun + ", НП №8", null);
  }
});

test("a compound house and punctuation cannot detach a pickup from its own type", () => {
  for (const noun of ["Відділення", "Поштомат"]) {
    for (const house of ["22а", "22/5"]) {
      const prefix = "Соборна " + house + ", ";
      checkPickupComparison(prefix + noun + " 42", noun);
      checkPickupComparison(prefix + "(" + noun + " №5)", noun, "5");
      checkPickupComparison(prefix + noun + " (НП №42)", noun);
    }
    checkPickupComparison(noun + ", №42", noun);
    checkPickupComparison("вул. Соборна 22, " + noun + ", №42", noun);
  }
});

test("an unnumbered heading and a conflicting pickup across a separator stay unresolved", () => {
  for (const department of [
    "вул. Соборна 22, відділення / №42 поштомат", "вул. Соборна 22, відділення / 42 поштомат",
    "відділення - 42 поштомат",
  ]) checkPickupComparison(department, null);
});

test("a compound civic number leaves the pickup type bound to its own number on either side", () => {
  for (const house of ["22/5", "22-а", "22 а", "22а"]) {
    const prefix = "Соборна " + house + ", ";
    checkPickupComparison(prefix + "42 відділення, 24/7 8 поштомат", "Відділення");
    checkPickupComparison(prefix + "42 поштомат", "Поштомат");
    checkPickupComparison(prefix + "відділення №42", "Відділення");
  }
  checkPickupComparison("Соборна 22/5 42 відділення, магазин №8", "Відділення");
  checkPickupComparison("Соборна 22а, поштомат №42", "Поштомат");
});

test("a numbered pickup after a house keeps its type when hours precede another point", () => {
  for (const prefix of ["вул. Тестова 22а ", "вул. Тестова 22. ", "Соборна 22а, ", "Соборна 22 №"]) {
    checkPickupComparison(prefix + "42 відділення, 24/7 8 поштомат", "Відділення");
  }
  checkPickupComparison("вул. Тестова 22а 42 поштомат, 24 / 7 8 відділення", "Поштомат");
  checkPickupComparison("Соборна, 22 відд. 42, 8 поштомат", "Відділення");
});

test("the first pickup survives a colon, a trailing brand or a city after the alternative", () => {
  for (const department of [
    "відд.: 42 / 8 поштомат", "вул. Тестова 22, відд.: 42 / 8 поштомат",
    "Відділення: 42 або 24/7 8 поштомат, Київ", "Київ НП 42 відділення НП або 24/7 8 поштомат",
    "Київ НП 42 відділення / відділення НП №8",
  ]) checkPickupComparison(department, "Відділення");
  checkPickupComparison("Поштомат: 42 або 24/7 8 відділення, Київ", "Поштомат");
});

test("a marked pickup pair belongs to the heading even after a house number", () => {
  for (const [noun, type] of [["відділення", "Відділення"], ["поштомат", "Поштомат"]]) {
    for (const prefix of ["", "вул. Тестова, 22 ", "вул. Тестова 24/7 "]) {
      checkPickupComparison(prefix + noun + " №42/8", type);
    }
  }
  checkPickupComparison("вул. Тестова, 22 від. «Нова Пошта» №42/8", "Відділення");
});

test("a numbered alternative without a type cannot replace the first typed pickup", () => {
  checkPickupComparison("Київ НП 42 відділення, або №8", "Відділення");
  checkPickupComparison("Київ НП 42 відділення або №8", "Відділення");
  checkPickupComparison("Київ НП 42 поштомат, або №8", "Поштомат");
  checkPickupComparison("Соборна 22а, 42 відділення, або №8", "Відділення");
});

test("a single typed pickup keeps its own number across city, street and landmark details", () => {
  for (const [noun, type] of [["відділення", "Відділення"], ["поштомат", "Поштомат"]]) {
    for (const department of [
      "Київ НП 42 " + noun + ", магазин №8", "Київ НП 42 " + noun + ", відділення банку №8",
      "Київ " + noun + " №42", "вул. Тестова 22а 42 " + noun,
      "Київ 42 " + noun + ", кв. 8", "Київ 42 " + noun + ": вул. Тестова 22",
    ]) checkPickupComparison(department, type);
  }
  checkPickupComparison("Київ НП 42 поштомат (біля відділення №8)", "Поштомат");
  checkPickupComparison("Київ НП 42 поштомат (біля відділення №42)", "Поштомат");
  checkPickupComparison("вул. Тестова 22а 42 відділення, 2 відділення банку №8", "Відділення");
  checkPickupComparison("Київ НП 42 відділення, банк №8", "Відділення");
});

test("a possible house or an unnumbered first pickup cannot authorize a later number", () => {
  for (const department of [
    "вул. Тестова, 22 відділення 42/8", "вул. Тестова, 42 відділення/8", "Соборна 22 відділення, магазин №8",
    "Соборна 22 відділення, відділення банку №8", "Соборна 22 поштомат (біля відділення №8)",
    "Київ, відділення, 8 поштомат",
  ]) {
    checkPickupComparison(department, null);
    checkUncertainPickup(department);
  }
});

test("a repeated point, a bank or a shop leaves a clear pickup available for a decision", () => {
  for (const department of [
    "Київ НП 42 відділення", "42 відділення, магазин №8", "Відділення №42, 2 відділення банку",
    "Київ НП 42 відділення, 2 відділення банку №8", "Київ НП 42 відділення / відділення 24/7",
    "вул. Тестова, 42 відділення, 2 відділення банку №8",
    "Київ НП 42 відділення / 24 / 7 42 відділення", "Відділення №42: вул. Тестова 22а, магазин №8",
  ]) checkDescribedPickup(department, "42", "warehouse", "8", "22");
  checkDescribedPickup("Київ НП 42 поштомат", "42", "locker", "8");
});

test("a generic pickup keeps its display number and an unmarked fraction supplies none", () => {
  const pending = poll(initial, changed, { ...order, department: "Пункт видачі №42: вул. Тестова 22" });
  assert.deepEqual(pending.review?.summary.order, { city: "Київ", region: "Київська", branch: "42", kind: null });
  assert.equal(destinationChecks({ ...order, department: "Поштомат Нової пошти 1/2" }, {}).branch, null);
});

test("compound directory headings keep the declared number and only the known pickup type", () => {
  for (const [department, kind] of [
    ["Пункт приймання-видачі №42", null],
    ["Пункт приймання-видачі: №42", null],
    ["Пункт приймання-видачі №42 (до 30 кг): пл. Соборна, 3", null],
    ["Пункт приймання-видачі 30 кг №42", null],
    ["Пункт приема-выдачи 42", null],
    ["Поштомат ПриватБанк №42: пл. Соборна, 3", "locker"],
    ["Поштомат ПриватБанк №42: вул. Миру, 41", "locker"],
    ["Поштомат ПриватБанк (до 30 кг): 42", "locker"],
    ["Поштомат «ПриватБанк» №42", "locker"],
  ]) {
    checkPickupEvidence(department, kind);
    const recipient = { ...order, department, deliveryType: "warehouse" };
    const changed = poll(initial, { WarehouseRecipient: "Поштомат №77", WarehouseRecipientNumber: "77" }, recipient);
    assert.deepEqual(changed.review?.summary.order, { city: "Київ", region: "Київська", branch: "42", kind }, department);
    for (const code of [4, 9]) {
      const fields = {
        StatusCode: code, Status: "", RecipientDateTime: code === 9 ? row.RecipientDateTime : "",
        WarehouseRecipient: department,
      };
      for (const number of ["42", ""]) {
        const same = poll(initial, { ...fields, WarehouseRecipientNumber: number }, recipient);
        assert.equal(same.shipment.carrier.stage, code === 9 ? "delivered" : "accepted", department);
        assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), code === 9, department);
      }
      const conflict = poll(initial, { ...fields, WarehouseRecipientNumber: "1" });
      assert.equal(conflict.shipment.carrier.stage, "mismatch", department);
      assert.equal(provenReceipt(conflict.shipment, key), false, department);
      assert.equal(conflict.review, null, department);
    }
  }
});

test("a branded locker in the carrier response conflicts with a branch of the same number", () => {
  for (const detail of ["пл. Соборна, 3", "вул. Миру, 41"]) {
    const result = poll(initial, { WarehouseRecipient: "Поштомат ПриватБанк №1: " + detail });
    assert.equal(provenReceipt(result.shipment, key), false);
    assert.deepEqual(result.review?.disputed, ["kind"]);
    assert.equal(result.review.destination.kind, "locker");
  }
});

test("an unnumbered directory heading supplies neither capacity nor street number as a pickup", () => {
  for (const [department, kind] of [
    ["Пункт приймання-видачі (до 30 кг): вул. Миру, 41", null],
    ["Пункт приймання-видачі (до 30 кг): майдан Незалежності, 2", null],
    ["Пункт приймання-видачі: с. Зелене, вул. Миру, 41", null],
    ["Пункт приймання-видачі: Соборна, 3", null],
    ["Пункт приймання-видачі: набережна Перемоги 3", null],
    ["Пункт приймання-видачі: набережна Перемоги, 2, під'їзд 1", null],
    ["Пункт приймання-видачі: с. Зелене, вул. Миру, 41, 1 поверх", null],
    ["Пункт приймання-видачі: майдан Незалежності, буд. 2", null],
    ["Пункт приймання-видачі: майдан Незалежності, буд. №42", null],
    ["Пункт приймання-видачі: вул. 40-річчя Перемоги, 5", null],
    ["Пункт приймання-видачі: вул. 40 років Перемоги, 5", null],
    ["Пункт приймання-видачі: вул. 95-го Кварталу, 5", null],
    ["Пункт приймання-видачі: вул. Миру, 41, біля ринку", null],
    ["Пункт приймання-видачі: вул. Миру, 41, ТЦ Глобус", null],
    ["Пункт приймання-видачі: вул. Миру, 41, 9:00–18:00", null],
    ["Пункт приймання-видачі: вул. Миру, 41/2а", null],
    ["Пункт приймання-видачі: вул. Миру, 41, вхід №2", null],
    ["Пункт приймання-видачі: вул. 8 Березня 41, 1 поверх", null],
    ["Пункт приймання-видачі: вул. 1-го Травня, №41", null],
    ["Пункт приймання-видачі: вул. Миру, 41 (24/7)", null],
    ["Пункт приймання-видачі: пл. Соборна, 3", null],
    ["Пункт приймання-видачі 30 кг", null],
    ["Пункт приймання-видачі: 30 кг", null],
    ["Поштомат ПриватБанк: вул. Миру, буд. №41", "locker"],
    ["Поштомат ПриватБанк: вул. Миру, №41", "locker"],
    ["Поштомат ПриватБанк: вул. 600-річчя, 17", "locker"],
    ["Поштомат ПриватБанк: вул. 600-річчя, буд. №5", "locker"],
    ["Поштомат ПриватБанк: вул. Героїв 95-ї бригади, 22", "locker"],
    ["Поштомат ПриватБанк: вул. Миру, 41, цокольний поверх", "locker"],
    ["Поштомат ПриватБанк: вул. Миру, 41, корп. А", "locker"],
    ["Поштомат ПриватБанк: вул. Миру, 41; корп. А, вхід №2", "locker"],
    ["Поштомат ПриватБанк: вул. Миру, 41-43", "locker"],
    ["Поштомат ПриватБанк: вул. Миру, 41, під’їзд №2", "locker"],
    ["Поштомат ПриватБанк: вул. Миру, 41 (вхід №2)", "locker"],
    ["Поштомат ПриватБанк: вул. Героїв України, 41 (оф. 5)", "locker"],
    ["Поштомат ПриватБанк: мікрорайон Сонячний, 14, оф. 5", "locker"],
    ["Поштомат ПриватБанк: шосе Київське, 22, корп. 2", "locker"],
    ["Поштомат ПриватБанк: шосе Київське, 22 корпус 2", "locker"],
    ["Поштомат ПриватБанк: шосе Київське, 22", "locker"],
    ["Поштомат ПриватБанк (до 30 кг): вул. Миру, 41 (біля ринку)", "locker"],
    ["Поштомат ПриватБанк (до 30 кг): пл. Соборна, 3", "locker"],
  ]) {
    checkPickupEvidence(department, kind, null);
    const recipient = { ...order, department, deliveryType: "warehouse" };
    const absent = destinationChecks(recipient, { ...row, WarehouseRecipientNumber: "", WarehouseRecipient: department });
    assert.equal(absent.branch, null, department);
    assert.equal(absent.destination.kind, kind, department);
    const actual = poll(initial, { WarehouseRecipientNumber: "42", WarehouseRecipient: department }, recipient);
    assert.equal(provenReceipt(actual.shipment, recipientKey(recipient)), true, department);
    assert.equal(actual.review, null, department);
  }
});

test("a directory address preserves the question and approval for the same structured point", () => {
  for (const [department, WarehouseRecipient, kind, short] of [
    ["Відділення №1", "Пункт приймання-видачі (до 30 кг): мікрорайон Сонячний, 14", null, ""],
    ["Відділення №1", "Пункт приймання-видачі: шосе Київське, 22 корпус 2, 1 поверх", null, ""],
    ["Відділення №1", "Пункт приймання-видачі: вул. Миру, 41, біля ринку", null, ""],
    ["Поштомат №1", "Поштомат ПриватБанк: вул. 40-річчя Перемоги, 5, вхід №2", "locker", "Поштомат №42"],
    ["Поштомат №1", "Поштомат ПриватБанк: вул. Миру, 41, вхід №2", "locker", "Поштомат №42"],
    ["Поштомат №1", 'Поштомат ПриватБанк: вул. Миру, 41 (маг. "АТБ")', "locker", "Поштомат №42"],
  ]) {
    const recipient = { ...order, department, deliveryType: "warehouse" };
    const same = poll(initial, { WarehouseRecipient }, recipient);
    assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, WarehouseRecipient);
    assert.equal(same.review, null);

    const fields = { WarehouseRecipient, WarehouseRecipientNumber: "42" };
    const pending = poll(initial, { ...fields, StatusCode: 4, Status: "", RecipientDateTime: "" }, recipient);
    assert.equal(pending.shipment.carrier.stage, "mismatch");
    assert.deepEqual(pending.review?.disputed, ["branch"]);
    assert.deepEqual(pending.review.destination, { city: "Київ", region: null, branch: "42", kind });
    assert.equal(poll(pending, fields, recipient).review, pending.review);

    const approved = approve(poll(initial, { ...fields, WarehouseRecipient: short }, recipient));
    const fresh = poll(approved, fields, recipient);
    assert.equal(fresh.review, approved.review);
    assert.equal(provenReceipt(fresh.shipment, recipientKey(recipient)), true);
  }
});

for (const [detail, addresses] of [
  ["a marked number outside a recognized street prefix", [
    "майдан Незалежності, №42", "майдан Будівельників, №42", "шосе Улянівське, №42", "шосе Київське, #42",
    "Соборна вул., №42", "с. Зелене, вул. Миру, №42", "вул. Миру, шосе Київське, №42",
  ]],
  ["a number without a clear street name and separate house", [
    "вул. 42 склад", "вул. 42 склад, 5", "вул. 42-склад, 5", "вул. 42-Б, 5", "вул. 42 Миру, 5",
    "вул. 42-й склад, 5", "вул. 42-ге НП, буд. 5", "вул. 42-го, 5", "буд. 40-річчя, 5",
    "вул. 42-го НП, буд. 5", "вул. 8 Березня 42-ї бригади, 5",
    "вул. 5 магазин №42", "вул. 600-річчя магазин №42", "вул. 600-річчя, біля ринку",
    "вул. 40-річчя Перемоги 5", "вул. 95-го Кварталу, склад 42",
  ]],
  ["an unexplained number in a street or note", [
    "вул. 40-річчя Перемоги, 5 №42", "вул. 600-річчя, 17, ТЦ Глобус, №42",
    "вул. 95-го Кварталу, 5, склад 42", "вул. Героїв 95-ї бригади, 22, НП 42",
    "вул. Миру, 42 склад", "вул. Миру, 41, біля ринку 42", "вул. Миру, 41; біля ринку, #42",
    "вул. Миру, 41, ТЦ Глобус №42", "вул. Миру, 41 (№)",
  ]],
  ["a second marker after a house", [
    "вул. Миру, буд. 5 №42", "вул. Миру, будинок 5 #42", "вул. Миру, буд. 5/2 №42",
    "вул. Миру, буд. №5, №42", "вул. Миру, 41, вхід №2, №42", "шосе Київське, 22 корпус 2 №42",
    "вул. 8 Березня 41 №42",
  ]],
  ["a marker on a detail attached to the house", [
    "вул. Миру, 1-й поверх №42", "вул. 40-річчя Перемоги, 1-й поверх №42", "вул. Миру, 5 вхід #42",
    "вул. Миру, 41 оф. №42",
  ]],
  ["a number ahead of the street", [
    "Київ, 42, вул. Миру", "м. Київ, 42, просп. Миру", "Київ, 42; вулиця Миру",
  ]],
  ["a marker after a landmark", [
    "вул. Миру магазин №42", "вул. Миру склад №42", "вул. Миру, магазин №42",
    "вул. Миру, 41 (біля магазину №42), 1 поверх",
  ]],
  ["an unknown numbered component", [
    "пл. Соборна, склад 42", "вулиця Соборна, віділення 42", "майдан Незалежності, невідоме 42",
    "майдан Незалежності склад 42", "склад; 42", "вул. Миру, склад, 42", "шосе Київське, 22, корп. 2, склад 42",
  ]],
]) {
  test("a directory address cannot hide " + detail + " even after approval", () => {
    for (const [heading, type, short] of [
      ["Пункт приймання-видачі", "Відділення", ""], ["Поштомат ПриватБанк", "Поштомат", "Поштомат №8"],
    ]) {
      const recipient = { ...order, department: type + " №1", deliveryType: "warehouse" };
      const other = { WarehouseRecipientNumber: "8", WarehouseRecipient: type + " №8" };
      const approved = approve(poll(initial, { ...other, WarehouseRecipient: short }, recipient));
      for (const address of addresses) {
        const department = heading + ": " + address;
        for (const code of [4, 9]) {
          const status = { StatusCode: code, Status: "", RecipientDateTime: code === 9 ? row.RecipientDateTime : "" };
          for (const result of [
            poll(initial, { ...status, ...other }, { ...recipient, department }),
            poll(initial, { ...status, WarehouseRecipient: department }, recipient),
            poll(approved, { ...status, ...other, WarehouseRecipient: department }, recipient),
          ]) {
            assert.equal(result.shipment.carrier.stage, "mismatch", department);
            assert.equal(result.review, null, department);
            assert.equal(provenReceipt(result.shipment, result.shipment.carrier.recipientKey), false, department);
          }
        }
      }
    }
  });
}

test("an unknown locker site and competing directory numbers cannot authorize a second point", () => {
  checkUncertainPickup("Поштомат Невідомий магазин №42");
  for (const suffix of ["невідомий магазин №42", "(до 30 кг): магазин «АТБ» №42", ": вул. Миру, 41, №42"]) {
    const department = "Пункт приймання-видачі " + suffix;
    checkUncertainPickup(department);
    const result = poll(initial, { WarehouseRecipientNumber: "", WarehouseRecipient: department });
    assert.equal(provenReceipt(result.shipment, key), false, department);
    assert.equal(result.review, null, department);
  }
  checkPickupComparison("Поштомат ПриватБанк №42, відділення №8", "Поштомат");
});

test("a directory address cannot hide an unexplained number or competing pickup", () => {
  const address = "майдан Незалежності, 2";
  for (const department of [
    "Пункт приймання-видачі (42): " + address,
    "Поштомат ПриватБанк (до 30 кг, №42): " + address,
    "Поштомат ПриватБанк: " + address + " (42)",
    "Пункт приймання-видачі: вул. Миру 41 (42)",
    "Пункт приймання-видачі: НП, 42",
    "Поштомат ПриватБанк: вул. Миру НП-42",
    "Поштомат ПриватБанк: склад 42",
    "Пункт приймання-видачі: вул. Миру, магазин №42",
    "Поштомат ПриватБанк: вул. Миру, 41, магазин №42",
    ...["магазин №42", "відділення 42", "НП 8", "НП-42", "номер 42", "н. 42", "або 42"].map(
      (detail) => "Пункт приймання-видачі (до 30 кг): " + address + ", " + detail),
  ]) {
    const result = poll(initial, { WarehouseRecipient: department });
    assert.equal(result.shipment.carrier.stage, "mismatch", department);
    assert.equal(result.review, null, department);
    checkUncertainPickup(department);
  }
});

test("a compound house number keeps a marked pickup ahead of a numbered landmark", () => {
  for (const department of [
    "вул. Тестова 24/7 №42 відділення, магазин №8", "вул. Тестова 24/7 №42, магазин №8",
    "вул. Тестова 24/7 №42 (біля АТБ №8)", "вул. Тестова 24 / 7 №42, магазин №8",
    "вул. Тестова 124/7 №42, магазин №8", "вул. Тестова 24/5 №42, магазин №8",
    "вул. 8 Березня 24/7 №42, магазин №8",
  ]) {
    const recipient = { ...order, department };
    const same = poll(initial, { WarehouseRecipientNumber: "42", WarehouseRecipient: "Відділення №42" }, recipient);
    assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, department);
    checkHeldPickup(recipient, "8", "Відділення №8");
    checkHeldPickup(recipient, "8", "Поштомат №8");
    checkHeldPickup(recipient, "77", "Відділення №77");
    checkHeldHours(department);
  }
  checkCompetingPickups("вул. Тестова 24/7 №42 відділення, магазин №8");
  checkDescribedPickup("Відділення №42: вул. Тестова, 24/7", "42", "warehouse", "7", "24");
});

test("a compound house on an explicit street supplies no pickup number or hours conflict", () => {
  for (const department of [
    "вул. Тестова 24/7", "вул. Тестова 124/7", "вул. Тестова 24 / 7",
    "вул. Тестова 24/5", "вул. Тестова 22", "вул. 8 Березня 24/7",
  ]) {
    const recipient = { ...order, department, deliveryType: "warehouse" };
    assert.equal(destinationChecks(recipient, {}).branch, null, department);
    for (const WarehouseRecipient of ["Відділення №5", "Поштомат №5"]) {
      const same = poll(initial, { ...changed, WarehouseRecipient }, recipient);
      assert.equal(provenReceipt(same.shipment, recipientKey(recipient)), true, department);
      assert.equal(same.review, null, department);
    }
  }
  checkUncertainPickup("Назарука, 24/7");
  checkUncertainPickup("вул. Тестова 24/7, магазин №8");
  checkUncertainPickup("вул. Тестова 22 магазин 24/7");
});

test("a compound house cannot absorb the first number of a marked pickup pair", () => {
  for (const department of ["вул. Тестова 24/7 відділення №42/8", "вул. Тестова, 24 / 7 відд. НП №42/8"]) {
    const recipient = { ...order, department };
    const first = poll(initial, { WarehouseRecipientNumber: "42" }, recipient);
    assert.equal(provenReceipt(first.shipment, recipientKey(recipient)), true, department);
    checkHeldPickup(recipient, "8", "Відділення №8");
    checkHeldPickup(recipient, "77", "Відділення №77");
    checkHeldHours(department);
  }
});

test("hours before a second numbered pickup cannot promote it past the first branch", () => {
  for (const first of ["Київ НП 42 відділення", "Київ 42 відділення", "вул. Тестова 22 42 відділення"]) {
    for (const separator of [" або ", " чи ", " та ", "/", " / ", ". ", ", ", "; ", ",або ", ";або "]) {
      for (const second of ["24/7 8 поштомат", "24 / 7 поштомат №8"]) {
        const department = first + separator + second;
        checkCompetingPickups(department);
        checkHeldPickup({ ...order, department }, "8", "Поштомат №8");
        checkHeldPickup({ ...order, department }, "8", "Відділення №8");
        checkHeldHours(department);
      }
    }
  }
  checkDescribedPickup("Київ НП 42 відділення / 24/7 42 відділення", "42", "warehouse", "8");
  checkDescribedPickup("Відділення №42, 24/7, магазин №8", "42", "warehouse", "8");
});

test("hours on a marked alternative after a street cannot assign its number to the first type", () => {
  checkCompetingPickups("вул. Тестова, 42 відділення/24/7 №8 поштомат");
  checkCompetingPickups("вул. Тестова, НП 42 відділення, 24 / 7 №8 поштомат");
  checkUncertainPickup("вул. Тестова 22 відділення/24/7 №8 поштомат");
  checkUncertainPickup("вул. Тестова 24/7 відділення/24/7 №8 поштомат");
});

test("a brand or colon after the first type keeps its number separate from locker hours", () => {
  for (const department of [
    "Відділення НП №42/поштомат 24/7", "Відділення: №42/поштомат 24/7",
    "Відділення: 42 або 24/7 8 поштомат", "Київ, Відділення: 42 або 24 / 7 8 поштомат",
  ]) {
    checkCompetingPickups(department);
    checkHeldHours(department);
  }
  checkDescribedPickup("Київ, Відділення: 42 або 24/7 42 відділення", "42", "warehouse", "8");
});

test("a brand or colon after an abbreviated type cannot resolve conflicting unnumbered pickups", () => {
  checkUncertainPickup("відд. НП 24/7 поштомат");
  checkUncertainPickup("відд.: 24 / 7 поштомат");
});

test("hours on a second pickup preserve only the first branch and its type", () => {
  for (const department of [
    "42 відділення/поштомат 24/7", "Київ НП 42 відділення, поштомат 24/7",
    "Відділення №42/поштомат 24/7", "Київ НП №42 відділення, поштомат 24/7",
    "вул. Тестова 22 НП 42 відділення або поштомат 24 / 7", "Київ 42 відділення. поштомат 24 / 7",
  ]) {
    checkCompetingPickups(department);
    checkHeldHours(department);
  }
});

test("an explicit number marker in a tight pickup pair preserves the first type", () => {
  checkCompetingPickups("Відділення №42/8 поштомат");
  for (const department of ["Відділення №24/7 поштомат", "Відділення номер 24/7 поштомат"]) {
    const recipient = { ...order, department };
    checkHeldPickup(recipient, "24", "Поштомат №24");
    checkHeldPickup(recipient, "7", "Поштомат №7");
    const branch = poll(initial, { WarehouseRecipientNumber: "24", WarehouseRecipient: "Відділення №24" }, recipient);
    assert.equal(provenReceipt(branch.shipment, recipientKey(recipient)), true, department);
  }
});

test("an unmarked number alternative after a pickup noun prevents blind consent", () => {
  for (const department of ["Нова Пошта відділення 42 або 8", "відділення 42 або 8", "відділення 42 чи 8."]) {
    checkCompetingPickups(department);
  }
  checkDescribedPickup("відділення 42 або 42", "42", "warehouse", "8");
  checkDescribedPickup("відділення 42 або 8 поверх", "42", "warehouse", "8");
});

test("a branch abbreviation before a quoted brand retains the pickup number and type", () => {
  for (const department of [
    "відд. «Нова Пошта» 42", "від. «Нова Пошта» №42", 'відд. "Нова Пошта" №42', "від. 'Нова Пошта' 42",
    "відд. «Нова Пошта» 42, магазин №8", "від. “Нова Пошта” 42, магазин №8",
  ]) {
    checkDescribedPickup(department, "42", "warehouse", "8", "77");
    const recipient = { ...order, department };
    const branch = poll(initial, { WarehouseRecipientNumber: "42", WarehouseRecipient: "Відділення №42" }, recipient);
    assert.equal(provenReceipt(branch.shipment, recipientKey(recipient)), true, department);
  }
});

test("a branded branch abbreviation requires consent for a locker with the same number", () => {
  for (const brand of ["Нова Пошта", "«Нова Пошта»", '"Нова Пошта"']) {
    const recipient = { ...order, department: brand + " відд. №42" };
    const currentKey = recipientKey(recipient);
    const branch = { WarehouseRecipientNumber: "42", WarehouseRecipient: "Відділення №42" };
    assert.equal(provenReceipt(poll(initial, branch, recipient).shipment, currentKey), true, brand);
    const locker = { ...branch, WarehouseRecipient: "Поштомат №42" };
    const pending = poll(initial, locker, recipient);
    assert.equal(provenReceipt(pending.shipment, currentKey), false, brand);
    assert.deepEqual(pending.review?.disputed, ["kind"]);
    assert.equal(pending.review.summary.order.kind, "warehouse");
    assert.equal(pending.review.summary.carrier.kind, "locker");
    const yes = approve(pending);
    assert.equal(provenReceipt(poll(yes, { WarehouseRecipientNumber: "42" }, recipient).shipment, currentKey), false);
    assert.equal(provenReceipt(poll(yes, locker, recipient).shipment, currentKey), true);
  }
});

test("a branded carrier heading keeps its type without weakening the primary number checks", () => {
  for (const brand of ["НП", "Нової Пошти", "«Новая почта»", "'Новой почты'", '"Нова Пошта"', "Нова пошта"]) {
    for (const [name, kind, opposite] of [["Поштомат", "locker", "Відділення"], ["Отделение", "warehouse", "Поштомат"]]) {
      const recipient = { ...order, department: opposite + " №1" };
      const label = name + " " + brand;
      const conflict = poll(initial, { WarehouseRecipient: label + " №1" }, recipient);
      assert.equal(conflict.review?.summary?.carrier.kind, kind, label);
      assert.deepEqual(conflict.review.disputed, ["kind"], label);
      assert.equal(provenReceipt(conflict.shipment, recipientKey(recipient)), false);
      const same = { ...order, department: name + " №1" };
      for (const WarehouseRecipient of [label, label + " №1", label + " 1: вул. Соборна 22"]) {
        assert.equal(provenReceipt(poll(initial, { WarehouseRecipient }, same).shipment, recipientKey(same)), true, label);
      }
      for (const suffix of [" №2", " №1b", " №1, інший №2", " №1 (" + opposite + " №1)"]) {
        const invalid = poll(initial, { WarehouseRecipient: label + suffix }, same);
        assert.equal(provenReceipt(invalid.shipment, recipientKey(same)), false, label + suffix);
        assert.equal(invalid.review, null);
      }
    }
  }
  const old = approve(poll(initial, changed));
  const next = poll(old, { ...changed, WarehouseRecipient: "Поштомат НП №5" });
  assert.equal(next.review?.phase, "pending");
  assert.equal(provenReceipt(next.shipment, key), false);
});

test("a brand before the pickup type distinguishes equal numbers on either side", () => {
  for (const brand of ["Нова Пошта", "«Нова Пошта»", '"Нова Пошта"', "'Нова Пошта'", "“Нова Пошта”", "НП"]) {
    for (const [type, kind, other, otherKind] of [
      ["Поштомат", "locker", "Відділення", "warehouse"], ["Відділення", "warehouse", "Поштомат", "locker"],
    ]) {
      const label = brand + " " + type + " №42";
      const same = { ...order, department: type + " №42" };
      const fields = { WarehouseRecipient: label, WarehouseRecipientNumber: "42" };
      assert.equal(provenReceipt(poll(initial, fields, same).shipment, recipientKey(same)), true, label);
      for (const [department, WarehouseRecipient, orderKind, carrierKind] of [
        [label, other + " №42", kind, otherKind], [other + " №42", label, otherKind, kind],
      ]) {
        const recipient = { ...order, department };
        const point = { ...fields, WarehouseRecipient };
        const pending = poll(initial, point, recipient);
        assert.equal(provenReceipt(pending.shipment, recipientKey(recipient)), false, label);
        assert.deepEqual(pending.review?.disputed, ["kind"], label);
        assert.equal(pending.review.summary.order.kind, orderKind, label);
        assert.equal(pending.review.summary.carrier.kind, carrierKind, label);
        assert.equal(provenReceipt(poll(approve(pending), point, recipient).shipment, recipientKey(recipient)), true);
      }
    }
  }
  const locker = "Київ, «Нова Пошта» Поштомат №42";
  const pending = poll(initial, { WarehouseRecipient: locker, WarehouseRecipientNumber: "" });
  assert.deepEqual(pending.review?.disputed, ["branch", "kind"]);
  assert.equal(pending.review.destination.branch, "42");
  for (const WarehouseRecipient of [locker, locker + "b", locker + ", відділення №1"]) {
    const held = poll(initial, { WarehouseRecipient });
    assert.equal(provenReceipt(held.shipment, key), false);
    assert.equal(held.review, null);
  }
});

test("street markers anywhere in either city field stay out of stored decisions without dropping comparison", () => {
  for (const address of [
    "Київ вулиця Соборна, 22", "Бульвар Шевченка, 19", "Площа Ринок, 15", "Киев улица Соборная, 22",
    "Набережна Перемоги, 12", "переулок Садовий, 12", "Київ провулок Садовий, 12",
    "Київ проспект Миру, 14", "Київ пр-т Миру, 14", "Київ алея Соборна, 22", "Киев площадь Мира, 22",
    "б-р Тестовий", "майдан Перемоги", "проїзд Тестовий", "тупик Тестовий", "мікрорайон Центральний",
    "Київ б-р Тестовий", "Київ майдан Перемоги", "Тестовий проїзд", "Центральний мікрорайон", "мкр Тестовий",
    "Садовий тупик", "мкр-н Тестовий", "Тестовий мкр-н",
    "Central Street, 5", "Central Boulevard, 5", "Central Square, 5", "Central Avenue, 5", "Central Alley, 5",
  ]) {
    for (const [recipient, CityRecipient] of [[order, address], [{ ...order, address }, "Луцьк"]]) {
      const values = destinationChecks(recipient, { ...row, CityRecipient, ...changed });
      assert.equal(values.checks.city, "mismatch", address);
      assert.equal(values.canAsk, false, address);
      assert.equal(recipient === order ? values.destination.city : values.original.city, null, address);
      const held = poll(initial, { ...changed, CityRecipient }, recipient);
      assert.equal(provenReceipt(held.shipment, recipientKey(recipient)), false, address);
      assert.notEqual(held.review?.phase, "pending");
      assert.doesNotMatch(JSON.stringify(held), /Соборн|Шевченка|Ринок|Перемоги|Садовий|Мир[уа]|Тестовий|Центральний|Central/iu);
    }
  }
  for (const city of [
    "Біла Церква", "Майдан", "Старий Майдан", "Майдан-Вербецький", "Новий Майдан", "Садове", "Кам’янець-Подільський",
  ]) {
    assert.equal(poll(initial, { CityRecipient: city }).review?.summary?.carrier.city, city);
    assert.equal(poll(initial, {}, { ...order, address: "с. " + city }).review?.summary?.order.city, city);
  }
});

test("only a proven direct difference can raise an incomplete destination notice", () => {
  const otherCity = { CityRecipient: "Луцьк", WarehouseRecipientNumber: "" };
  for (const fields of [
    otherCity, { ...changed, CityRecipient: "" }, { ...changed, CityRecipient: "Площа Ринок, 15" },
    { ...otherCity, WarehouseRecipientNumber: "5b" }, { ...otherCity, WarehouseRecipientNumber: "5", WarehouseRecipient: "Поштомат №6" },
  ]) {
    const partial = poll(initial, fields);
    assert.equal(partial.review?.phase, "mismatch");
    assert.equal(partial.review.summary, null);
    assert.equal(partial.review.destination, null);
    assert.equal(provenReceipt(partial.shipment, key), false);
    const retry = poll(partial, null);
    assert.equal(poll(retry, fields).review, partial.review);
    assert.equal(poll(partial, { ...fields, PhoneRecipient: "380500000001" }).review?.phase, "identity");
    assert.equal(poll(partial, { ...fields, StatusCode: "2" }).review?.phase, "deleted");
    assert.equal(poll(partial, { ...fields, ...redirect }).review?.phase, "redirected");
    const full = poll(partial, { ...changed, CityRecipient: "Луцьк" });
    assert.equal(full.review?.phase, "pending");
    assert.equal(provenReceipt(full.shipment, key), false);
  }
  for (const fields of [
    { CityRecipient: "", WarehouseRecipientNumber: "" }, { CityRecipient: "Площа Ринок, 15" },
    { WarehouseRecipientNumber: "5b" }, { WarehouseRecipient: "Поштомат №6" },
    { ...otherCity, OwnerDocumentType: "MoneyTransfer" }, { ...otherCity, Number: "99999999999992" },
  ]) assert.equal(poll(initial, fields).review, null);
});
