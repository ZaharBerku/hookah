import { print } from "graphql";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";
import { inspect } from "node:util";

import { createFakeCms, refusedByTelegram } from "./helpers/fake-cms.mjs";
import { load, src } from "./helpers/load-ts.mjs";

const { placeOrder } = load(resolve(src, "lib/placeOrder.ts"));
const { sweepUnnotifiedOrders } = load(resolve(src, "lib/orderNotifier.ts"));
const { buildOrderMessages } = load(resolve(src, "lib/orderMessage.ts"));
const HEADER = "🔄 В обробці";

const buildOrderMessage = (input) => {
  const [message, ...rest] = buildOrderMessages(input);
  assert.deepEqual(rest, []);
  return message;
};

const decodeEntities = (value) =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

const parseTelegramHtml = (html) => {
  const tags = html.match(/<[^>]*>/g) ?? [];
  for (const tag of tags) {
    assert.match(tag, /^<(\/?b|a href="[^"<>]*")>$|^<\/a>$/, tag);
  }
  return { tags, text: decodeEntities(html.replace(/<[^>]*>/g, "")) };
};

const request = (overrides = {}) => ({
  name: "Ivan",
  lastName: "Petrenko",
  city: "Kyiv",
  phone: "+380 67 123 45 67",
  warehouses: "Branch 1",
  locale: "uk",
  idempotencyKey: "key-1234567890",
  items: [{ compositeId: "10-bamboo", quantity: 2 }],
  ...overrides
});

const products = [
  {
    id: "1",
    attributes: {
      compositeId: "10-bamboo",
      odId: 10,
      name: "Bamboo",
      numberOf: 5
    }
  },
  {
    id: "2",
    attributes: { compositeId: "20-coal", odId: 20, name: "Coal", numberOf: 2 }
  }
];

const legacyProduct = {
  id: "3",
  attributes: {
    compositeId: "30-legacy",
    odId: null,
    name: "Legacy",
    numberOf: 4
  }
};

const hashOf = (entries, overrides = {}) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        items: entries,
        name: "Ivan",
        lastName: "Petrenko",
        city: "Kyiv",
        phone: "+380 67 123 45 67",
        warehouses: "Branch 1",
        promocode: null,
        ...overrides
      })
    )
    .digest("hex");
const bambooHash = hashOf([["10-bamboo", 2]]);

const storedOrder = (overrides = {}) => ({
  data: {
    createOrder: {
      data: {
        id: "7",
        attributes: {
          documentId: "doc7",
          name: "Ivan",
          lastName: "Petrenko",
          phoneNumber: "+380 67 123 45 67",
          address: "Kyiv",
          department: "Branch 1",
          promocode: null,
          promocodeDiscount: 0,
          requestHash: bambooHash,
          stockReserved: true,
          notifiedAt: null,
          order: [
            {
              id: 41,
              compositeId: "10-bamboo",
              odId: 10,
              name: "Bamboo",
              price: 300,
              discount: 10,
              quantity: 2,
              category: "tobacco",
              numberOf: 3
            }
          ],
          ...overrides
        }
      }
    }
  }
});

const bambooReceipt = {
  transaction_id: "7",
  currency: "UAH",
  value: 540,
  items: [
    {
      item_id: "10-bamboo",
      item_name: "Bamboo",
      item_category: "tobacco",
      price: 270,
      quantity: 2
    }
  ]
};
const accepted = (notified, receipt = bambooReceipt) => ({
  ok: true,
  notified,
  ...(receipt && { receipt })
});

const BUSY = { notified: false, delivery: { state: "busy" } };
const ALREADY_NOTIFIED = { notified: true, delivery: { state: "none" } };

let calls;
let messages;
let cms;
let claimResponse;
let unnotifiedResponse;
let createResponse;
let catalogue;
let lookupResponse;

const registered = () => cms.registered.map(({ orderId }) => orderId);

const deps = (extra = {}, delivery = {}) => ({
  graphql: async (query, variables) => {
    const text = print(query);
    calls.push({ text, variables });
    if (text.includes("GetOrderByKey")) {
      return typeof lookupResponse === "function"
        ? lookupResponse()
        : lookupResponse;
    }
    if (text.includes("GetUnnotifiedOrders")) {
      return typeof unnotifiedResponse === "function"
        ? unnotifiedResponse(variables)
        : unnotifiedResponse;
    }
    if (text.includes("GetOrderProducts")) {
      const wanted = new Set(variables.compositeIds);
      return {
        data: {
          products: {
            data: catalogue[variables.locale].filter(({ attributes }) =>
              wanted.has(attributes.compositeId)
            )
          }
        }
      };
    }
    return typeof createResponse === "function"
      ? createResponse(variables)
      : createResponse;
  },
  delivery: {
    claimNotification: async (orderId, claim) =>
      claimResponse?.(orderId) ?? cms.claim(orderId, claim),
    sendPart: async (text) => 500 + messages.push(text),
    recordPart: cms.record,
    callMs: 1,
    timeLeft: () => 60_000,
    ...delivery
  },
  now: () => new Date("2026-01-02T03:04:05.000Z"),
  ...extra
});

const created = () => calls.filter(({ text }) => text.includes("CreateOrder"));
const noOrderFound = { data: { orders: { data: [] } } };

beforeEach(() => {
  calls = [];
  messages = [];
  cms = createFakeCms();
  claimResponse = undefined;
  unnotifiedResponse = unnotified();
  createResponse = storedOrder();
  catalogue = {
    uk: [...products, legacyProduct],
    ru: [...products, legacyProduct]
  };
  lookupResponse = noOrderFound;
});

test("creates the order from database ids and notifies from the stored order", async () => {
  const result = await placeOrder(
    request({
      items: [
        { compositeId: "10-bamboo", quantity: 2, price: 1, name: "Fake" }
      ],
      amount: 1,
      amountWithDiscount: 1
    }),
    deps()
  );
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.equal(created().length, 1);
  assert.deepEqual(created()[0].variables.data, {
    name: "Ivan",
    lastName: "Petrenko",
    phoneNumber: "+380 67 123 45 67",
    address: "Kyiv",
    department: "Branch 1",
    deliveryType: "warehouse",
    order: [{ compositeId: "10-bamboo", odId: 10, quantity: 2 }],
    promocode: null,
    idempotencyKey: "key-1234567890",
    requestHash: bambooHash,
    publishedAt: "2026-01-02T03:04:05.000Z"
  });
  assert.equal(messages.length, 1);
  assert.deepEqual(registered(), ["7"]);
  assert.match(
    messages[0],
    /^🔄 В обробці\n\s+№ 7\n\s+🔔 <b>Нове замовлення<\/b>/
  );
  assert.match(messages[0], /<b>Назва:<\/b> Bamboo/);
  assert.match(messages[0], /<b>Ціна:<\/b> {2}300грн/);
  assert.match(messages[0], /<b>Знижка:<\/b> 10%/);
  assert.match(messages[0], /Загальна сума:<\/b> 600 грн/);
  assert.match(messages[0], /Загальна сума зі знижкою:<\/b> 540 грн/);
  assert.doesNotMatch(messages[0], /Fake/);
});

test("duplicate cart lines are merged before ordering", async () => {
  await placeOrder(
    request({
      items: [
        { compositeId: "10-bamboo", quantity: 1 },
        { compositeId: "10-bamboo", quantity: 2 }
      ]
    }),
    deps()
  );
  assert.deepEqual(created()[0].variables.data.order, [
    { compositeId: "10-bamboo", odId: 10, quantity: 3 }
  ]);
});

test("the promocode name is forwarded and its stored discount is reported", async () => {
  createResponse = storedOrder({ promocode: "SALE", promocodeDiscount: 20 });
  await placeOrder(request({ promocode: "SALE" }), deps());
  assert.equal(created()[0].variables.data.promocode, "SALE");
  assert.match(messages[0], /<b>Промокод:<\/b> SALE/);
  assert.match(messages[0], /<b>Знижка промокода:<\/b> 20%/);
});

test("insufficient stock reports the products and sends nothing", async () => {
  createResponse = {
    errors: [
      {
        message: "Not enough stock for: Bamboo",
        extensions: {
          error: {
            details: {
              code: "OUT_OF_STOCK",
              items: [
                {
                  compositeId: "10-bamboo",
                  odId: 10,
                  name: "Bamboo",
                  requested: 2,
                  available: 1
                }
              ]
            }
          }
        }
      }
    ]
  };
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result, {
    status: 409,
    body: {
      error: "OUT_OF_STOCK",
      items: [{ compositeId: "10-bamboo", name: "Bamboo", available: 1 }]
    }
  });
  assert.deepEqual(messages, []);
});

test("products missing from the catalogue block the order before it is created", async () => {
  const result = await placeOrder(
    request({
      items: [
        { compositeId: "10-bamboo", quantity: 1 },
        { compositeId: "99-gone", quantity: 1 }
      ]
    }),
    deps()
  );
  assert.equal(result.status, 409);
  assert.deepEqual(result.body.items, [
    { compositeId: "99-gone", name: null, available: 0, missing: true }
  ]);
  assert.equal(created().length, 0);
  assert.deepEqual(messages, []);
});

test("missing and short products are reported together before anything is created", async () => {
  const result = await placeOrder(
    request({
      items: [
        { compositeId: "20-coal", quantity: 3 },
        { compositeId: "99-gone", quantity: 1 },
        { compositeId: "10-bamboo", quantity: 1 }
      ]
    }),
    deps()
  );
  assert.deepEqual(result, {
    status: 409,
    body: {
      error: "OUT_OF_STOCK",
      items: [
        { compositeId: "20-coal", name: "Coal", available: 2 },
        { compositeId: "99-gone", name: null, available: 0, missing: true }
      ]
    }
  });
  assert.equal(created().length, 0);
  assert.deepEqual(messages, []);
});

test("a product that disappears before Strapi creates the order keeps its missing flag", async () => {
  createResponse = {
    errors: [
      {
        message: "Not enough stock for: Coal, 10-bamboo",
        extensions: {
          error: {
            details: {
              code: "OUT_OF_STOCK",
              items: [
                {
                  compositeId: "20-coal",
                  odId: 20,
                  name: "Coal",
                  requested: 3,
                  available: 2
                },
                {
                  compositeId: "10-bamboo",
                  odId: null,
                  name: null,
                  requested: 1,
                  available: 0,
                  missing: true
                }
              ]
            }
          }
        }
      }
    ]
  };
  const result = await placeOrder(
    request({
      items: [
        { compositeId: "20-coal", quantity: 3 },
        { compositeId: "10-bamboo", quantity: 1 }
      ]
    }),
    deps()
  );
  assert.deepEqual(result.body.items, [
    { compositeId: "20-coal", name: "Coal", available: 2 },
    { compositeId: "10-bamboo", name: "Bamboo", available: 0, missing: true }
  ]);
});

test("a reservation that gave up on busy stock asks to retry and keeps the key", async () => {
  const { shouldKeepIdempotencyKey } = load(
    resolve(src, "utils/helpers/shouldKeepIdempotencyKey.ts")
  );
  createResponse = {
    errors: [
      {
        message: "The order or its products are being changed",
        extensions: { error: { details: { code: "STOCK_BUSY" } } }
      }
    ]
  };
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result, { status: 503, body: { error: "STOCK_BUSY" } });
  assert.equal(
    calls.filter(({ text }) => text.includes("GetOrderByKey")).length,
    1
  );
  assert.deepEqual(messages, []);
  assert.equal(
    shouldKeepIdempotencyKey(result.status, result.body.error),
    true
  );
});

