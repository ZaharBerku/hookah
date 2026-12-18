import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import {
  CANCELLED,
  DONE,
  PROCESSING,
  SHIPPED,
  captureErrorLogs,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const { SUPPLIER_WATCH_SETTINGS_UID } = require("../src/supplier-watch/content-types.js");
const { parseReviewInput } = require("../src/reviews/input.js");
const { STATUS_TRACKED_FROM } = require("../src/reviews/eligibility.js");
const { createAttemptLimiter } = require("../src/reviews/attempts.js");
const { createReview } = require("../src/reviews/create.js");
const { readCatalogState } = require("../src/storefront/catalog-state.js");
const { storefrontNotifierIdle } = require("../src/storefront/refresh.js");

const PHONE = "380960001385";
const DAY_MS = 24 * 60 * 60 * 1000;
const SECRET = "fixture";

test("the attempt limiter counts per key in a sliding window and stays bounded", () => {
  let clock = 0;
  const limiter = createAttemptLimiter({ limit: 2, windowMs: 1000, now: () => clock, maxKeys: 2 });
  assert.equal(limiter.check("a"), true);
  assert.equal(limiter.check("a"), true);
  assert.equal(limiter.check("a"), false);
  assert.equal(limiter.check("b"), true);
  clock = 999;
  assert.equal(limiter.check("a"), false);
  clock = 1000;
  assert.equal(limiter.check("a"), true);
  assert.equal(limiter.check("c"), true);
  assert.equal(limiter.check("c"), true);
  assert.equal(limiter.check("c"), false);
});

test("a refunded attempt does not count toward the limit", () => {
  const limiter = createAttemptLimiter({ limit: 2, windowMs: 1000, now: () => 0 });
  for (let index = 0; index < 5; index++) {
    assert.equal(limiter.check("a"), true);
    limiter.refund("a");
  }
  assert.equal(limiter.check("a"), true);
  assert.equal(limiter.check("a"), true);
  assert.equal(limiter.check("a"), false);
  limiter.refund("unknown");
  assert.equal(limiter.check("unknown"), true);
});

describe("buyer reviews on Strapi 5", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let f;

  before(async () => {
    app = await startStrapi({
      name: "review_create",
      listen: true,
      env: { STOREFRONT_REVALIDATE_SECRET: SECRET },
    });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
  });
  after(() => app?.stop());

  const reviews = () => f.db(strapi.db.metadata.get(REVIEW_UID).tableName);

  const placeOrder = (
    product,
    { phone = "+380 96 000 13 85", status = DONE, createdAt = new Date(), items, originalItems } = {}
  ) =>
    f.insertOrder({
      name: "Client",
      phone_number: phone,
      status,
      created_at: createdAt,
      order: items ?? [{ odId: product.odId, compositeId: product.compositeId, name: product.name, quantity: 1 }],
      ...(originalItems && { original_items: JSON.stringify(originalItems) }),
    });

  const form = (product, overrides = {}) => ({
    odId: product.odId,
    firstName: "Іван",
    lastName: "Петренко",
    phone: PHONE,
    rating: 5,
    text: "Добрий товар",
    ...overrides,
  });

  const submit = (product, overrides = {}, options = {}) =>
    createReview(strapi, form(product, overrides), { limiter: createAttemptLimiter(), ...options });

  const ratingCounts = async (product) =>
    (await f.products().where("document_id", product.documentId).select("rating_count")).map((row) =>
      Number(row.rating_count)
    );

  const answerWithin = (promise, ms = 3000) => {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  };

  const failRatingTransactions = (times) => {
    const original = strapi.db.transaction;
    let left = times;
    strapi.db.transaction = (...args) => {
      if (left === 0 || !new Error().stack.includes("recalculateProductRating")) return original.apply(strapi.db, args);
      left -= 1;
      return Promise.reject(new Error("connection reset"));
    };
    return () => (strapi.db.transaction = original);
  };

  const ratingErrors = (logs) =>
    logs.logged.map((args) => String(args[0])).filter((text) => text.includes("rating recalculation"));

  test("a buyer with a completed order reviews the product", async () => {
    const coal = await f.catalog.coal();
    const order = await placeOrder(coal);
    const notified = [];
    const result = await submit(coal, {}, { notify: async (review, product) => notified.push({ review, product }) });

    assert.equal(result.outcome, "created");
    assert.deepEqual(Object.keys(result.review).sort(), ["createdAt", "firstName", "id", "lastName", "rating", "text"]);
    assert.equal(result.review.rating, 5);
    assert.equal(result.review.text, "Добрий товар");
    const stored = await strapi.db.query(REVIEW_UID).findOne({ where: { id: result.review.id }, populate: ["order"] });
    assert.equal(stored.phone, PHONE);
    assert.equal(stored.productOdId, coal.odId);
    assert.equal(stored.dedupeKey, `${coal.odId}:${PHONE}`);
    assert.equal(stored.hidden, false);
    assert.equal(stored.order.id, order.id);
    assert.deepEqual(await ratingCounts(coal), [1, 1, 1, 1]);
    assert.equal(notified.length, 1);
    assert.equal(notified[0].review.id, stored.id);
    assert.equal(notified[0].review.phone, PHONE);
    assert.deepEqual(notified[0].product, { odId: coal.odId, compositeId: coal.compositeId, name: coal.name });
  });

  test("the review is answered with its rating counted while the notification is still pending", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const notified = [];
    let release;
    const pending = submit(coal, {}, {
      notify: (review, product) => {
        notified.push({ review, product });
        return new Promise((resolve) => (release = resolve));
      },
    });
    let result;
    try {
      result = await answerWithin(pending);
      assert.equal(result.outcome, "created");
      assert.deepEqual(await ratingCounts(coal), [1, 1, 1, 1]);
      assert.equal(notified.length, 1);
      assert.equal(String(notified[0].review.id), result.review.id);
      assert.equal(notified[0].review.phone, PHONE);
      assert.deepEqual(notified[0].product, { odId: coal.odId, compositeId: coal.compositeId, name: coal.name });

      let finished = false;
      result.notification.then(() => (finished = true));
      await new Promise((done) => setImmediate(done));
      assert.equal(finished, false);
    } finally {
      release?.();
    }
    await result.notification;
    assert.equal(notified.length, 1);
  });

  test("a notification that fails after the answer is logged once and rejects nothing", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const logs = captureErrorLogs(strapi);
    let fail;
    try {
      const result = await answerWithin(
        submit(coal, {}, { notify: () => new Promise((_, reject) => (fail = reject)) })
      );
      assert.equal(result.outcome, "created");
      assert.deepEqual(logs.logged, []);
      fail(new Error("telegram timed out"));
      assert.equal(await result.notification, undefined);
    } finally {
      fail?.(new Error("telegram timed out"));
      logs.restore();
    }
    const failures = logs.logged.map((args) => String(args[0])).filter((text) => text.includes("telegram timed out"));
    assert.equal(failures.length, 1, JSON.stringify(logs.logged));
    assert.match(failures[0], /notification failed/);
    assert.ok(logs.logged.every((args) => !String(args[0]).includes(PHONE)));
  });

  test("a rating recalculation that fails once is retried before the answer", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const logs = captureErrorLogs(strapi);
    const restore = failRatingTransactions(1);
    let result;
    try {
      result = await submit(coal);
    } finally {
      restore();
      logs.restore();
    }
    assert.equal(result.outcome, "created");
    assert.deepEqual(await ratingCounts(coal), [1, 1, 1, 1]);
    assert.deepEqual(ratingErrors(logs), []);
  });

  test("a rating recalculation that fails twice is logged once and the review is still created", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const logs = captureErrorLogs(strapi);
    const restore = failRatingTransactions(2);
    let result;
    try {
      result = await submit(coal);
    } finally {
      restore();
      logs.restore();
    }
    assert.equal(result.outcome, "created");
    assert.equal(Number((await reviews().where("id", result.review.id).count({ count: "*" }))[0].count), 1);
    assert.deepEqual(await ratingCounts(coal), [0, 0, 0, 0]);
    const errors = ratingErrors(logs);
    assert.equal(errors.length, 1, JSON.stringify(logs.logged));
    assert.match(errors[0], /connection reset/);
    assert.ok(logs.logged.every((args) => !String(args[0]).includes(PHONE)));
  });

  test("the phone is matched by digits, however the order stored it", async () => {
    const pairs = [
      ["+380 96 000 13 85", "0960001385"],
      ["0960001385", "80960001385"],
      ["380960001385", "+380 96 000 13 85"],
    ];
    for (const [stored, typed] of pairs) {
      const coal = await f.catalog.coal();
      await placeOrder(coal, { phone: stored });
      const input = parseReviewInput(form(coal, { phone: typed }));
      assert.equal(input.ok, true);
      const result = await createReview(strapi, input.value, { limiter: createAttemptLimiter() });
      assert.equal(result.outcome, "created", `${stored} / ${typed}`);
    }
  });

  test("a phone stored with trailing characters still matches", async () => {
    for (const stored of ["+380 96 000 13 85 ", "096 000 13 85 (Viber)", "+38(096)000-13-85"]) {
      const coal = await f.catalog.coal();
      await placeOrder(coal, { phone: stored });
      assert.equal((await submit(coal)).outcome, "created", JSON.stringify(stored));
    }
    const coal = await f.catalog.coal();
    await placeOrder(coal, { phone: "+380 96 000 13 85 (Viber)" });
    assert.deepEqual(await submit(coal, { phone: "380960001386" }), { outcome: "no-order" });
  });

  test("a new review republishes the pages of its product", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    await storefrontNotifierIdle(strapi);
    const before = await readCatalogState(strapi);

    assert.equal((await submit(coal)).outcome, "created");
    await storefrontNotifierIdle(strapi);
    const after = await readCatalogState(strapi);

    assert.ok(after.revision > before.revision);
    assert.deepEqual(after.all, before.all);
    for (const key of [`c:${coal.compositeId}`, `n:${coal.odId}`]) {
      assert.ok(after.scopes[key]?.[0] > before.revision, key);
    }
  });

  test("no order, another product, or a cancelled order give no right to review", async () => {
    const bought = await f.catalog.coal();
    const other = await f.catalog.coal();
    const cancelled = await f.catalog.coal();
    await placeOrder(bought, { phone: "+380 50 111 22 33" });
    await placeOrder(cancelled, { phone: "+380 50 111 22 33", status: CANCELLED });

    assert.deepEqual(await submit(bought, { phone: "380501112244" }), { outcome: "no-order" });
    assert.deepEqual(await submit(other, { phone: "380501112233" }), { outcome: "no-order" });
    assert.deepEqual(await submit(cancelled, { phone: "380501112233" }), { outcome: "no-order" });
    assert.equal(Number((await reviews().where("phone", "380501112233").count({ count: "*" }))[0].count), 0);
  });

  test("a new order counts only once it is completed", async () => {
    const coal = await f.catalog.coal();
    const order = await placeOrder(coal, { status: SHIPPED });
    assert.deepEqual(await submit(coal), { outcome: "no-order" });
    await f.orders().where("id", order.id).update({ status: DONE });
    assert.equal((await submit(coal)).outcome, "created");
  });

  test("an order from before statuses were tracked counts unless cancelled", async () => {
    const earlier = new Date(STATUS_TRACKED_FROM.getTime() - 1000);
    const open = await f.catalog.coal();
    const cancelled = await f.catalog.coal();
    const onTheLine = await f.catalog.coal();
    await placeOrder(open, { status: PROCESSING, createdAt: earlier });
    await placeOrder(cancelled, { status: CANCELLED, createdAt: earlier });
    await placeOrder(onTheLine, { status: PROCESSING, createdAt: new Date(STATUS_TRACKED_FROM) });

    assert.equal((await submit(open)).outcome, "created");
    assert.deepEqual(await submit(cancelled), { outcome: "no-order" });
    assert.deepEqual(await submit(onTheLine), { outcome: "no-order" });
  });

  test("a position the manager removed gives no right to review", async () => {
    const removed = await f.catalog.coal();
    const kept = await f.catalog.coal();
    const zero = await f.catalog.coal();
    const line = (product, quantity = 1) => ({ odId: product.odId, compositeId: product.compositeId, quantity });
    await placeOrder(removed, {
      items: [line(kept)],
      originalItems: [line(removed), line(kept)],
    });
    await placeOrder(zero, { items: [line(zero, 0)] });

    assert.deepEqual(await submit(removed), { outcome: "no-order" });
    assert.deepEqual(await submit(zero), { outcome: "no-order" });
    assert.equal((await submit(kept)).outcome, "created");
  });

  test("one review per product and phone, also after it was hidden", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const first = await submit(coal);
    assert.equal(first.outcome, "created");
    assert.deepEqual(await submit(coal, { rating: 1 }), { outcome: "duplicate" });
    await reviews().where("id", first.review.id).update({ hidden: true });
    assert.deepEqual(await submit(coal, { rating: 1 }), { outcome: "duplicate" });
    assert.equal(Number((await reviews().where("product_od_id", coal.odId).count({ count: "*" }))[0].count), 1);
  });

  test("two identical requests at once leave one review", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const limiter = createAttemptLimiter();
    const outcomes = await Promise.all([
      createReview(strapi, form(coal), { limiter }),
      createReview(strapi, form(coal), { limiter }),
    ]);
    assert.deepEqual(outcomes.map((result) => result.outcome).sort(), ["created", "duplicate"]);
    assert.equal(Number((await reviews().where("product_od_id", coal.odId).count({ count: "*" }))[0].count), 1);
    assert.deepEqual(await ratingCounts(coal), [1, 1, 1, 1]);
  });

  test("a review written between the check and the insert turns the insert into a duplicate", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const unsubscribe = strapi.db.lifecycles.subscribe({
      models: [REVIEW_UID],
      async beforeCreate(event) {
        if (event.params.data.firstName !== "Іван") return;
        await reviews().insert({
          document_id: `race${coal.odId}`,
          product_od_id: coal.odId,
          rating: 3,
          first_name: "Інший",
          last_name: "Запит",
          phone: PHONE,
          dedupe_key: event.params.data.dedupeKey,
          hidden: false,
          created_at: new Date(),
          updated_at: new Date(),
        });
      },
    });
    try {
      assert.deepEqual(await submit(coal), { outcome: "duplicate" });
    } finally {
      unsubscribe();
    }
    const rows = await reviews().where("product_od_id", coal.odId).select("first_name");
    assert.deepEqual(rows.map((row) => row.first_name), ["Інший"]);
  });

  test("a review whose read-back fails after the insert is still created", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const query = strapi.db.query;
    let failed = false;
    strapi.db.query = function (uid) {
      const repository = query.call(this, uid);
      if (uid !== REVIEW_UID || failed) return repository;
      return {
        ...repository,
        create: async (params) => {
          failed = true;
          await repository.create(params);
          throw new Error("connection reset after the insert");
        },
      };
    };
    const notified = [];
    let result;
    try {
      result = await submit(coal, {}, { notify: async (review) => notified.push(review) });
    } finally {
      strapi.db.query = query;
    }
    assert.equal(failed, true);
    assert.equal(result.outcome, "created");
    const rows = await reviews().where("product_od_id", coal.odId).select("id");
    assert.deepEqual(rows.map((row) => String(row.id)), [result.review.id]);
    assert.equal(result.review.rating, 5);
    assert.deepEqual(await ratingCounts(coal), [1, 1, 1, 1]);
    await result.notification;
    assert.equal(notified.length, 1);
    assert.equal(String(notified[0].id), result.review.id);
  });

  test("an unknown or unpublished product is refused before anything is counted", async () => {
    const draft = await f.createProduct({ name: "Draft", publish: false });
    await placeOrder(draft);
    let clock = 0;
    const limiter = createAttemptLimiter({ limit: 1, now: () => clock });
    assert.deepEqual(await submit({ odId: 999_999_999 }, {}, { limiter }), { outcome: "product-not-found" });
    assert.deepEqual(await submit(draft, {}, { limiter }), { outcome: "product-not-found" });
    assert.equal(limiter.check(PHONE), true);
  });

  test("the sixth attempt for a phone in a day is refused, and the limit lifts a day later", async () => {
    const coal = await f.catalog.coal();
    let clock = Date.parse("2027-01-01T00:00:00.000Z");
    const limiter = createAttemptLimiter({ now: () => clock });
    const attempt = () => submit(coal, { phone: "380671112233" }, { limiter });
    for (let index = 0; index < 5; index++) assert.deepEqual(await attempt(), { outcome: "no-order" });
    assert.deepEqual(await attempt(), { outcome: "too-many" });
    assert.deepEqual(await submit(coal, { phone: "380671112234" }, { limiter }), { outcome: "no-order" });
    clock += DAY_MS - 1;
    assert.deepEqual(await attempt(), { outcome: "too-many" });
    clock += 1;
    assert.deepEqual(await attempt(), { outcome: "no-order" });
  });

  test("successful reviews do not use up the attempts of a phone", async () => {
    const limiter = createAttemptLimiter({ now: () => Date.parse("2027-01-02T00:00:00.000Z") });
    const phone = "380671112299";
    for (let index = 0; index < 6; index++) {
      const coal = await f.catalog.coal();
      await placeOrder(coal, { phone });
      assert.equal((await submit(coal, { phone }, { limiter })).outcome, "created", `review ${index + 1}`);
    }
    const stranger = await f.catalog.coal();
    for (let index = 0; index < 5; index++) assert.deepEqual(await submit(stranger, { phone }, { limiter }), { outcome: "no-order" });
    assert.deepEqual(await submit(stranger, { phone }, { limiter }), { outcome: "too-many" });
  });

  test("a failed notification keeps the review", async () => {
    const coal = await f.catalog.coal();
    await placeOrder(coal);
    const logs = captureErrorLogs(strapi);
    let result;
    try {
      result = await submit(coal, {}, {
        notify: async () => {
          throw new Error("telegram is down");
        },
      });
      await result.notification;
    } finally {
      logs.restore();
    }
    assert.equal(result.outcome, "created");
    assert.equal(Number((await reviews().where("id", result.review.id).count({ count: "*" }))[0].count), 1);
    assert.deepEqual(await ratingCounts(coal), [1, 1, 1, 1]);
    assert.ok(logs.logged.some((args) => String(args[0]).includes("telegram is down")), JSON.stringify(logs.logged));
    assert.ok(logs.logged.every((args) => !String(args[0]).includes(PHONE)));
  });

  describe("the storefront route", () => {
    const post = (body, authorization = `Bearer ${SECRET}`) =>
      fetch(`${app.url}/api/storefront/reviews`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(authorization && { authorization }),
        },
        body: JSON.stringify(body),
      }).then(async (response) => ({
        status: response.status,
        cacheControl: response.headers.get("cache-control"),
        text: await response.text(),
      }));

    test("the route answers only to the storefront and never returns the phone", async () => {
      const coal = await f.catalog.coal();
      await placeOrder(coal);
      const body = form(coal, { phone: "+380 96 000 13 85" });

      const anonymous = await post(body, null);
      assert.equal(anonymous.status, 401);
      assert.deepEqual(JSON.parse(anonymous.text), { error: "UNAUTHORIZED" });
      assert.equal((await post(body, "Bearer wrong")).status, 401);

      const created = await post(body);
      assert.equal(created.status, 201, created.text);
      assert.equal(created.cacheControl, "no-store");
      assert.deepEqual(Object.keys(JSON.parse(created.text)), ["review"]);
      const { review } = JSON.parse(created.text);
      assert.deepEqual(Object.keys(review).sort(), ["createdAt", "firstName", "id", "lastName", "rating", "text"]);
      assert.equal(typeof review.id, "string");
      assert.match(review.id, /^\d+$/);
      for (const secret of ["phone", "dedupeKey", "order", "groupMessageId", "groupChatId", "messageText", PHONE, "96 000 13 85"]) {
        assert.equal(created.text.includes(secret), false, secret);
      }

      const invalid = await post({ ...body, rating: 0, firstName: "" });
      assert.equal(invalid.status, 400);
      assert.deepEqual(JSON.parse(invalid.text), { error: "INVALID", fields: ["firstName", "rating"] });
      const notAnObject = await post([1]);
      assert.equal(notAnObject.status, 400);
      assert.equal(JSON.parse(notAnObject.text).error, "INVALID");
    });

    test("the route posts the review to the reviews topic without waiting for Telegram", async () => {
      const coal = await f.catalog.coal();
      await placeOrder(coal, { phone: "+380 67 123 45 67" });
      const calls = [];
      let deliver;
      const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({
        data: { telegramChatId: "-1001000000003", reviewsThreadId: 31 },
      });
      strapi.config.set("supplier-watch.telegramBotToken", "123:review-token");
      const realFetch = globalThis.fetch;
      globalThis.fetch = (url, init) => {
        if (!String(url).startsWith("https://api.telegram.org/")) return realFetch(url, init);
        calls.push({ method: String(url).split("/").at(-1), params: JSON.parse(init.body) });
        return new Promise((resolve) => (deliver = resolve));
      };
      try {
        const created = await post(form(coal, { phone: "+380 67 123 45 67" }));
        assert.equal(created.status, 201, created.text);
        const { review } = JSON.parse(created.text);
        for (let tries = 0; calls.length === 0 && tries < 100; tries++) await new Promise((done) => setTimeout(done, 10));
        assert.deepEqual(calls.map((call) => call.method), ["sendMessage"]);
        assert.equal(calls[0].params.chat_id, "-1001000000003");
        assert.equal(calls[0].params.message_thread_id, 31);
        assert.match(calls[0].params.text, /Телефон: \+380 67 123 45 67/);

        deliver({ ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 4242 } }) });
        let stored;
        for (let tries = 0; tries < 100; tries++) {
          stored = await strapi.db.query(REVIEW_UID).findOne({ where: { id: review.id } });
          if (stored.groupMessageId !== null) break;
          await new Promise((done) => setTimeout(done, 10));
        }
        assert.equal(Number(stored.groupMessageId), 4242);
        assert.equal(stored.groupChatId, "-1001000000003");
      } finally {
        globalThis.fetch = realFetch;
        strapi.config.set("supplier-watch.telegramBotToken", "");
        await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).delete({ documentId: settings.documentId });
      }
    });

    test("each outcome has its own answer", async () => {
      const coal = await f.catalog.coal();
      await placeOrder(coal, { phone: "+380 63 444 55 66" });
      const body = form(coal, { phone: "+380 63 444 55 66" });

      const expect = async (payload, status, error) => {
        const answer = await post(payload);
        assert.equal(answer.status, status, answer.text);
        assert.deepEqual(JSON.parse(answer.text), { error });
        assert.equal(answer.cacheControl, "no-store");
      };

      await expect({ ...body, odId: 999_999_998 }, 404, "PRODUCT_NOT_FOUND");
      assert.equal((await post(body)).status, 201);
      await expect(body, 409, "DUPLICATE");
      const stranger = { ...body, phone: "+380 63 444 55 77" };
      for (let index = 0; index < 5; index++) await expect(stranger, 403, "NO_ORDER");
      await expect(stranger, 429, "TOO_MANY");

      const configured = strapi.config.get("storefront.revalidateSecret");
      strapi.config.set("storefront.revalidateSecret", "");
      try {
        const unconfigured = await post(body);
        assert.equal(unconfigured.status, 503);
        assert.deepEqual(JSON.parse(unconfigured.text), { error: "NOT_CONFIGURED" });
      } finally {
        strapi.config.set("storefront.revalidateSecret", configured);
      }
    });
  });
});
