import assert from "node:assert/strict";
import { test } from "node:test";
import { orderAmountKop } from "../src/admin/order-form.mjs";

test("payment fields accept exact decimal UAH and reject lossy or negative amounts", () => {
  for (const [input, kop] of [[" 7,05 ", 705], ["10.5", 1050], ["0", 0], ["51", 5100], ["0.01", 1]]) {
    assert.equal(orderAmountKop(input), kop);
  }
  for (const input of ["", "00", "-", "-1", "1e2", "12.", "30,111", "90071992547409.92"]) {
    assert.equal(orderAmountKop(input), null);
  }
});

test("permission, stale and lost responses use Strapi and nested response status codes", async () => {
  const { paymentIssue } = await import("../src/admin/order-form.mjs");
  for (const error of [{ status: 403 }, { response: { status: 404 } }]) assert.equal(paymentIssue(error), "hidden");
  for (const error of [{ status: 409 }, { response: { status: 409 } }]) assert.equal(paymentIssue(error), "stale");
  assert.equal(paymentIssue({ status: 400 }), "invalid");
  assert.equal(paymentIssue(new Error("lost")), "error");
});