test("an order above the phone limit answers 429 with the wait, sends nothing and frees the address slot", async () => {
  const { shouldKeepIdempotencyKey } = load(
    resolve(src, "utils/helpers/shouldKeepIdempotencyKey.ts")
  );
  const limitedFor = (retryAfterSeconds) => ({
    errors: [
      {
        message: "Too many orders for this phone number",
        extensions: {
          error: { details: { code: "ORDER_LIMIT", retryAfterSeconds } }
        }
      }
    ]
  });
  const { state, rateLimit } = limiter();
  createResponse = limitedFor(1500);
  const result = await placeOrder(request(), deps({ rateLimit }));
  assert.deepEqual(result, {
    status: 429,
    body: { error: "ORDER_LIMIT", retryAfterSeconds: 1500 },
    headers: { "Retry-After": "1500" }
  });
  assert.deepEqual(state, { acquired: 1, released: 1 });
  assert.equal(
    calls.filter(({ text }) => text.includes("GetOrderByKey")).length,
    1
  );
  assert.deepEqual(messages, []);
  assert.equal(
    shouldKeepIdempotencyKey(result.status, result.body.error),
    true
  );
  createResponse = limitedFor(undefined);
  assert.equal(
    (await placeOrder(request(), deps())).body.retryAfterSeconds,
    3600
  );
});

test("a rejected promocode maps to a clear error and sends nothing", async () => {
  createResponse = {
    errors: [
      {
        message: "Promocode is not valid",
        extensions: { error: { details: { code: "PROMOCODE_INVALID" } } }
      }
    ]
  };
  const result = await placeOrder(request({ promocode: "OLD" }), deps());
  assert.deepEqual(result, {
    status: 422,
    body: { error: "PROMOCODE_INVALID" }
  });
  assert.deepEqual(messages, []);
});

