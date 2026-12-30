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
  for (const error of [{ status: 401 }, { status: 403 }, { response: { status: 404 } }]) assert.equal(paymentIssue(error), "hidden");
  for (const error of [{ status: 409 }, { response: { status: 409 } }]) assert.equal(paymentIssue(error), "stale");
  assert.equal(paymentIssue({ status: 400 }), "invalid");
  assert.equal(paymentIssue(new Error("lost")), "error");
});

test("parcel editing preserves ids, requires a confirmed expense and matches all sold quantities", async () => {
  const { packingInput, packingDraft } = await import("../src/admin/order-form.mjs");
  const lines = [{ lineId: 4, quantity: 2 }, { lineId: 8, quantity: 1 }];
  const left = { parcelId: "a", costKop: 1505, paidBy: "store", allocations: [{ lineId: 4, quantity: 1 }] };
  const right = { parcelId: "b", costKop: 0, paidBy: "carrier", allocations: [{ lineId: 4, quantity: 1 }, { lineId: 8, quantity: 1 }] };
  const draft = packingDraft({ lines, parcels: [left, right] });
  assert.deepEqual(packingInput(lines, draft), [left, right]);
  assert.equal(packingInput(lines, [draft[0]]), null);
  assert.equal(packingInput(lines, [{ ...draft[0], cost: "" }, draft[1]]), null);
  draft[0].quantities[4] = "1.5";
  assert.equal(packingInput(lines, draft), null);
  draft[0].quantities[4] = "2";
  assert.equal(packingInput(lines, draft), null);
  draft[1].quantities[4] = "0";
  draft[0].cost = "3,71";
  assert.equal(packingInput(lines, draft)[0].costKop, 371);
  assert.equal(packingInput(lines, packingDraft({ lines, parcels: [] })), null);
});

test("the two refund balances use the proposed increment and no default choice", async () => {
  const { refundBalances } = await import("../src/admin/order-form.mjs");
  const view = { refundChoice: true, money: { collectibleKop: 95200, netReceivedKop: 45000 } };
  assert.equal(refundBalances(view, 0), null);
  assert.equal(refundBalances(view, null), null);
  assert.equal(refundBalances(view, 45001), null);
  assert.equal(refundBalances({ ...view, refundChoice: false }, 2345), null);
  assert.deepEqual(refundBalances(view, 2345), { goods: 95200, advance: 97545 });
  assert.deepEqual(refundBalances(view, 45000), { goods: 95200, advance: 140200 });
});
