import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, afterEach, before, describe, test } from "node:test";
import { CANCELLED, ORDER_UID, PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { phoneKey, waitForSlot } = require("../src/api/order/utils/order-limit.js");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CREATE_ORDER = `
  mutation CreateOrder($data: OrderInput!) {
    createOrder(data: $data) { data { id } }
  }
`;

test("every spelling of a phone number has one key", () => {
  for (const phone of ["+380 67 123 45 67", "+380671234567", "380671234567", "067 123-45-67", "(067)1234567", "671234567"]) {
    assert.equal(phoneKey(phone), "671234567", phone);
  }
  assert.notEqual(phoneKey("+380 67 123 45 68"), "671234567");
  assert.equal(phoneKey(null), "");
});

test("the wait lasts until every window has a free slot", () => {
  const now = 100 * DAY;
  const limits = [{ max: 2, windowMs: HOUR }, { max: 3, windowMs: DAY }];
  const ago = (...ages) => ages.map((age) => now - age);
  assert.equal(waitForSlot([], limits, now), 0);
  assert.equal(waitForSlot(ago(MINUTE), limits, now), 0);
  assert.equal(waitForSlot(ago(MINUTE, 20 * MINUTE), limits, now), 40 * MINUTE);
  assert.equal(waitForSlot(ago(MINUTE, 2 * HOUR), limits, now), 0);
  assert.equal(waitForSlot(ago(MINUTE, 2 * HOUR, 3 * HOUR), limits, now), 21 * HOUR);
  assert.equal(waitForSlot(ago(MINUTE, 2 * MINUTE, 3 * HOUR, 4 * HOUR), limits, now), 21 * HOUR);
});

describe("orders over GraphQL", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let f;
  let token;
  let coal;
  let sequence = 1000000;

  before(async () => {
    app = await startStrapi({ name: "order_limit", listen: true });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
    const created = await strapi.service("admin::api-token-content-api").create({
      name: `token-${randomUUID()}`,
      description: "",
      type: "custom",
      lifespan: null,
      permissions: ["api::order.order.create"],
    });
    token = created.accessKey;
    coal = await f.catalog.coal(1000);
  });
  after(() => app?.stop());
  afterEach(() => {
    delete process.env.ORDER_LIMIT_PER_HOUR;
    delete process.env.ORDER_LIMIT_PER_DAY;
  });

  const nextNumber = () => `67${sequence++}`;
  const key = () => `key-${randomUUID()}`;
  const items = () => [{ compositeId: coal.compositeId, quantity: 1 }];

  const submit = async (phoneNumber, extra = {}) => {
    const response = await fetch(`${app.url}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        query: CREATE_ORDER,
        variables: { data: { name: "Taras", phoneNumber, order: items(), idempotencyKey: key(), ...extra } },
      }),
    });
    const body = await response.json();
    return {
      id: body.data?.createOrder?.data?.id,
      message: body.errors?.[0]?.message,
      details: body.errors?.[0]?.extensions?.error?.details,
    };
  };

  const addOrders = async (phone, ages, row = {}) => {
    for (const age of ages) {
      await f.insertOrder({
        status: PROCESSING,
        phone_number: phone,
        idempotency_key: key(),
        created_at: new Date(Date.now() - age),
        ...row,
      });
    }
  };

  const assertLimited = (answer, waitMs) => {
    assert.equal(answer.id, undefined);
    assert.equal(answer.details?.code, "ORDER_LIMIT", answer.message);
    const seconds = answer.details.retryAfterSeconds;
    assert.ok(Math.abs(seconds - waitMs / 1000) < 30, `retry after ${seconds} s`);
  };

  test("the sixth order within an hour is refused, saves nothing and moves no stock", async () => {
    const number = nextNumber();
    const spellings = [`+380${number}`, `0${number}`, `380${number}`, number, `+380 ${number.slice(0, 2)} ${number.slice(2)}`];
    for (const phone of spellings) assert.ok((await submit(phone)).id);
    const [orders, stock] = [await f.orderCount(), await f.stock(coal)];
    assertLimited(await submit(`+380${number}`), HOUR);
    assert.equal(await f.orderCount(), orders);
    assert.deepEqual(await f.stock(coal), stock);
    assert.ok((await submit(`+380${nextNumber()}`)).id);
  });

  test("orders older than an hour free the hourly slots, ten a day still stop the next one", async () => {
    const number = nextNumber();
    await addOrders(`+380${number}`, [61 * MINUTE, 62 * MINUTE, 63 * MINUTE, 64 * MINUTE, 65 * MINUTE]);
    assert.ok((await submit(`+380${number}`)).id);
    await addOrders(`+380${number}`, [5 * HOUR, 6 * HOUR, 7 * HOUR, 20 * HOUR, 25 * HOUR]);
    assertLimited(await submit(`+380${number}`), 4 * HOUR);
  });

  test("cancelled orders count", async () => {
    const number = nextNumber();
    await addOrders(`+380${number}`, [1, 2, 3, 4, 5].map((age) => age * MINUTE), { status: CANCELLED });
    assertLimited(await submit(`+380${number}`), 55 * MINUTE);
  });

  test("a repeat of a saved order above the limit meets its unique key, not the limit", async () => {
    const number = nextNumber();
    const repeated = key();
    assert.ok((await submit(`+380${number}`, { idempotencyKey: repeated })).id);
    await addOrders(`+380${number}`, [MINUTE, MINUTE, MINUTE, MINUTE]);
    const answer = await submit(`+380${number}`, { idempotencyKey: repeated });
    assert.equal(answer.id, undefined);
    assert.notEqual(answer.details?.code, "ORDER_LIMIT");
    assert.match(answer.message, /unique/i);
  });

  test("an order refused for stock does not use a slot", async () => {
    const number = nextNumber();
    await addOrders(`+380${number}`, [MINUTE, MINUTE, MINUTE, MINUTE]);
    const soldOut = await f.catalog.coal(0);
    const refused = await submit(`+380${number}`, { order: [{ compositeId: soldOut.compositeId, quantity: 1 }] });
    assert.equal(refused.details?.code, "OUT_OF_STOCK");
    assert.ok((await submit(`+380${number}`)).id);
  });

  test("orders of the team are never refused and do not count", async () => {
    const number = nextNumber();
    for (let index = 0; index < 7; index += 1) {
      await f.createOrder(items(), { phoneNumber: `+380${number}` });
    }
    assert.ok((await submit(`+380${number}`)).id);
    await addOrders(`+380${number}`, [MINUTE, MINUTE, MINUTE, MINUTE]);
    assertLimited(await submit(`+380${number}`), 59 * MINUTE);
    assert.ok((await submit(`+380${number}`, { idempotencyKey: null })).id);
    assert.ok((await f.createOrder(items(), { phoneNumber: `+380${number}`, idempotencyKey: key() })).id);
  });

  test("the environment changes the limits, zero turns one off and a typo keeps the default", async () => {
    const number = nextNumber();
    process.env.ORDER_LIMIT_PER_HOUR = "1";
    assert.ok((await submit(`+380${number}`)).id);
    assertLimited(await submit(`+380${number}`), HOUR);
    process.env.ORDER_LIMIT_PER_HOUR = "0";
    for (let index = 1; index < 10; index += 1) assert.ok((await submit(`+380${number}`)).id);
    assertLimited(await submit(`+380${number}`), DAY);
    process.env.ORDER_LIMIT_PER_DAY = "ten";
    assertLimited(await submit(`+380${number}`), DAY);
    process.env.ORDER_LIMIT_PER_DAY = "0";
    assert.ok((await submit(`+380${number}`)).id);
  });

  test("parallel orders of one phone cannot pass the limit", { skip: dialect !== "postgres" }, async () => {
    const number = nextNumber();
    await addOrders(`+380${number}`, [MINUTE, MINUTE, MINUTE]);
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, index) => submit(index % 2 ? `+380${number}` : `0${number}`))
    );
    assert.equal(answers.filter(({ id }) => id).length, 2);
    for (const answer of answers.filter(({ id }) => !id)) {
      assert.ok(["ORDER_LIMIT", "STOCK_BUSY"].includes(answer.details?.code), answer.message);
    }
  });

  test("parallel repeats at the last slot save one order and none of them is told about the limit", { skip: dialect !== "postgres" }, async () => {
    const number = nextNumber();
    await addOrders(`+380${number}`, [MINUTE, MINUTE, MINUTE, MINUTE]);
    const repeated = key();
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => submit(`+380${number}`, { idempotencyKey: repeated }))
    );
    assert.equal(answers.filter(({ id }) => id).length, 1);
    assert.ok(answers.every(({ details }) => details?.code !== "ORDER_LIMIT"));
    assert.equal(await strapi.db.query(ORDER_UID).count({ where: { idempotencyKey: repeated } }), 1);
  });

  test("an order that waited for the lock is dated by the moment it was counted", { skip: dialect !== "postgres" }, async () => {
    const number = nextNumber();
    const holder = await strapi.db.connection.transaction();
    let pending;
    let releasedAt;
    try {
      await holder.raw("select pg_advisory_xact_lock(815200518, hashtext(?))", [number]);
      pending = submit(`+380${number}`);
      await new Promise((done) => setTimeout(done, 1000));
    } finally {
      releasedAt = Date.now();
      await holder.rollback();
    }
    const { id, message } = await pending;
    assert.ok(id, message);
    const { createdAt } = await strapi.db.query(ORDER_UID).findOne({ where: { id } });
    assert.ok(new Date(createdAt).getTime() >= releasedAt);
  });

  test("an order stuck behind another one of the same phone asks to retry instead of hanging", { skip: dialect !== "postgres" }, async () => {
    const number = nextNumber();
    const holder = await strapi.db.connection.transaction();
    try {
      await holder.raw("select pg_advisory_xact_lock(815200518, hashtext(?))", [number]);
      const startedAt = Date.now();
      const answer = await submit(`+380${number}`);
      assert.equal(answer.details?.code, "STOCK_BUSY", answer.message);
      assert.ok(Date.now() - startedAt < 3000);
    } finally {
      await holder.rollback();
    }
    assert.ok((await submit(`+380${number}`)).id);
  });
});