test("malformed requests never reach Strapi or Telegram", async () => {
  const invalid = [
    null,
    "x",
    request({ items: [] }),
    request({ items: [{ compositeId: "10-bamboo", quantity: 0 }] }),
    request({ items: [{ compositeId: "10-bamboo", quantity: 1.5 }] }),
    request({ items: [{ compositeId: "", quantity: 1 }] }),
    request({ phone: "123" }),
    request({ phone: "+380 09 963 49 65" }),
    request({ name: "   " }),
    request({ locale: "en" }),
    request({ items: undefined }),
    request({ idempotencyKey: undefined }),
    request({ idempotencyKey: "short" }),
    request({ idempotencyKey: "not valid because of spaces" })
  ];
  for (const input of invalid) {
    const result = await placeOrder(input, deps());
    assert.equal(result.status, 400);
    assert.equal(result.body.error, "INVALID_ORDER");
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(messages, []);
});

test("an unreachable or erroring Strapi sends nothing", async () => {
  const down = await placeOrder(
    request(),
    deps({
      graphql: async () => {
        throw new Error("offline");
      }
    })
  );
  assert.deepEqual(down, { status: 502, body: { error: "UPSTREAM_ERROR" } });

  createResponse = { errors: [{ message: "Forbidden" }] };
  const forbidden = await placeOrder(request(), deps());
  assert.deepEqual(forbidden, {
    status: 502,
    body: { error: "UPSTREAM_ERROR" }
  });
  assert.deepEqual(messages, []);
});

test("a Telegram failure does not fail an order that was recorded", async (t) => {
  t.mock.method(console, "error", () => {});
  const result = await placeOrder(
    request(),
    deps(
      {},
      {
        sendPart: async () => {
          throw refusedByTelegram();
        }
      }
    )
  );
  assert.deepEqual(result, {
    status: 200,
    body: accepted(false)
  });
  assert.match(
    console.error.mock.calls[0].arguments[0],
    /Order 7: part 1 was not sent/
  );
  assert.deepEqual(registered(), []);
});

test("the message keeps the layout the owner receives", () => {
  const message = buildOrderMessage({
    firstName: "Ivan",
    lastName: "Petrenko",
    city: "Kyiv",
    phone: "+380 67 123 45 67",
    warehouse: "Branch 1",
    items: [{ name: "Bamboo", price: 300, discount: 10, quantity: 2 }]
  });
  assert.equal(
    message,
    `🔄 В обробці
    🔔 <b>Нове замовлення</b>

    👤 <b>Ім'я:</b> Ivan Petrenko
    🏙️ <b>Місто:</b> Kyiv
    📞 <b>Телефон:</b> +380 67 123 45 67
    🏢 <b>Відділення:</b> Branch 1
    ----------------------
    🛒 <b>Замовлення:</b>
        ----------------------
            1️⃣ <b>Назва:</b> Bamboo
                 <b>Кількість:</b> 2
                 <b>Ціна:</b>  300грн
                 <b>Знижка:</b> 10%
                ----------------------
      ----------------------
      <b>Промокод:</b> Відсутній
      <b>Знижка промокода:</b> 0%
      💵 <b>Загальна сума:</b> 600 грн
      💵 <b>Загальна сума зі знижкою:</b> 540 грн
    `
  );
});

test("the order number is the only addition to the owner message", () => {
  const input = {
    firstName: "Ivan",
    lastName: "Petrenko",
    city: "Kyiv",
    phone: "+380 67 123 45 67",
    warehouse: "Branch 1",
    items: [{ name: "Bamboo", price: 300, discount: 10, quantity: 2 }]
  };
  const plain = buildOrderMessage(input);
  const numbered = buildOrderMessage({ ...input, orderId: "123" });
  assert.equal(numbered, plain.replace("\n    🔔", "\n    № 123\n    🔔"));
  assert.ok(numbered.startsWith("🔄 В обробці\n    № 123\n    🔔"));
});

test("part 1 starts with the status header and nothing before it", () => {
  const parts = buildOrderMessages(orderInput(manyItems(20, 120)));
  assert.ok(parts.length > 1);
  assert.equal(parts[0].split("\n")[0], HEADER);
  assert.ok(parts[0].startsWith(`${HEADER}\n`));
  for (const part of parts.slice(1)) assert.ok(!part.includes(HEADER));
});

test("customer text is escaped with HTML entities only for ampersand and angle brackets", () => {
  const message = buildOrderMessage({
    firstName: '<b>Tom & "Jerry"</b>',
    lastName: "O'Neil-(x)_*~",
    city: "Kyiv",
    phone: "+380 67 123 45 67",
    warehouse: "Branch 1",
    items: [{ name: "Bamboo", price: 300, discount: 10, quantity: 2 }]
  });
  assert.ok(
    message.includes('&lt;b&gt;Tom &amp; "Jerry"&lt;/b&gt; O\'Neil-(x)_*~')
  );
  assert.doesNotMatch(message, /&#/);
  assert.doesNotMatch(message.replace(/<\/?b>/g, ""), /<|>/);
});

test("the post has no Markdown markup", () => {
  const message = buildOrderMessage(orderInput(manyItems(2, 10)));
  assert.doesNotMatch(message, /\*/);
  assert.doesNotMatch(message, /&#/);
});

test("the admin link ends the last part only", () => {
  const url = "https://admin.example.test/order?id=7&tab=a";
  const link = `<a href="https://admin.example.test/order?id=7&amp;tab=a">Відкрити в адмінці</a>`;
  const parts = buildOrderMessages({
    ...orderInput(manyItems(20, 120)),
    adminUrl: url
  });
  assert.ok(parts.length > 1);
  parts.forEach((part, index) => {
    const lines = part.split("\n");
    if (index === parts.length - 1) {
      assert.equal(lines[lines.length - 1], link);
      assert.equal(part.split("<a ").length, 2);
    } else {
      assert.ok(!part.includes("<a "));
    }
  });
  const single = buildOrderMessages({
    ...orderInput(manyItems(1, 10)),
    adminUrl: url
  });
  assert.equal(single.length, 1);
  assert.ok(single[0].endsWith(`\n${link}`));
});

test("the admin link escapes quotes and ampersands of the address", () => {
  const [message] = buildOrderMessages({
    ...orderInput(manyItems(1, 10)),
    adminUrl: 'https://a.test/x?a=1&b="2"'
  });
  assert.ok(
    message.endsWith(
      '<a href="https://a.test/x?a=1&amp;b=&quot;2&quot;">Відкрити в адмінці</a>'
    )
  );
});

test("the admin link and the date line are reserved in the part size", () => {
  const url = `https://admin.example.test/${"a".repeat(200)}`;
  for (let count = 1; count <= 20; count += 1) {
    for (let nameLength = 10; nameLength <= 255; nameLength += 15) {
      const parts = buildOrderMessages({
        ...orderInput(manyItems(count, nameLength)),
        adminUrl: url,
        createdAt: "2026-02-15T05:54:02.002Z"
      });
      parts.forEach((part, index) => {
        const limit = index === 0 ? 4096 - 120 + HEADER.length : 4096;
        assert.ok(part.length <= limit, `${count}x${nameLength} part ${index}`);
      });
    }
  }
});

test("the date line follows the order number and uses the Kyiv date", () => {
  const input = orderInput(manyItems(1, 10));
  const withDate = buildOrderMessage({
    ...input,
    createdAt: "2026-02-15T05:54:02.002Z"
  });
  assert.ok(
    withDate.includes("№ 123\n    📅 Замовлення від 15.02.2026\n    🔔"),
    withDate
  );
  assert.doesNotMatch(buildOrderMessage(input), /📅/);
  const lateUtc = buildOrderMessage({
    ...input,
    createdAt: "2026-02-14T22:30:00.000Z"
  });
  assert.ok(lateUtc.includes("📅 Замовлення від 15.02.2026"));
  const summer = buildOrderMessage({
    ...input,
    createdAt: "2026-07-01T21:30:00.000Z"
  });
  assert.ok(summer.includes("📅 Замовлення від 02.07.2026"));
});

test("an item without a discount shows 0%", () => {
  const message = buildOrderMessage({
    ...orderInput([{ name: "Bamboo", price: 300, quantity: 1 }])
  });
  assert.ok(message.includes("<b>Знижка:</b> 0%"));
  assert.doesNotMatch(message, /undefined|NaN/);
});

test("products without an odId are ordered by compositeId", async () => {
  await placeOrder(
    request({ items: [{ compositeId: "30-legacy", quantity: 1 }] }),
    deps()
  );
  assert.deepEqual(created()[0].variables.data.order, [
    { compositeId: "30-legacy", odId: null, quantity: 1 }
  ]);
});

test("a product that exists only in the other locale can still be ordered", async () => {
  catalogue.ru = [products[1]];
  const result = await placeOrder(request({ locale: "ru" }), deps());
  assert.equal(result.status, 200);
  assert.deepEqual(created()[0].variables.data.order, [
    { compositeId: "10-bamboo", odId: 10, quantity: 2 }
  ]);
});

test("a product missing in every locale is reported as missing", async () => {
  catalogue = { uk: [], ru: [] };
  const result = await placeOrder(request(), deps());
  assert.equal(result.status, 409);
  assert.equal(result.body.items[0].missing, true);
  assert.equal(created().length, 0);
});

test("limits on lines and units are enforced and name the cart", async () => {
  const lines = Array.from({ length: 21 }, (_, index) => ({
    compositeId: `p-${index}`,
    quantity: 1
  }));
  const tooMany = await placeOrder(request({ items: lines }), deps());
  const tooMuch = await placeOrder(
    request({ items: [{ compositeId: "10-bamboo", quantity: 21 }] }),
    deps()
  );
  const mergedTooMuch = await placeOrder(
    request({
      items: [
        { compositeId: "10-bamboo", quantity: 12 },
        { compositeId: "10-bamboo", quantity: 12 }
      ]
    }),
    deps()
  );
  for (const result of [tooMany, tooMuch, mergedTooMuch]) {
    assert.equal(result.status, 400);
    assert.deepEqual(result.body.fields, ["items"]);
  }
  const contact = await placeOrder(request({ name: "x".repeat(101) }), deps());
  assert.deepEqual(contact.body.fields, ["name"]);
  assert.deepEqual(calls, []);
});

test("an order with a known idempotency key is returned without reserving again", async () => {
  lookupResponse = {
    data: {
      orders: { data: [storedOrder().data.createOrder.data] }
    }
  };
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.equal(created().length, 0);
  assert.equal(
    calls.some(({ text }) => text.includes("GetOrderProducts")),
    false
  );
  assert.equal(messages.length, 1);
});

test("a duplicate key rejected by Strapi resolves to the order that won the race", async () => {
  let lookups = 0;
  lookupResponse = () => {
    lookups += 1;
    return lookups === 1
      ? noOrderFound
      : { data: { orders: { data: [storedOrder().data.createOrder.data] } } };
  };
  createResponse = {
    errors: [{ message: "This attribute must be unique" }]
  };
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.equal(created().length, 1);
});

test("a replay with a different item set is a conflict and creates nothing", async () => {
  lookupResponse = {
    data: { orders: { data: [storedOrder().data.createOrder.data] } }
  };
  const result = await placeOrder(
    request({ items: [{ compositeId: "10-bamboo", quantity: 3 }] }),
    deps()
  );
  assert.deepEqual(result, {
    status: 409,
    body: { error: "IDEMPOTENCY_CONFLICT", orderId: "7" }
  });
  assert.equal(created().length, 0);
  assert.equal(messages.length, 1);
  assert.deepEqual(registered(), ["7"]);
});

test("the same items in another order or split across lines are the same request", async () => {
  lookupResponse = {
    data: {
      orders: {
        data: [
          storedOrder({
            requestHash: hashOf([
              ["10-bamboo", 3],
              ["20-coal", 1]
            ])
          }).data.createOrder.data
        ]
      }
    }
  };
  const result = await placeOrder(
    request({
      items: [
        { compositeId: "20-coal", quantity: 1 },
        { compositeId: "10-bamboo", quantity: 1 },
        { compositeId: "10-bamboo", quantity: 2 }
      ]
    }),
    deps()
  );
  assert.equal(result.status, 200);
});

test("an order whose stock is not reserved yet is not replayed", async () => {
  lookupResponse = {
    data: {
      orders: {
        data: [storedOrder({ stockReserved: false }).data.createOrder.data]
      }
    }
  };
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result, {
    status: 409,
    body: { error: "ORDER_IN_PROGRESS" }
  });
  assert.equal(created().length, 0);
  assert.deepEqual(messages, []);

  lookupResponse = {
    data: {
      orders: {
        data: [storedOrder({ stockReserved: null }).data.createOrder.data]
      }
    }
  };
  assert.equal((await placeOrder(request(), deps())).status, 409);
});

test("an unreserved order past the reservation window is reported as failed", async () => {
  const lookupWith = (createdAt) => ({
    data: {
      orders: {
        data: [
          storedOrder({ stockReserved: false, createdAt }).data.createOrder.data
        ]
      }
    }
  });
  lookupResponse = lookupWith("2026-01-02T03:01:04.000Z");
  assert.deepEqual(await placeOrder(request(), deps()), {
    status: 409,
    body: { error: "ORDER_FAILED" }
  });
  assert.deepEqual(await placeOrder(request({ replayOnly: true }), deps()), {
    status: 409,
    body: { error: "ORDER_FAILED" }
  });
  lookupResponse = lookupWith("2026-01-02T03:03:35.000Z");
  assert.deepEqual(await placeOrder(request(), deps()), {
    status: 409,
    body: { error: "ORDER_IN_PROGRESS" }
  });
  assert.equal(created().length, 0);
  assert.deepEqual(messages, []);
  assert.deepEqual(cms.claims, []);
});

test("a duplicate key whose winner is still reserving answers retry-later", async () => {
  let lookups = 0;
  lookupResponse = () => {
    lookups += 1;
    return lookups === 1
      ? noOrderFound
      : {
          data: {
            orders: {
              data: [
                storedOrder({ stockReserved: false }).data.createOrder.data
              ]
            }
          }
        };
  };
  createResponse = { errors: [{ message: "Internal Server Error" }] };
  const result = await placeOrder(request(), deps());
  assert.equal(result.status, 409);
  assert.equal(result.body.error, "ORDER_IN_PROGRESS");
  assert.deepEqual(messages, []);
});

const limiter = (allowed = true) => {
  const state = { acquired: 0, released: 0 };
  return {
    state,
    rateLimit: () => {
      state.acquired += 1;
      let released = false;
      return {
        allowed,
        retryAfterSeconds: 42,
        release: () => {
          if (released) return;
          released = true;
          state.released += 1;
        }
      };
    }
  };
};

test("an accepted order counts towards the rate limit", async () => {
  const { state, rateLimit } = limiter();
  const result = await placeOrder(request(), deps({ rateLimit }));
  assert.equal(result.status, 200);
  assert.deepEqual(state, { acquired: 1, released: 0 });
});

test("invalid requests never touch the rate limit", async () => {
  const { state, rateLimit } = limiter();
  await placeOrder(request({ phone: "123" }), deps({ rateLimit }));
  await placeOrder(
    request({ items: [{ compositeId: "10-bamboo", quantity: 25 }] }),
    deps({ rateLimit })
  );
  assert.equal(state.acquired, 0);
});

test("replays and conflicts of a saved order take no rate limit slot", async () => {
  const { state, rateLimit } = limiter();
  lookupResponse = {
    data: { orders: { data: [storedOrder().data.createOrder.data] } }
  };
  assert.equal((await placeOrder(request(), deps({ rateLimit }))).status, 200);
  const conflict = await placeOrder(
    request({ items: [{ compositeId: "20-coal", quantity: 1 }] }),
    deps({ rateLimit })
  );
  assert.equal(conflict.body.error, "IDEMPOTENCY_CONFLICT");
  lookupResponse = {
    data: {
      orders: {
        data: [storedOrder({ stockReserved: false }).data.createOrder.data]
      }
    }
  };
  await placeOrder(request(), deps({ rateLimit }));
  assert.equal(state.acquired, 0);
});

test("a replay of a completed order asks for a new order instead of confirming the old one", async () => {
  for (const status of ["Виконано", "Vikonano", "Відправлено", "Vidpravleno"]) {
    calls = [];
    lookupResponse = {
      data: {
        orders: {
          data: [
            storedOrder({
              status,
              createdAt: "2025-12-21T03:04:05.000Z",
              notifiedAt: "2025-12-21T03:04:06.000Z"
            }).data.createOrder.data
          ]
        }
      }
    };
    assert.deepEqual(await placeOrder(request(), deps()), {
      status: 409,
      body: { error: "ORDER_COMPLETED", orderId: "7" }
    });
    assert.equal(created().length, 0);
  }
  assert.deepEqual(messages, []);
  assert.deepEqual(cms.claims, []);
  assert.deepEqual(registered(), []);
});

test("a replay of a day-old accepted order asks for a new order instead of confirming it again", async () => {
  const replayOf = (createdAt) => {
    calls = [];
    lookupResponse = {
      data: {
        orders: {
          data: [
            storedOrder({
              status: "V_obrobczi",
              createdAt,
              notifiedAt: "2026-01-01T00:00:00.000Z"
            }).data.createOrder.data
          ]
        }
      }
    };
    return placeOrder(request(), deps());
  };
  assert.deepEqual(await replayOf("2026-01-01T03:04:04.000Z"), {
    status: 409,
    body: { error: "ORDER_ALREADY_ACCEPTED", orderId: "7" }
  });
  assert.equal(created().length, 0);
  assert.deepEqual(await replayOf("2026-01-01T03:04:06.000Z"), {
    status: 200,
    body: accepted(true)
  });
  assert.equal(created().length, 0);
});

test("a replay of a cancelled order is rejected without notifying or creating", async () => {
  for (const status of ["Скасовано", "Skasovano"]) {
    lookupResponse = {
      data: {
        orders: {
          data: [
            storedOrder({
              status,
              stockReserved: false,
              createdAt: "2025-01-01T00:00:00.000Z"
            }).data.createOrder.data
          ]
        }
      }
    };
    const result = await placeOrder(request(), deps());
    assert.equal(result.status, 409);
    assert.equal(result.body.error, "ORDER_CANCELLED");
  }
  assert.deepEqual(messages, []);
  assert.ok(!calls.some((call) => call.text.includes("createOrder")));
});

test("a blocked address still gets the answer for its saved order", async () => {
  const { rateLimit } = limiter(false);
  lookupResponse = {
    data: { orders: { data: [storedOrder().data.createOrder.data] } }
  };
  const replay = await placeOrder(request(), deps({ rateLimit }));
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, accepted(true));
  const conflict = await placeOrder(
    request({ items: [{ compositeId: "20-coal", quantity: 1 }] }),
    deps({ rateLimit })
  );
  assert.equal(conflict.body.error, "IDEMPOTENCY_CONFLICT");
  assert.equal(created().length, 0);
});

test("rejected attempts give their rate limit slot back", async () => {
  const { state, rateLimit } = limiter();
  catalogue = { uk: [], ru: [] };
  await placeOrder(request(), deps({ rateLimit }));
  catalogue = { uk: products, ru: products };
  createResponse = {
    errors: [
      {
        message: "Not enough stock for: Bamboo",
        extensions: {
          error: {
            details: { code: "OUT_OF_STOCK", items: [] }
          }
        }
      }
    ]
  };
  await placeOrder(request(), deps({ rateLimit }));
  createResponse = { errors: [{ message: "Forbidden" }] };
  await placeOrder(request(), deps({ rateLimit }));
  assert.deepEqual(state, { acquired: 3, released: 3 });
});

test("a duplicate-key race resolved to the winning order gives its slot back, a lost create answer keeps it", async () => {
  const { state, rateLimit } = limiter();
  let lookups = 0;
  lookupResponse = () => {
    lookups += 1;
    return lookups === 1
      ? noOrderFound
      : { data: { orders: { data: [storedOrder().data.createOrder.data] } } };
  };
  createResponse = { errors: [{ message: "This attribute must be unique" }] };
  const result = await placeOrder(request(), deps({ rateLimit }));
  assert.equal(result.status, 200);
  assert.deepEqual(state, { acquired: 1, released: 1 });

  lookups = 0;
  createResponse = () => {
    throw new Error("aborted");
  };
  const recovered = await placeOrder(request(), deps({ rateLimit }));
  assert.equal(recovered.status, 200);
  assert.deepEqual(state, { acquired: 2, released: 1 });
});

test("a blocked address gets a retry hint and nothing is created", async () => {
  const { rateLimit } = limiter(false);
  const result = await placeOrder(request(), deps({ rateLimit }));
  assert.deepEqual(result, {
    status: 429,
    body: { error: "RATE_LIMITED" },
    headers: { "Retry-After": "42" }
  });
  assert.equal(created().length, 0);
  assert.equal(
    calls.some(({ text }) => text.includes("GetOrderProducts")),
    false
  );
});

test("a lookup that fails or times out answers an upstream error and creates nothing", async (t) => {
  t.mock.method(console, "error", () => {});
  createResponse = {
    errors: [
      {
        message: "Promocode is not valid",
        extensions: { error: { details: { code: "PROMOCODE_INVALID" } } }
      }
    ]
  };
  for (const failure of [
    () => {
      throw new Error("The operation was aborted due to timeout");
    },
    () => ({
      data: { orders: null },
      errors: [
        {
          message: "Internal Server Error",
          extensions: { code: "INTERNAL_SERVER_ERROR" }
        }
      ]
    }),
    () => ({ data: null, error: { status: 502 } })
  ]) {
    lookupResponse = failure;
    assert.deepEqual(await placeOrder(request(), deps()), {
      status: 502,
      body: { error: "UPSTREAM_ERROR" }
    });
  }
  assert.equal(created().length, 0);
  assert.deepEqual(messages, []);
});

test("a lookup forbidden for the token is logged and does not block the order", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args));
  lookupResponse = {
    data: { orders: null },
    errors: [
      {
        message: "Forbidden access for private-buyer",
        extensions: {
          code: "FORBIDDEN",
          error: { name: "ForbiddenError", details: {} }
        }
      }
    ]
  };
  const result = await placeOrder(request(), deps());
  assert.equal(result.status, 200);
  assert.equal(created().length, 1);
  assert.ok(
    logged.some(([text]) => /lacks the Order "find" permission/.test(text))
  );
  assert.doesNotMatch(inspect(logged, { depth: null }), /private-buyer/);
  const lookup = await placeOrder(request({ replayOnly: true }), deps());
  assert.deepEqual(lookup, { status: 502, body: { error: "UPSTREAM_ERROR" } });
  assert.equal(created().length, 1);
});

