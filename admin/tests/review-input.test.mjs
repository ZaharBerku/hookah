import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { normalizePhone, parseReviewInput } = require("../src/reviews/input.js");

const valid = {
  odId: 42,
  firstName: "Іван",
  lastName: "Петренко",
  phone: "+380 96 000 13 85",
  rating: 5,
  text: "Добрий кальян",
};

const fieldsOf = (body) => {
  const result = parseReviewInput(body);
  assert.equal(result.ok, false, JSON.stringify(body));
  return result.fields;
};

test("every usual way to type a Ukrainian number gives the same phone", () => {
  for (const input of ["+380 96 000 13 85", "380960001385", "80960001385", "0960001385"]) {
    assert.equal(normalizePhone(input), "380960001385", input);
  }
});

test("numbers that are not Ukrainian mobiles are refused", () => {
  for (const input of ["+1 202 555 0100", "12345", "", null, "+380 06 000 13 85", undefined, 380960001385]) {
    assert.equal(normalizePhone(input), null, String(input));
  }
});

test("a review needs a product, a name, a phone and a rating from 1 to 5", () => {
  assert.deepEqual(parseReviewInput(valid), {
    ok: true,
    value: { ...valid, phone: "380960001385" },
  });

  for (const rating of [0, 6, 4.5, "5", undefined]) {
    assert.ok(fieldsOf({ ...valid, rating }).includes("rating"), String(rating));
  }
  assert.ok(fieldsOf({ ...valid, firstName: "І".repeat(51) }).includes("firstName"));
  assert.ok(fieldsOf({ ...valid, lastName: "   " }).includes("lastName"));
  assert.ok(fieldsOf({ ...valid, text: "т".repeat(1001) }).includes("text"));
  assert.ok(fieldsOf({ ...valid, phone: "12345" }).includes("phone"));
  for (const odId of [0, -1, 1.5, "42", null]) {
    assert.ok(fieldsOf({ ...valid, odId }).includes("odId"), String(odId));
  }
  assert.deepEqual(fieldsOf({}).sort(), ["firstName", "lastName", "odId", "phone", "rating"]);
  assert.deepEqual(fieldsOf(null).sort(), ["firstName", "lastName", "odId", "phone", "rating"]);

  const blank = parseReviewInput({ ...valid, text: "   \n " });
  assert.equal(blank.ok, true);
  assert.equal(blank.value.text, null);
  assert.equal(parseReviewInput({ ...valid, text: undefined }).value.text, null);
  assert.equal(parseReviewInput({ ...valid, text: "т".repeat(1000) }).value.text.length, 1000);

  const trimmed = parseReviewInput({ ...valid, firstName: "  Іван ", lastName: " Петренко  ", text: "  Добре  " });
  assert.equal(trimmed.value.firstName, "Іван");
  assert.equal(trimmed.value.lastName, "Петренко");
  assert.equal(trimmed.value.text, "Добре");
  assert.equal(parseReviewInput({ ...valid, firstName: "І".repeat(50) }).ok, true);
});

test("control characters and other types are refused, line breaks in the text are kept", () => {
  assert.ok(fieldsOf({ ...valid, firstName: "Іван\u0000" }).includes("firstName"));
  assert.ok(fieldsOf({ ...valid, lastName: "Пет\nренко" }).includes("lastName"));
  assert.ok(fieldsOf({ ...valid, text: "Добре\u0000" }).includes("text"));
  assert.ok(fieldsOf({ ...valid, text: 5 }).includes("text"));
  assert.ok(fieldsOf({ ...valid, firstName: ["Іван"] }).includes("firstName"));
  assert.equal(parseReviewInput({ ...valid, text: "Перший рядок\r\nДругий\tрядок" }).value.text, "Перший рядок\r\nДругий\tрядок");
});
