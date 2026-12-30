import assert from "node:assert/strict";
import { adminClient } from "./strapi.mjs";
import { INDEX, portalApp } from "./portal.mjs";
import { DONE } from "../order-fixtures.mjs";

export const CLAIM = "api::customer-claim.customer-claim";
export const AUDIT = "api::customer-audit.customer-audit";
export const actions = ["readHistory", "requestHistory", "attachHistory"].map((name) => "api::customer.customer." + name);

export async function claimsApp(name, { claims = false } = {}) {
  const app = await portalApp(name);
  const { strapi } = app;
  if (claims) strapi.config.set("customer-account.claimsEnabled", true);
  const token = await app.makeToken(actions).catch(async (error) => { await app.stop(); throw error; });
  const manager = await adminClient(strapi, app.url);
  const admin = (op, input = {}, client = manager) => client("POST", "/customers/" + op, input);
  const staff = async (...args) => {
    const response = await admin(...args);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data;
  };
  const buyer = async (phone, names = { name: "Buyer", lastName: "Example" }) => {
    const account = await app.account();
    const { sessionDigest, sessionVersion } = account;
    const patch = async (values) => {
      const { profile } = await account.read();
      const result = await account.act("profile/update", { expectedRevision: profile.profileRevision, patch: values });
      assert.equal(result.status, 200, JSON.stringify(result.body));
    };
    if (phone) await patch({ phone, ...names });
    const history = (op, input = {}, guestDigest) =>
      app.request("history/" + op, { sessionVersion, ...input }, { sessionDigest, guestDigest }, token);
    const review = () => history("request");
    const read = async (guest) => {
      const result = await history("read", {}, guest);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body;
    };
    const detail = async () => {
      const { customers } = await staff("search", { query: account.email });
      return staff("detail", { customerId: customers[0].customerId });
    };
    return { ...account, history, review, read, patch, detail };
  };
  const legacy = async (phone, values = {}) => {
    const { indexOrder } = await import("../../src/customer-account/order-index.js");
    const order = await app.f.insertOrder({
      name: "Buyer", last_name: "Example", phone_number: phone, status: DONE, order: [], ...values,
    });
    await indexOrder(order, strapi);
    return order;
  };
  const right = (order) => strapi.db.query(INDEX).findOne({ where: { orderDocumentId: order.documentId } });
  return { ...app, admin, staff, manager, buyer, legacy, right, historyToken: token };
}

export const decision = ({ claimId, revision }, orders, decision = "approve", reason = "payment") =>
  ({ claimId, expectedRevision: revision, orderIds: orders.map((row) => row.documentId), decision, reason });