test("rejected attempts that reach Strapi use a budget they never get back", async () => {
  const { createRateLimiter } = load(resolve(src, "lib/rateLimit.ts"));
  const slots = createRateLimiter({ limit: 5, windowMs: 600_000 });
  const attempts = createRateLimiter({ limit: 30, windowMs: 600_000 });
  createResponse = {
    errors: [
      {
        message: "Not enough stock for: Bamboo",
        extensions: { error: { details: { code: "OUT_OF_STOCK", items: [] } } }
      }
    ]
  };
  const statuses = [];
  for (let index = 0; index < 40; index += 1) {
    const result = await placeOrder(
      request(),
      deps({
        rateLimit: () => slots.check("203.0.113.9"),
        attemptLimit: () => attempts.check("203.0.113.9")
      })
    );
    statuses.push(result.status);
  }
  assert.deepEqual(statuses, [...Array(30).fill(409), ...Array(10).fill(429)]);
  assert.equal(created().length, 30);
  const other = await placeOrder(
    request(),
    deps({
      rateLimit: () => slots.check("203.0.113.10"),
      attemptLimit: () => attempts.check("203.0.113.10")
    })
  );
  assert.equal(other.status, 409);
});

test("customer text cannot inject links or formatting into the owner message", () => {
  const hostile = [
    '<a href="https://evil.example">Pay</a>',
    "[Pay](https://evil.example)",
    "*bold* __under__ ~strike~ `code` ||spoiler||",
    "Івано-Франківськ - вул. Нова-1, - 5"
  ];
  const message = buildOrderMessage({
    firstName: hostile[0],
    lastName: hostile[1],
    city: hostile[3],
    phone: "+380 67 123 45 67",
    warehouse: hostile[2],
    items: [{ name: hostile[0], price: 10, discount: 0, quantity: 1 }],
    promocode: hostile[1]
  });
  const { tags, text } = parseTelegramHtml(message);
  assert.ok(tags.every((tag) => tag === "<b>" || tag === "</b>"));
  assert.ok(!message.includes("<a "));
  for (const value of hostile) assert.ok(text.includes(value), value);
});

test("an unremarkable name keeps its markup and text", () => {
  const { tags, text } = parseTelegramHtml(
    buildOrderMessage({
      firstName: "Ivan",
      lastName: "Petrenko",
      city: "Kyiv",
      phone: "+380 67 123 45 67",
      warehouse: "Branch 1",
      items: [{ name: "Bamboo", price: 300, discount: 10, quantity: 2 }]
    })
  );
  assert.ok(text.includes("Ivan Petrenko"));
  assert.ok(tags.every((tag) => tag === "<b>" || tag === "</b>"));
});

const existingOrder = (overrides = {}) =>
  storedOrder(overrides).data.createOrder.data;
const lookupReturns = (order) => {
  lookupResponse = { data: { orders: { data: [order] } } };
};

test("a replay of an order that was never notified sends it once and marks it", async () => {
  lookupReturns(existingOrder());
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.equal(messages.length, 1);
  assert.deepEqual(registered(), ["7"]);
});

test("a replay of a confirmed order is accepted like an open one", async () => {
  for (const status of ["Підтверджено", "Pidtverdzheno"]) {
    lookupReturns(
      existingOrder({ status, notifiedAt: "2026-01-02T03:04:05.000Z" })
    );
    const result = await placeOrder(request(), deps());
    assert.deepEqual(result, { status: 200, body: accepted(true) });
    assert.equal(messages.length, 0);
  }
});

test("a replay of an order that was already notified sends nothing", async () => {
  lookupReturns(existingOrder({ notifiedAt: "2026-01-02T03:04:05.000Z" }));
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.deepEqual(messages, []);
  assert.deepEqual(registered(), []);
});

test("a conflict on an order that was already notified sends nothing", async () => {
  lookupReturns(existingOrder({ notifiedAt: "2026-01-02T03:04:05.000Z" }));
  const result = await placeOrder(
    request({ items: [{ compositeId: "10-bamboo", quantity: 3 }] }),
    deps()
  );
  assert.equal(result.status, 409);
  assert.equal(result.body.orderId, "7");
  assert.deepEqual(messages, []);
  assert.deepEqual(registered(), []);
});

test("a refused notification stays unmarked and is sent by the next attempt", async (t) => {
  t.mock.method(console, "error", () => {});
  lookupReturns(existingOrder());
  let telegramUp = false;
  const flaky = deps(
    {},
    {
      sendPart: async (text) => {
        if (!telegramUp) throw refusedByTelegram();
        return 500 + messages.push(text);
      }
    }
  );
  const first = await placeOrder(request(), flaky);
  assert.deepEqual(first.body, accepted(false));
  assert.deepEqual(registered(), []);
  telegramUp = true;
  const later = await placeOrder(request(), flaky);
  assert.deepEqual(later.body, accepted(true));
  assert.equal(messages.length, 1);
  assert.deepEqual(registered(), ["7"]);
  assert.deepEqual(cms.claims, ["7", "7"]);
});

test("a notification with an unknown outcome is not sent again by a replay", async (t) => {
  t.mock.method(console, "error", () => {});
  lookupReturns(existingOrder());
  const lost = deps(
    {},
    {
      sendPart: async (text) => {
        messages.push(text);
        throw new Error("Telegram request timed out");
      }
    }
  );
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await placeOrder(request(), lost);
    assert.deepEqual(result, { status: 200, body: accepted(false) });
  }
  assert.equal(messages.length, 1);
  assert.deepEqual(cms.claims, ["7", "7"]);
  assert.deepEqual(registered(), []);
  assert.match(
    console.error.mock.calls.at(-1).arguments[0],
    /Order 7: it is not known whether part 1 is in the channel/
  );
});

test("the posts link to the admin page by document id", async () => {
  const original = process.env.STRAPI_URL;
  try {
    for (const url of ["https://cms.example.com", "https://cms.example.com/"]) {
      process.env.STRAPI_URL = url;
      messages = [];
      cms = createFakeCms();
      await placeOrder(request(), deps());
      assert.match(
        messages[0],
        /<a href="https:\/\/cms\.example\.com\/admin\/content-manager\/collection-types\/api::order\.order\/doc7">Відкрити в адмінці<\/a>/
      );
      assert.doesNotMatch(messages[0], /cms\.example\.com\/\//);
      assert.match(messages[0], /№ 7/);
    }
    delete process.env.STRAPI_URL;
    messages = [];
    cms = createFakeCms();
    await placeOrder(request(), deps());
    assert.doesNotMatch(messages[0], /Відкрити в адмінці|<a /);
    assert.doesNotMatch(messages[0], /127\.0\.0\.1/);
  } finally {
    if (original === undefined) delete process.env.STRAPI_URL;
    else process.env.STRAPI_URL = original;
  }
});

test("a stored order without a document id gets no admin link", async () => {
  const original = process.env.STRAPI_URL;
  process.env.STRAPI_URL = "https://cms.example.com";
  try {
    lookupReturns(existingOrder({ documentId: undefined }));
    await placeOrder(request(), deps());
    assert.equal(messages.length, 1);
    assert.doesNotMatch(messages[0], /Відкрити в адмінці|<a /);
    assert.match(messages[0], /№ 7/);
  } finally {
    if (original === undefined) delete process.env.STRAPI_URL;
    else process.env.STRAPI_URL = original;
  }
});

test("an outcome that could not be saved does not fail the order and is logged with the message id", async (t) => {
  t.mock.method(console, "error", () => {});
  const result = await placeOrder(
    request(),
    deps(
      {},
      {
        recordPart: async () => {
          throw new Error("strapi down");
        }
      }
    )
  );
  assert.deepEqual(result, { status: 200, body: accepted(false) });
  assert.equal(messages.length, 1);
  assert.match(
    console.error.mock.calls[0].arguments[0],
    /Order 7: .*not confirmed whether the outcome of part 1 is saved\. .*message 501\b/
  );
});

test("a create and a replay racing on one order send it once", async () => {
  const replayDeps = deps();
  lookupReturns(existingOrder());
  const replay = placeOrder(request(), replayDeps);
  lookupResponse = noOrderFound;
  const create = placeOrder(request(), deps());
  const results = await Promise.all([create, replay]);
  assert.deepEqual(
    results.map(({ status }) => status),
    [200, 200]
  );
  assert.equal(messages.length, 1);
  assert.deepEqual(registered(), ["7"]);
  assert.deepEqual(cms.claims, ["7", "7"]);
});

test("a notification claimed by another request is not sent again", async () => {
  claimResponse = () => BUSY;
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result, {
    status: 200,
    body: accepted(false)
  });
  assert.deepEqual(messages, []);
  assert.deepEqual(registered(), []);
});

test("a notification that another request already delivered counts as notified", async () => {
  claimResponse = () => ALREADY_NOTIFIED;
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result.body, accepted(true));
  assert.deepEqual(messages, []);
});

test("a notification that cannot be claimed is not sent and is logged", async (t) => {
  t.mock.method(console, "error", () => {});
  const result = await placeOrder(
    request(),
    deps(
      {},
      {
        claimNotification: async () => {
          throw new Error("strapi down");
        }
      }
    )
  );
  assert.deepEqual(result.body, accepted(false));
  assert.deepEqual(messages, []);
  assert.match(
    console.error.mock.calls[0].arguments[0],
    /Order 7 not notified: claim-notification failed\. Nothing was sent/
  );
});

const httpError = (status) =>
  Object.assign(new Error(`Strapi answered ${status} to claim-notification`), {
    status
  });

// An unclaimed post can duplicate one that another sender is delivering, so the order waits for the permission.
test("a claim refused for a missing permission or route sends nothing and keeps the order accepted", async (t) => {
  for (const status of [403, 404, 405]) {
    t.mock.method(console, "error", () => {});
    const result = await placeOrder(
      request(),
      deps(
        {},
        {
          claimNotification: async () => {
            throw httpError(status);
          }
        }
      )
    );
    assert.deepEqual(result, {
      status: 200,
      body: accepted(false)
    });
    assert.deepEqual(messages, []);
    assert.deepEqual(registered(), []);
    const [logged] = console.error.mock.calls.at(-1).arguments;
    assert.match(logged, new RegExp(`answered ${status}`));
    assert.match(logged, /claimNotification/);
    t.mock.restoreAll();
  }
});

test("a claim that times out or fails on the server is not sent", async (t) => {
  t.mock.method(console, "error", () => {});
  const timeout = Object.assign(new Error("aborted"), { name: "TimeoutError" });
  for (const failure of [httpError(500), httpError(503), timeout]) {
    const result = await placeOrder(
      request(),
      deps(
        { canSweep: () => true },
        {
          claimNotification: async () => {
            throw failure;
          }
        }
      )
    );
    assert.deepEqual(result.body, accepted(false));
  }
  assert.deepEqual(messages, []);
  assert.deepEqual(registered(), []);
  assert.equal(sweepCalls().length, 0);
});

