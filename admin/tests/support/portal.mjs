import { randomUUID } from "node:crypto";
import { createOrderFixtures } from "../order-fixtures.mjs";
import { customerApp, digest } from "./customer.mjs";

export const INDEX = "api::customer-order.customer-order";
export const EVENT = "api::order-event.order-event";
export const ACCESS = "api::order-access.order-access";
export const SCOPES = ["portalSession", "portalSubmit", "portalQuery", "portalAction", "portalRestore"]
  .map((action) => "api::order.order." + action);

export async function portalApp(name) {
  process.env.ORDER_PORTAL_ENABLED = "true";
  process.env.CUSTOMER_ORDER_INDEX_SECRET = digest();
  const app = await customerApp(name);
  const { strapi } = app;
  const f = createOrderFixtures(strapi);
  let number = 1000000;
  const form = async (changes = {}) => ({
    version: 2, name: "Buyer", lastName: "Example", phone: "+380 67 " + String(number++).replace(/(...)(..)(..)/, "$1 $2 $3"),
    locale: "uk", deliveryType: "warehouse", city: "Test city", warehouses: "Branch A",
    items: [{ compositeId: (changes.items ? null : await f.catalog.coal())?.compositeId, quantity: 1 }],
    contactMode: "call", paymentMethod: "cod", expectedTotal: 100, otherRecipient: null, comment: null, telegramIntent: null,
    ...changes,
  });
  const account = async () => {
    const email = randomUUID() + "@example.test";
    const session = await app.customer(email);
    return { ...session, email };
  };
  async function prepare(changes, guest = digest(), buyer) {
    const { prepareCheckout, submitOrder } = await import("../../src/order-portal/submit.js");
    const body = await form(changes);
    const { idempotencyKey } = await prepareCheckout(strapi, body, guest, buyer?.sessionDigest, buyer?.sessionVersion);
    const checkout = { ...body, idempotencyKey };
    const submit = (session = guest, user = buyer?.sessionDigest, patch = {}, options) =>
      submitOrder(strapi, { ...checkout, ...patch }, session, user, options);
    return { checkout, guest, submit };
  }
  const post = async (name, body, token) => {
    const response = await fetch(app.url + "/api/orders/portal/" + name, {
      method: "POST", headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
      body: JSON.stringify({ ip: "127.0.0.1", ...body }),
    });
    return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() };
  };
  return { ...app, f, account, form, prepare, post };
}
