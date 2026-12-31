import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeBuyerPhone } from "../src/customer-account/phone.js";

test("buyer phones in every accepted spelling get one canonical form", () => {
  for (const phone of [
    "+380671234567", "380671234567", "0671234567", "+380 67 123 45 67", " +38 (067) 123-45-67 ", "067-123-45-67",
    "(067)\u00a0123 45 67",
  ]) {
    assert.equal(normalizeBuyerPhone(phone), "+380671234567", phone);
  }
});

test("incomplete, mixed, foreign and double phones are never guessed", () => {
  for (const phone of [
    "", " ", "3800671234567", "+3800671234567", "380067123456", "0071234567", "00671234567", "671234567", "80671234567",
    "+38067123456", "+3806712345678", "067123456", "06712345678", "+0671234567", "++380671234567", "380+671234567",
    "+48671234567", "0671234567, 0501234567", "0671234567 0501234567", "0671234567/8", "067 123 45 6x", "тел 0671234567",
    "067.123.45.67", "067–123–45–67", "٠٦٧١٢٣٤٥٦٧", "0671234567\n0", null, undefined, 380671234567, ["0671234567"], {},
  ]) {
    assert.equal(normalizeBuyerPhone(phone), null, String(phone));
  }
});