test("an order that another sender holds is left to it", async () => {
  claimResponse = () => BUSY;
  const result = await placeOrder(request(), deps({ canSweep: () => true }));
  assert.deepEqual(result.body, accepted(false));
  assert.deepEqual(messages, []);
  assert.deepEqual(registered(), []);
});

test("without a claim permission older orders are left for a later sweep", async (t) => {
  t.mock.method(console, "error", () => {});
  unnotifiedResponse = unnotified("3");
  const result = await placeOrder(
    request(),
    deps(
      { canSweep: () => true },
      {
        claimNotification: async () => {
          throw httpError(403);
        }
      }
    )
  );
  assert.deepEqual(result.body, accepted(false));
  assert.deepEqual(registered(), []);
  assert.deepEqual(messages, []);
});

test("the sweep is skipped when this request could not save its outcome", async (t) => {
  t.mock.method(console, "error", () => {});
  unnotifiedResponse = unnotified("3");
  const result = await placeOrder(
    request(),
    deps(
      { canSweep: () => true },
      {
        recordPart: async () => {
          throw httpError(403);
        }
      }
    )
  );
  assert.deepEqual(result.body, accepted(false));
  assert.equal(sweepCalls().length, 0);
  assert.equal(messages.length, 1);
  assert.match(
    console.error.mock.calls[0].arguments[0],
    /claim-notification answered 403.*"claimNotification" permission/
  );
});

test("the sweep looks for new reserved orders and for claimed ones in any status", () => {
  const { GET_UNNOTIFIED_ORDERS_QUERY } = load(resolve(src, "query/order.ts"));
  const [fresh, claimed] = print(GET_UNNOTIFIED_ORDERS_QUERY).split("claimed:");
  for (const lookup of [fresh, claimed]) {
    assert.match(lookup, /notifiedAt: \{null: true\}/);
    assert.match(lookup, /idempotencyKey: \{notNull: true\}/);
    assert.match(lookup, /status: orderStatus/);
  }
  assert.match(fresh, /notifyClaimedAt: \{null: true\}/);
  assert.match(fresh, /stockReserved: \{eq: true\}/);
  assert.match(fresh, /orderStatus: \{in: \["В обробці", "Підтверджено"\]\}/);
  assert.doesNotMatch(fresh + claimed, /contactMode|checkoutVersion/);
  assert.match(fresh, /sort: "createdAt:asc"/);
  assert.match(claimed, /notifyClaimedAt: \{notNull: true\}/);
  assert.doesNotMatch(claimed, /orderStatus: \{/);
  assert.match(claimed, /sort: "notifyClaimedAt:asc"/);
});

const sweepCalls = () =>
  calls.filter(({ text }) => text.includes("GetUnnotifiedOrders"));

const pendingOrder = (id, overrides = {}) => ({
  ...existingOrder(),
  id,
  attributes: {
    ...existingOrder().attributes,
    name: `Client ${id}`,
    status: "V_obrobczi",
    ...overrides
  }
});
const pendingOrders = (orders, claimed = []) => ({
  data: { orders: { data: orders }, claimed: { data: claimed } }
});
const unnotified = (...ids) => pendingOrders(ids.map((id) => pendingOrder(id)));
const sweeps = () =>
  calls.filter(({ text }) => text.includes("GetUnnotifiedOrders"));

test("a delivered order also sends up to two older orders that were never notified", async () => {
  unnotifiedResponse = unnotified("3", "4", "5");
  const result = await placeOrder(request(), deps({ canSweep: () => true }));
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.equal(sweeps().length, 1);
  assert.deepEqual(cms.claims, ["7", "3", "4"]);
  assert.deepEqual(registered(), ["7", "3", "4"]);
  assert.equal(messages.length, 3);
  assert.match(messages[1], /<b>Ім'я:<\/b> Client 3 Petrenko/);
  assert.equal(created().length, 1);
});

test("a deferred sweep lets the order answer before older orders are sent", async () => {
  let openLookup;
  const lookup = new Promise((resolve) => (openLookup = resolve));
  unnotifiedResponse = () => lookup.then(() => unnotified("3", "4"));
  const deferred = [];
  const result = await placeOrder(
    request(),
    deps({ canSweep: () => true, defer: (work) => deferred.push(work) })
  );
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.equal(deferred.length, 1);
  assert.deepEqual(cms.claims, ["7"]);
  openLookup();
  await Promise.all(deferred);
  assert.deepEqual(cms.claims, ["7", "3", "4"]);
  assert.deepEqual(registered(), ["7", "3", "4"]);
});

test("the sweep tries orders never claimed first, then the claimed ones", async () => {
  const claimed = ["4", "3"].map((id) =>
    pendingOrder(id, { notifyClaimedAt: "2026-01-02T02:00:00.000Z" })
  );
  unnotifiedResponse = pendingOrders([pendingOrder("5")], claimed);
  await placeOrder(request(), deps({ canSweep: () => true }));
  assert.deepEqual(cms.claims, ["7", "5", "4"]);
  assert.equal(sweeps()[0].variables.limit, 11);
});

test("the sweep takes new and claimed orders in turn", async () => {
  const claimed = ["11", "12", "13"].map((id) =>
    pendingOrder(id, { notifyClaimedAt: "2026-01-02T02:00:00.000Z" })
  );
  const fresh = ["21", "22", "23", "24", "25"].map((id) => pendingOrder(id));
  const swept = async (orders, limits) => {
    cms = createFakeCms();
    unnotifiedResponse = pendingOrders(...orders);
    const summary = await sweepUnnotifiedOrders(
      deps({ canSweep: () => true }),
      limits
    );
    return [cms.claims, summary.found];
  };
  assert.deepEqual(
    await swept([fresh, claimed], { limit: 2, candidates: 10 }),
    [["21", "11"], 8]
  );
  assert.deepEqual(await swept([fresh, claimed], { limit: 7, candidates: 7 }), [
    ["21", "11", "22", "12", "23", "13", "24"],
    7
  ]);
  assert.deepEqual(await swept([[], claimed], { limit: 2, candidates: 10 }), [
    ["11", "12"],
    3
  ]);
});

test("a failed lookup leaves no customer data in the log", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...values) => logged.push(values));
  const found = [pendingOrder("3")];
  const sweep = () =>
    sweepUnnotifiedOrders(deps({ canSweep: () => true }), {
      limit: 2,
      candidates: 10
    });
  for (const response of [
    { data: { orders: { data: found }, claimed: null } },
    { data: { orders: null, claimed: { data: found } } },
    {
      data: { orders: { data: found }, claimed: { data: [] } },
      errors: [
        {
          message: "Client 3, Kyiv is not valid",
          extensions: { code: "INTERNAL_SERVER_ERROR" }
        }
      ]
    },
    {
      errors: [{ message: "Lookup failed", extensions: { code: "Client 3" } }]
    },
    () => {
      throw Object.assign(new Error("Client 3"), {
        name: "Kyiv",
        cause: { code: "Petrenko" }
      });
    },
    () => JSON.parse(`{"name":"Client 3","address":Kyiv}`)
  ]) {
    unnotifiedResponse = response;
    assert.equal(await sweep(), null);
    lookupResponse =
      typeof response === "function"
        ? response
        : { data: { orders: { data: found[0] } }, errors: response.errors };
    assert.equal((await placeOrder(request(), deps())).status, 502);
  }
  assert.equal(logged.length, 12);
  const text = logged
    .flat()
    .map((value) => `${inspect(value, { depth: 10 })} ${value?.stack}`)
    .join("\n");
  assert.doesNotMatch(text, /Client 3|Kyiv|Petrenko|\+380/);
  assert.match(text, /INTERNAL_SERVER_ERROR/);
  assert.match(text, /SyntaxError/);
  assert.match(text, /claimed: false/);
});

test("the sweep only finishes what was started for an order that is closed or not reserved", async (t) => {
  t.mock.method(console, "error", () => {});
  const long = Array.from({ length: 14 }, (_, index) => ({
    ...existingOrder().attributes.order[0],
    name: `Item ${index} ${"x".repeat(230)}`
  }));
  unnotifiedResponse = pendingOrders([
    pendingOrder("3", { order: long }),
    pendingOrder("4")
  ]);
  let refuse = [2, 3];
  let lastId = 500;
  const sendPart = async (text) => {
    if (refuse.includes(messages.push(text))) throw refusedByTelegram();
    return (lastId += 1);
  };
  const sweep = () =>
    sweepUnnotifiedOrders(deps({ canSweep: () => true }, { sendPart }), {
      limit: 10,
      candidates: 20
    });
  assert.deepEqual(await sweep(), { found: 2, sent: 0, skipped: 0, failed: 2 });
  assert.deepEqual(cms.partsOf("3"), ["sent", "waiting"]);
  assert.deepEqual(cms.partsOf("4"), ["waiting"]);

  refuse = [];
  messages = [];
  unnotifiedResponse = pendingOrders(
    [],
    [
      pendingOrder("3", { order: [], status: "Vykonano" }),
      pendingOrder("4", { stockReserved: false })
    ]
  );
  assert.deepEqual(await sweep(), { found: 2, sent: 1, skipped: 1, failed: 0 });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /№ 3 \(2\/2\)/);
  assert.deepEqual(registered(), ["3"]);
});

test("the sweep skips the order this request already handled", async () => {
  unnotifiedResponse = unnotified("7", "3");
  await placeOrder(request(), deps({ canSweep: () => true }));
  assert.deepEqual(cms.claims, ["7", "3"]);
});

test("nothing is swept when this request could not deliver its own message", async (t) => {
  t.mock.method(console, "error", () => {});
  unnotifiedResponse = unnotified("3");
  await placeOrder(
    request(),
    deps(
      { canSweep: () => true },
      {
        sendPart: async () => {
          throw refusedByTelegram();
        }
      }
    )
  );
  assert.equal(sweeps().length, 0);
  lookupReturns(existingOrder({ notifiedAt: "2026-01-02T03:04:05.000Z" }));
  await placeOrder(request(), deps({ canSweep: () => true }));
  assert.equal(sweeps().length, 0);
});

test("the sweep stops once the time allowance is used up", async () => {
  unnotifiedResponse = unnotified("3", "4");
  let checks = 0;
  await placeOrder(request(), deps({ canSweep: () => (checks += 1) <= 2 }));
  assert.deepEqual(cms.claims, ["7", "3"]);
});

test("a failing sweep does not change the answer of the order", async (t) => {
  t.mock.method(console, "error", () => {});
  unnotifiedResponse = () => {
    throw new Error("strapi down");
  };
  const result = await placeOrder(request(), deps({ canSweep: () => true }));
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.match(
    console.error.mock.calls[0].arguments[0],
    /unnotified orders failed/
  );
});

test("the owner message is built only from the stored order", async () => {
  lookupReturns(
    existingOrder({
      name: "Stored",
      lastName: "Person",
      address: "Odesa",
      phoneNumber: "+380 50 000 00 00",
      department: "Branch 9"
    })
  );
  await placeOrder(request(), deps());
  assert.match(messages[0], /Stored Person/);
  assert.match(messages[0], /<b>Місто:<\/b> Odesa/);
  assert.match(messages[0], /<b>Відділення:<\/b> Branch 9/);
  assert.doesNotMatch(messages[0], /Petrenko|Ivan|Kyiv/);
});

test("a new order is announced with its stored name and last name", async () => {
  createResponse = storedOrder({ name: "Stored", lastName: "Person" });
  await placeOrder(request(), deps());
  assert.match(messages[0], /Stored Person/);
});

test("changed contact details or promocode make the same key a conflict", async () => {
  lookupReturns(existingOrder());
  const changes = [
    { name: "Petro" },
    { lastName: "Ivanenko" },
    { phone: "+380 50 111 22 33" },
    { city: "Lviv" },
    { warehouses: "Branch 2" },
    { promocode: "SALE" }
  ];
  for (const change of changes) {
    const result = await placeOrder(request(change), deps());
    assert.equal(result.status, 409, JSON.stringify(change));
    assert.equal(result.body.error, "IDEMPOTENCY_CONFLICT");
    assert.equal(created().length, 0);
  }
});

test("whitespace differences in contact details do not change the request hash", async () => {
  lookupReturns(existingOrder());
  const result = await placeOrder(
    request({ city: "  Kyiv ", name: "Ivan  " }),
    deps()
  );
  assert.equal(result.status, 200);
});

test("a create that times out is recovered by a short lookup when it committed", async () => {
  let lookups = 0;
  const lookupOptions = [];
  lookupResponse = () => {
    lookups += 1;
    return lookups === 1
      ? noOrderFound
      : { data: { orders: { data: [existingOrder()] } } };
  };
  const base = deps();
  const result = await placeOrder(request(), {
    ...base,
    graphql: async (query, variables, options) => {
      const text = print(query);
      if (text.includes("GetOrderByKey")) lookupOptions.push(options);
      if (text.includes("CreateOrder")) {
        calls.push({ text, variables });
        throw new DOMException("timed out", "TimeoutError");
      }
      return base.graphql(query, variables, options);
    }
  });
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.deepEqual(lookupOptions, [undefined, { recovery: true }]);
  assert.equal(messages.length, 1);
  assert.deepEqual(registered(), ["7"]);
});

test("a timed out create that did not commit answers an upstream error", async (t) => {
  t.mock.method(console, "error", () => {});
  const base = deps();
  const result = await placeOrder(request(), {
    ...base,
    graphql: async (query, variables, options) => {
      if (print(query).includes("CreateOrder")) throw new Error("timed out");
      return base.graphql(query, variables, options);
    }
  });
  assert.deepEqual(result, { status: 502, body: { error: "UPSTREAM_ERROR" } });
  assert.deepEqual(messages, []);
});

test("a timed out create whose order is still reserving asks to retry shortly", async () => {
  let lookups = 0;
  lookupResponse = () => {
    lookups += 1;
    return lookups === 1
      ? noOrderFound
      : {
          data: { orders: { data: [existingOrder({ stockReserved: false })] } }
        };
  };
  const base = deps();
  const result = await placeOrder(request(), {
    ...base,
    graphql: async (query, variables, options) => {
      if (print(query).includes("CreateOrder")) throw new Error("aborted");
      return base.graphql(query, variables, options);
    }
  });
  assert.deepEqual(result, {
    status: 409,
    body: { error: "ORDER_IN_PROGRESS" }
  });
  assert.deepEqual(messages, []);
});

const manyItems = (count, nameLength) =>
  Array.from({ length: count }, (_, index) => ({
    name: `ITEM${String(index).padStart(2, "0")}${"Ж".repeat(nameLength)}-(x)`,
    price: 100 + index,
    discount: index % 3,
    quantity: 1 + (index % 4)
  }));

const orderInput = (items) => ({
  orderId: "123",
  firstName: "Ivan",
  lastName: "Petrenko",
  city: "Kyiv",
  phone: "+380 67 123 45 67",
  warehouse: "Branch 1",
  items,
  promocode: "SALE-1",
  promocodeDiscount: 5
});

test("a short order stays a single message", () => {
  assert.equal(buildOrderMessages(orderInput(manyItems(2, 10))).length, 1);
});

test("a long order is split into parts that fit Telegram and keep every item once", () => {
  let sawSummaryAlone = false;
  let sawSplit = false;
  for (let count = 1; count <= 20; count += 1) {
    for (let nameLength = 10; nameLength <= 255; nameLength += 15) {
      const items = manyItems(count, nameLength);
      const parts = buildOrderMessages(orderInput(items));
      assert.ok(parts.length >= 1);
      if (parts.length > 1) sawSplit = true;
      parts.forEach((part, index) => {
        const limit = index === 0 ? 4096 - 120 + HEADER.length : 4096;
        assert.ok(part.length <= limit, `${count}x${nameLength} part ${index}`);
        const { tags, text } = parseTelegramHtml(part);
        assert.ok(text.length <= 4096);
        assert.ok(tags.every((tag) => tag === "<b>" || tag === "</b>"));
        assert.match(text, /№ 123/);
        if (parts.length > 1) {
          assert.ok(text.includes(`(${index + 1}/${parts.length})`));
        }
      });
      const joined = parts.join("\n");
      items.forEach((_, index) => {
        const token = `ITEM${String(index).padStart(2, "0")}`;
        assert.equal(joined.split(token).length, 2, token);
      });
      const withSummary = parts.filter((part) =>
        part.includes("Загальна сума:")
      );
      assert.equal(withSummary.length, 1);
      assert.equal(withSummary[0], parts[parts.length - 1]);
      assert.equal(
        parts.filter((part) => part.includes("Нове замовлення")).length,
        1
      );
      assert.ok(parts[0].includes("Нове замовлення"));
      if (
        parts.length > 1 &&
        !parts[parts.length - 1].includes("<b>Назва:</b>")
      ) {
        sawSummaryAlone = true;
      }
    }
  }
  assert.ok(sawSplit);
  assert.ok(sawSummaryAlone);
});

test("hostile text survives splitting without breaking the formatting", () => {
  const hostile = "*bold* [Pay](https://evil.example) _x_ `y` ~z~ |w|";
  const items = Array.from({ length: 12 }, () => ({
    name: `${hostile}${"Я".repeat(250)}`,
    price: 10,
    discount: 0,
    quantity: 1
  }));
  const parts = buildOrderMessages(orderInput(items));
  assert.ok(parts.length > 1);
  let occurrences = 0;
  for (const part of parts) {
    const { tags, text } = parseTelegramHtml(part);
    assert.ok(tags.every((tag) => tag === "<b>" || tag === "</b>"));
    occurrences += text.split(hostile).length - 1;
  }
  assert.equal(occurrences, items.length);
});

test("every part fits when every field is at its limit and full of characters that escaping lengthens", () => {
  const hostile = (prefix, length) =>
    `${prefix}${"&<>".repeat(length)}`.slice(0, length);
  const items = Array.from({ length: 20 }, (_, index) => ({
    name: hostile(`ITEM${String(index).padStart(2, "0")}&`, 255),
    price: 999999,
    discount: 99,
    quantity: 20
  }));
  const customer = {
    orderId: "9999999999",
    firstName: hostile("", 100),
    lastName: hostile("", 100),
    city: hostile("", 200),
    phone: "+380 67 123 45 67",
    items,
    promocode: hostile("", 255),
    promocodeDiscount: 100,
    adminUrl: `https://admin.example.test/admin/content-manager/collection-types/api::order.order/${"a".repeat(24)}`,
    createdAt: "2026-02-15T05:54:02.002Z"
  };
  for (const delivery of [
    { deliveryType: "warehouse", warehouse: hostile("", 300) },
    {
      deliveryType: "courier",
      street: hostile("", 200),
      house: hostile("", 50),
      apartment: hostile("", 50)
    }
  ]) {
    const parts = buildOrderMessages({ ...customer, ...delivery });
    assert.ok(parts.length > 1, delivery.deliveryType);
    parts.forEach((part, index) => {
      const limit = index === 0 ? 4096 - 120 + HEADER.length : 4096;
      assert.ok(
        part.length <= limit,
        `${delivery.deliveryType} part ${index + 1}: ${part.length}`
      );
      parseTelegramHtml(part);
    });
    assert.ok(!parts[0].includes("<b>Назва:</b>"), delivery.deliveryType);
    const joined = parts.join("\n");
    items.forEach((_, index) => {
      const token = `ITEM${String(index).padStart(2, "0")}&amp;`;
      assert.equal(joined.split(token).length, 2, token);
    });
  }
});

test("a scheduled sweep sends unnotified orders without placing one first", async () => {
  unnotifiedResponse = unnotified("3", "4", "5");
  const summary = await sweepUnnotifiedOrders(deps({ canSweep: () => true }), {
    limit: 2,
    candidates: 20
  });
  assert.deepEqual(summary, { found: 3, sent: 2, skipped: 0, failed: 0 });
  assert.equal(sweeps()[0].variables.limit, 20);
  assert.deepEqual(cms.claims, ["3", "4"]);
  assert.deepEqual(registered(), ["3", "4"]);
  assert.equal(created().length, 0);
});

test("a scheduled sweep counts orders taken by another sender and failed claims", async (t) => {
  t.mock.method(console, "error", () => {});
  unnotifiedResponse = unnotified("3", "4", "5");
  claimResponse = (orderId) => {
    if (orderId === "3") return ALREADY_NOTIFIED;
    if (orderId === "4") throw httpError(500);
    return undefined;
  };
  const summary = await sweepUnnotifiedOrders(deps({ canSweep: () => true }), {
    limit: 10,
    candidates: 20
  });
  assert.deepEqual(summary, { found: 3, sent: 1, skipped: 1, failed: 1 });
  assert.deepEqual(registered(), ["5"]);
});

test("a scheduled sweep stops when its time allowance is over or an outcome cannot be saved", async (t) => {
  t.mock.method(console, "error", () => {});
  unnotifiedResponse = unnotified("3", "4");
  let checks = 0;
  let summary = await sweepUnnotifiedOrders(
    deps({ canSweep: () => (checks += 1) <= 1 }),
    { limit: 10, candidates: 20 }
  );
  assert.deepEqual(summary, { found: 2, sent: 1, skipped: 0, failed: 0 });

  cms = createFakeCms();
  summary = await sweepUnnotifiedOrders(
    deps(
      { canSweep: () => true },
      {
        recordPart: async () => {
          throw httpError(500);
        }
      }
    ),
    { limit: 10, candidates: 20 }
  );
  assert.deepEqual(summary, { found: 2, sent: 0, skipped: 0, failed: 1 });
  assert.deepEqual(cms.claims, ["3"]);
});

test("a scheduled sweep reports a lookup that failed or was refused", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const response of [
    () => {
      throw new Error("strapi down");
    },
    { errors: [{ message: "Forbidden" }] },
    { data: { orders: { data: [] }, claimed: null } }
  ]) {
    unnotifiedResponse = response;
    assert.equal(
      await sweepUnnotifiedOrders(deps({ canSweep: () => true }), {
        limit: 2,
        candidates: 10
      }),
      null
    );
  }
  assert.deepEqual(cms.claims, []);
});

const withAcceptedHook = (extra = {}) => {
  const hook = { calls: 0, products: [], orders: [] };
  return {
    hook,
    deps: deps({
      onOrderAccepted: (products, orderId) => {
        hook.calls += 1;
        hook.products.push(products);
        hook.orders.push(orderId);
      },
      ...extra
    })
  };
};

test("a newly created order runs the accepted hook once with its products and id", async () => {
  const { hook, deps: orderDeps } = withAcceptedHook();
  const result = await placeOrder(request(), orderDeps);
  assert.equal(result.status, 200);
  assert.equal(hook.calls, 1);
  assert.deepEqual(hook.products, [[{ compositeId: "10-bamboo", odId: 10 }]]);
  assert.deepEqual(hook.orders, ["7"]);
});

test("a replay of an accepted order runs the accepted hook again with the stored products", async () => {
  lookupResponse = {
    data: { orders: { data: [storedOrder().data.createOrder.data] } }
  };
  const { hook, deps: orderDeps } = withAcceptedHook();
  const result = await placeOrder(request(), orderDeps);
  assert.equal(result.status, 200);
  assert.equal(created().length, 0);
  assert.equal(hook.calls, 1);
  assert.deepEqual(hook.products, [[{ compositeId: "10-bamboo", odId: 10 }]]);
  assert.deepEqual(hook.orders, ["7"]);
});

test("an order whose create timed out runs the accepted hook on the retry", async (t) => {
  t.mock.method(console, "error", () => {});
  let lookups = 0;
  lookupResponse = () => {
    lookups += 1;
    return lookups < 3
      ? noOrderFound
      : { data: { orders: { data: [storedOrder().data.createOrder.data] } } };
  };
  createResponse = () => {
    throw new Error("The operation was aborted due to timeout");
  };
  const { hook, deps: orderDeps } = withAcceptedHook();

  const first = await placeOrder(request(), orderDeps);
  assert.deepEqual(first, { status: 502, body: { error: "UPSTREAM_ERROR" } });
  assert.equal(created().length, 1);
  assert.equal(hook.calls, 0);

  const retry = await placeOrder(request(), orderDeps);
  assert.equal(retry.status, 200);
  assert.equal(created().length, 1);
  assert.equal(hook.calls, 1);
});

test("an order found after its create answer was lost names every product sent with it, also one it no longer holds", async (t) => {
  t.mock.method(console, "error", () => {});
  const items = [
    { compositeId: "10-bamboo", quantity: 2 },
    { compositeId: "20-coal", quantity: 1 }
  ];
  const requestHash = hashOf([
    ["10-bamboo", 2],
    ["20-coal", 1]
  ]);
  let lookups = 0;
  lookupResponse = () => {
    lookups += 1;
    return lookups < 2
      ? noOrderFound
      : {
          data: {
            orders: {
              data: [storedOrder({ requestHash }).data.createOrder.data]
            }
          }
        };
  };
  createResponse = () => {
    throw new Error("The operation was aborted due to timeout");
  };
  const { hook, deps: orderDeps } = withAcceptedHook();
  const result = await placeOrder(request({ items }), orderDeps);
  assert.equal(result.status, 200);
  assert.equal(created().length, 1);
  assert.deepEqual(hook.products, [
    [
      { compositeId: "10-bamboo", odId: 10 },
      { compositeId: "20-coal", odId: 20 }
    ]
  ]);
  assert.deepEqual(hook.orders, ["7"]);
});

test("rejected orders do not run the accepted hook", async () => {
  catalogue = { uk: [], ru: [] };
  const missing = withAcceptedHook();
  assert.equal((await placeOrder(request(), missing.deps)).status, 409);
  assert.equal(missing.hook.calls, 0);

  const invalid = withAcceptedHook();
  assert.equal((await placeOrder({}, invalid.deps)).status, 400);
  assert.equal(invalid.hook.calls, 0);

  catalogue = { uk: [...products], ru: [...products] };
  lookupResponse = {
    data: {
      orders: {
        data: [
          storedOrder({
            stockReserved: false,
            createdAt: "2026-01-02T03:04:00.000Z"
          }).data.createOrder.data
        ]
      }
    }
  };
  const reserving = withAcceptedHook();
  assert.equal((await placeOrder(request(), reserving.deps)).status, 409);
  assert.equal(reserving.hook.calls, 0);
});

test("a failing accepted hook does not change the order result", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const result = await placeOrder(
    request(),
    deps({
      onOrderAccepted: () => {
        throw new Error("cache unavailable");
      }
    })
  );
  assert.deepEqual(result, { status: 200, body: accepted(true) });
  assert.equal(logged.mock.callCount(), 1);
});

const basketLines = [
  {
    id: 41,
    compositeId: "10-bamboo",
    odId: 10,
    name: "Bamboo",
    price: 300,
    discount: 20,
    quantity: 3,
    category: "tobacco",
    numberOf: 2
  },
  {
    id: 52,
    compositeId: "20-coal",
    odId: 20,
    name: "Coal",
    price: 155,
    discount: 15,
    quantity: 2,
    category: "coal",
    numberOf: 0
  }
];
const basketRequest = () =>
  request({
    promocode: "SALE",
    items: [
      { compositeId: "10-bamboo", quantity: 3, price: 1, category: "fake" },
      { compositeId: "20-coal", quantity: 2, price: 1 }
    ]
  });
const basketRecord = (overrides = {}) =>
  storedOrder({
    order: basketLines,
    promocode: "SALE",
    promocodeDiscount: 20,
    requestHash: hashOf(
      [
        ["10-bamboo", 3],
        ["20-coal", 2]
      ],
      { promocode: "SALE" }
    ),
    ...overrides
  });
const basketReceipt = {
  transaction_id: "7",
  currency: "UAH",
  value: 982,
  items: [
    {
      item_id: "10-bamboo",
      item_name: "Bamboo",
      item_category: "tobacco",
      price: 240,
      quantity: 3
    },
    {
      item_id: "20-coal",
      item_name: "Coal",
      item_category: "coal",
      price: 131,
      quantity: 2
    }
  ]
};

test("an accepted order returns a receipt of its recorded discounted lines", async () => {
  createResponse = basketRecord();
  const result = await placeOrder(basketRequest(), deps());
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, accepted(true, basketReceipt));
  assert.match(messages[0], /Загальна сума зі знижкою:<\/b> 982 грн/);
});

test("a confirmed cost sale exposes only the sale receipt and its one packing charge", async () => {
  createResponse = basketRecord({
    order: basketLines.map((line) => ({
      ...line,
      price: 123.45,
      discount: 0,
      purchasePrice: 250,
      promoPricing: { status: "cost", packingKop: 2000 }
    })),
    promocodeDiscount: 0
  });
  const result = await placeOrder(basketRequest(), deps());
  assert.deepEqual(
    result.body,
    accepted(true, {
      ...basketReceipt,
      value: 637.25,
      packing: 20,
      items: basketReceipt.items.map((item) => ({ ...item, price: 123.45 }))
    })
  );
  assert.match(messages[0], /До сплати:<\/b> 637\.25 грн/);
  assert.doesNotMatch(JSON.stringify(cms.registered), /purchasePrice/);
});

test("the receipt comes from the recorded order, not the submitted cart", async () => {
  createResponse = storedOrder({
    order: [{ ...basketLines[0], quantity: 4, price: 310, discount: 0 }]
  });
  const result = await placeOrder(
    request({
      items: [{ compositeId: "10-bamboo", quantity: 1, price: 1, discount: 99 }]
    }),
    deps()
  );
  assert.deepEqual(result.body.receipt, {
    transaction_id: "7",
    currency: "UAH",
    value: 1240,
    items: [
      {
        item_id: "10-bamboo",
        item_name: "Bamboo",
        item_category: "tobacco",
        price: 310,
        quantity: 4
      }
    ]
  });
});

test("the receipt exposes only its public fields", async () => {
  createResponse = basketRecord();
  const { body } = await placeOrder(basketRequest(), deps());
  assert.deepEqual(Object.keys(body).sort(), ["notified", "ok", "receipt"]);
  assert.deepEqual(Object.keys(body.receipt).sort(), [
    "currency",
    "items",
    "transaction_id",
    "value"
  ]);
  for (const item of body.receipt.items) {
    assert.deepEqual(Object.keys(item).sort(), [
      "item_category",
      "item_id",
      "item_name",
      "price",
      "quantity"
    ]);
  }
  const json = JSON.stringify(body);
  for (const secret of [
    "Ivan",
    "Petrenko",
    "Kyiv",
    "Branch 1",
    "+380",
    "SALE",
    "key-1234567890",
    "numberOf",
    "discount",
    "odId"
  ]) {
    assert.equal(json.includes(secret), false, secret);
  }
});

test("a created order and its confirmed replay return the same receipt", async () => {
  createResponse = basketRecord();
  delete createResponse.data.createOrder.data.attributes.requestHash;
  const first = await placeOrder(basketRequest(), deps());
  lookupReturns(basketRecord().data.createOrder.data);
  const replay = await placeOrder(basketRequest(), deps());
  assert.equal(created().length, 1);
  assert.deepEqual(first.body.receipt, basketReceipt);
  assert.deepEqual(replay.body.receipt, first.body.receipt);
});

test("a create whose answer was lost is confirmed with the same receipt", async () => {
  let lookups = 0;
  lookupResponse = () => {
    lookups += 1;
    return lookups === 1
      ? noOrderFound
      : { data: { orders: { data: [basketRecord().data.createOrder.data] } } };
  };
  createResponse = () => {
    throw new Error("socket hang up");
  };
  const result = await placeOrder(basketRequest(), deps());
  assert.deepEqual(result, {
    status: 200,
    body: accepted(true, basketReceipt)
  });
});

test("an accepted order whose notification failed still returns its receipt", async (t) => {
  t.mock.method(console, "error", () => {});
  createResponse = basketRecord();
  const result = await placeOrder(
    basketRequest(),
    deps(
      {},
      {
        sendPart: async () => {
          throw refusedByTelegram();
        }
      }
    )
  );
  assert.deepEqual(result, {
    status: 200,
    body: accepted(false, basketReceipt)
  });
});

test("an order recorded as a JSON string returns the same receipt", async () => {
  createResponse = basketRecord({ order: JSON.stringify(basketLines) });
  const created = await placeOrder(basketRequest(), deps());
  assert.deepEqual(created.body.receipt, basketReceipt);
  lookupReturns(
    basketRecord({ order: JSON.stringify(basketLines) }).data.createOrder.data
  );
  const replay = await placeOrder(basketRequest(), deps());
  assert.deepEqual(replay.body.receipt, basketReceipt);
});

test("legacy lines fall back to the odId and omit an unknown category", async () => {
  createResponse = storedOrder({
    order: [
      {
        odId: 10,
        name: "Bamboo",
        price: 300,
        discount: 10,
        quantity: 2,
        numberOf: 3
      },
      {
        compositeId: "",
        odId: "20",
        name: "Coal",
        price: "155",
        discount: "0",
        quantity: "1",
        category: null
      },
      {
        compositeId: "30-legacy",
        odId: null,
        name: "Legacy",
        price: 99,
        quantity: 1,
        category: ""
      }
    ]
  });
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result.body.receipt, {
    transaction_id: "7",
    currency: "UAH",
    value: 794,
    items: [
      { item_id: "10", item_name: "Bamboo", price: 270, quantity: 2 },
      { item_id: "20", item_name: "Coal", price: 155, quantity: 1 },
      { item_id: "30-legacy", item_name: "Legacy", price: 99, quantity: 1 }
    ]
  });
});

test("a malformed recorded order is still accepted, without a receipt", async (t) => {
  t.mock.method(console, "error", () => {});
  const line = basketLines[0];
  const malformed = [
    "not json",
    "{}",
    null,
    {},
    [],
    [null],
    ["Bamboo"],
    [{ ...line, compositeId: undefined, odId: null }],
    [{ ...line, odId: 1.5, compositeId: 7 }],
    [{ ...line, compositeId: null, odId: 0 }],
    [{ ...line, compositeId: null, odId: 2147483648 }],
    [{ ...line, compositeId: null, odId: "9007199254740993" }],
    [{ ...line, compositeId: null, odId: "0x10" }],
    [{ ...line, compositeId: null, odId: "1e2" }],
    [{ ...line, compositeId: null, odId: "10-bamboo" }],
    [{ ...line, name: "" }],
    [{ ...line, price: "abc" }],
    [{ ...line, price: -1 }],
    [{ ...line, discount: 150 }],
    [{ ...line, discount: "half" }],
    [{ ...line, quantity: 0 }],
    [{ ...line, quantity: 1.5 }],
    [line, { ...line, quantity: undefined }]
  ];
  for (const order of malformed) {
    calls = [];
    messages = [];
    createResponse = storedOrder({ order });
    const result = await placeOrder(request(), deps());
    assert.equal(result.status, 200, JSON.stringify(order));
    assert.equal(result.body.ok, true);
    assert.equal(typeof result.body.notified, "boolean");
    assert.equal("receipt" in result.body, false, JSON.stringify(order));
  }
  createResponse = storedOrder();
  createResponse.data.createOrder.data.id = null;
  const unnamed = await placeOrder(request(), deps());
  assert.equal(unnamed.status, 200);
  assert.equal("receipt" in unnamed.body, false);
});

test("a numeric order id becomes a string transaction id", async () => {
  createResponse = storedOrder();
  createResponse.data.createOrder.data.id = 7;
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result.body.receipt, bambooReceipt);
});

test("a replay of a legacy order without a request hash is accepted without a receipt", async () => {
  for (const requestHash of [null, undefined, ""]) {
    lookupReturns(existingOrder({ requestHash }));
    const result = await placeOrder(request(), deps());
    assert.deepEqual(result, { status: 200, body: accepted(true, null) });
  }
});

test("conflicting, stale and unfinished retries return no receipt", async () => {
  const outcomes = [
    [existingOrder({ requestHash: hashOf([["10-bamboo", 3]]) }), 409],
    [existingOrder({ createdAt: "2025-12-31T00:00:00.000Z" }), 409],
    [existingOrder({ status: "Vikonano" }), 409],
    [existingOrder({ status: "Відправлено" }), 409],
    [existingOrder({ status: "Vidpravleno" }), 409],
    [existingOrder({ status: "Skasovano" }), 409],
    [existingOrder({ stockReserved: false }), 409]
  ];
  for (const [order, status] of outcomes) {
    lookupReturns(order);
    const result = await placeOrder(request(), deps());
    assert.equal(result.status, status);
    assert.equal("receipt" in result.body, false);
    assert.equal(JSON.stringify(result.body).includes("Bamboo"), false);
  }
  createResponse = {
    errors: [
      {
        message: "Promocode is not valid",
        extensions: { error: { details: { code: "PROMOCODE_INVALID" } } }
      }
    ]
  };
  lookupResponse = noOrderFound;
  const rejected = await placeOrder(request({ promocode: "BAD" }), deps());
  assert.deepEqual(rejected, {
    status: 422,
    body: { error: "PROMOCODE_INVALID" }
  });
});

const courierRequest = (overrides = {}) =>
  request({
    warehouses: undefined,
    deliveryType: "courier",
    street: "Khreshchatyk  St",
    house: " 22 ",
    apartment: "5",
    ...overrides
  });

const courierHash = (overrides = {}) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        items: [["10-bamboo", 2]],
        name: "Ivan",
        lastName: "Petrenko",
        city: "Kyiv",
        phone: "+380 67 123 45 67",
        deliveryType: "courier",
        street: "Khreshchatyk St",
        house: "22",
        apartment: "5",
        promocode: null,
        ...overrides
      })
    )
    .digest("hex");

test("a courier order stores the address instead of a branch and announces it", async () => {
  createResponse = storedOrder({
    department: null,
    deliveryType: "courier",
    street: "Khreshchatyk St",
    house: "22",
    apartment: "5",
    requestHash: courierHash()
  });
  const result = await placeOrder(
    courierRequest({ warehouses: "Ignored branch" }),
    deps()
  );
  assert.equal(result.status, 200);
  const { data } = created()[0].variables;
  assert.deepEqual(
    [
      data.deliveryType,
      data.street,
      data.house,
      data.apartment,
      data.department
    ],
    ["courier", "Khreshchatyk St", "22", "5", null]
  );
  assert.equal(data.requestHash, courierHash());
  assert.match(messages[0], /🚚 <b>Доставка:<\/b> кур'єр Нової пошти/);
  assert.match(
    messages[0],
    /🏠 <b>Адреса:<\/b> Khreshchatyk St, буд\. 22, кв\. 5/
  );
  assert.doesNotMatch(messages[0], /Відділення/);
});

test("the apartment is optional for a courier order and is stored empty", async () => {
  for (const apartment of [undefined, null, "  "]) {
    calls = [];
    await placeOrder(courierRequest({ apartment }), deps());
    const { data } = created()[0].variables;
    assert.equal(data.apartment, null);
    assert.equal(data.requestHash, courierHash({ apartment: null }));
  }
});

test("each delivery type requires its own address fields", async () => {
  const cases = [
    [courierRequest({ street: " ", house: undefined }), ["street", "house"]],
    [courierRequest({ house: "h".repeat(51) }), ["house"]],
    [courierRequest({ apartment: "a".repeat(51) }), ["apartment"]],
    [request({ warehouses: undefined }), ["warehouses"]],
    [request({ deliveryType: "warehouse", warehouses: "" }), ["warehouses"]],
    [request({ deliveryType: "drone" }), ["deliveryType"]]
  ];
  for (const [input, fields] of cases) {
    const result = await placeOrder(input, deps());
    assert.equal(result.status, 400, JSON.stringify(input));
    assert.deepEqual(result.body, { error: "INVALID_ORDER", fields });
  }
  assert.equal(created().length, 0);
});

test("an explicit branch delivery keeps the request hash of older checkouts", async () => {
  lookupReturns(existingOrder());
  const result = await placeOrder(
    request({ deliveryType: "warehouse", street: "Ignored" }),
    deps()
  );
  assert.equal(result.status, 200);
  assert.equal(created().length, 0);
});

test("a changed courier address makes the same key a conflict", async () => {
  lookupReturns(existingOrder({ requestHash: courierHash() }));
  for (const change of [
    { street: "Shevchenka St" },
    { house: "23" },
    { apartment: null },
    { deliveryType: "warehouse", warehouses: "Branch 1" }
  ]) {
    const result = await placeOrder(courierRequest(change), deps());
    assert.equal(result.status, 409, JSON.stringify(change));
    assert.equal(result.body.error, "IDEMPOTENCY_CONFLICT");
  }
  const same = await placeOrder(courierRequest(), deps());
  assert.equal(same.status, 200);
});

test("the courier message keeps the owner layout without an apartment", () => {
  const message = buildOrderMessage({
    firstName: "Ivan",
    lastName: "Petrenko",
    city: "Kyiv",
    phone: "+380 67 123 45 67",
    warehouse: null,
    deliveryType: "courier",
    street: "Khreshchatyk St",
    house: "22-A",
    apartment: null,
    items: [{ name: "Bamboo", price: 300, discount: 10, quantity: 2 }]
  });
  assert.ok(
    message.includes(`
    📞 <b>Телефон:</b> +380 67 123 45 67
    🚚 <b>Доставка:</b> кур'єр Нової пошти
    🏠 <b>Адреса:</b> Khreshchatyk St, буд. 22-A
    ----------------------`),
    message
  );
});

test("checkout registers the display snapshot with the stored product ids and price", async () => {
  const result = await placeOrder(request(), deps());
  assert.deepEqual(result.body, accepted(true));
  const [{ posts }] = cms.registered;
  const [post] = posts;
  assert.equal(posts.length, 1);
  assert.equal(post.text, messages[0]);
  assert.equal(post.snapshot?.version, 1);
  const [line] = post.snapshot.lines;
  assert.deepEqual(
    [line.id, line.compositeId, line.odId, line.position],
    [41, "10-bamboo", 10, 1]
  );
  assert.deepEqual(
    [line.name, line.quantity, line.price, line.discount],
    ["Bamboo", 2, 300, 10]
  );
  assert.doesNotMatch(JSON.stringify(result.body), /snapshot|titleLine/);
});

test("quoted orders include only the confirmation in the hash and the first merged line", async () => {
  const promoQuoteId = "a".repeat(64);
  const promocode = "WINTER";
  const items = [
    { compositeId: "20-coal", quantity: 1, promoQuoteId: "forged" },
    { compositeId: "10-bamboo", quantity: 2, purchasePrice: 1 },
    { compositeId: "20-coal", quantity: 1 }
  ];
  await placeOrder(request({ items, promocode, promoQuoteId }), deps());
  const { order, requestHash } = created()[0].variables.data;
  assert.deepEqual(order, [
    { compositeId: "20-coal", odId: 20, quantity: 2, promoQuoteId },
    { compositeId: "10-bamboo", odId: 10, quantity: 2 }
  ]);
  assert.equal(
    requestHash,
    hashOf(
      [
        ["10-bamboo", 2],
        ["20-coal", 2]
      ],
      { promocode, promoQuoteId }
    )
  );
  lookupReturns(
    existingOrder({ requestHash, notifiedAt: "2026-01-02T03:04:05.000Z" })
  );
  catalogue = { uk: [], ru: [] };
  assert.equal(
    (
      await placeOrder(
        request({ items, promocode, promoQuoteId, replayOnly: true }),
        deps()
      )
    ).status,
    200
  );
  for (const different of ["b".repeat(64), undefined]) {
    const response = await placeOrder(
      request({ items, promocode, promoQuoteId: different }),
      deps()
    );
    assert.equal(response.body.error, "IDEMPOTENCY_CONFLICT");
  }
  assert.equal(created().length, 1);
});

test("quoted attempts need a code and a valid confirmation and never create during a lookup-only retry", async () => {
  for (const promoQuoteId of [null, 123, "a", "G".repeat(64), "a".repeat(65)]) {
    assert.equal(
      (await placeOrder(request({ promocode: "WINTER", promoQuoteId }), deps()))
        .status,
      400
    );
  }
  assert.equal(
    (await placeOrder(request({ promoQuoteId: "a".repeat(64) }), deps()))
      .status,
    400
  );
  assert.deepEqual(calls, []);
  const answer = await placeOrder(request({ replayOnly: true }), deps());
  assert.deepEqual(answer, { status: 409, body: { error: "ORDER_NOT_FOUND" } });
  assert.deepEqual(created(), []);
  assert.equal(calls.length, 1);
});

test("quoted price changes are definitive and require a fresh order confirmation", async () => {
  const { shouldKeepIdempotencyKey } = load(
    resolve(src, "utils/helpers/shouldKeepIdempotencyKey.ts")
  );
  createResponse = {
    errors: [
      {
        extensions: {
          error: { details: { code: "PROMOCODE_CHANGED", purchasePrice: 200 } }
        }
      }
    ]
  };
  const result = await placeOrder(
    request({ promocode: "WINTER", promoQuoteId: "a".repeat(64) }),
    deps()
  );
  assert.deepEqual(result, {
    status: 409,
    body: { error: "PROMOCODE_CHANGED" }
  });
  assert.equal(
    shouldKeepIdempotencyKey(result.status, result.body.error),
    false
  );
  assert.deepEqual(messages, []);
  assert.equal(created().length, 1);
  assert.equal(
    calls.filter(({ text }) => text.includes("GetOrderByKey")).length,
    1
  );
});

test("a legacy cost lookup after staff edits returns the original receipt without added lines", async () => {
  const confirmation = { promocode: "WINTER", promoQuoteId: "a".repeat(64) };
  const original = {
    compositeId: "10-bamboo",
    name: "Bamboo",
    price: 123.45,
    discount: 0,
    quantity: 2,
    promoPricing: { status: "cost", packingKop: 2000 }
  };
  const extra = {
    ...original,
    compositeId: "20-coal",
    quantity: 1,
    added: true
  };
  const requestHash = hashOf([["10-bamboo", 2]], confirmation);
  for (const originalItems of [
    [original, extra],
    JSON.stringify([original, extra])
  ]) {
    lookupReturns(
      existingOrder({
        requestHash,
        notifiedAt: "2026-01-02T03:04:05.000Z",
        order: [extra],
        originalItems
      })
    );
    const replay = await placeOrder(
      request({ ...confirmation, replayOnly: true }),
      deps()
    );
    assert.equal(replay.status, 200);
    assert.equal(replay.body.receipt.value, 266.9);
    assert.equal(replay.body.receipt.packing, 20);
    assert.deepEqual(replay.body.receipt.items, [
      {
        item_id: original.compositeId,
        item_name: "Bamboo",
        price: 123.45,
        quantity: 2
      }
    ]);
  }
  assert.equal(created().length, 0);
});
