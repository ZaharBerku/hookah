import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const TOKEN = "123456:SECRET-token_value";
const CHANNEL = "-1001234567890";

const telegram = load(resolve(src, "lib/telegram.ts"));
const realFetch = globalThis.fetch;
const savedEnv = {
  token: process.env.ORDER_TELEGRAM_BOT_TOKEN,
  channel: process.env.ORDER_TELEGRAM_CHANNEL_ID
};
let calls;
let responder;

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });

beforeEach(() => {
  process.env.ORDER_TELEGRAM_BOT_TOKEN = TOKEN;
  process.env.ORDER_TELEGRAM_CHANNEL_ID = CHANNEL;
  calls = [];
  let nextId = 100;
  responder = async () =>
    jsonResponse({ ok: true, result: { message_id: nextId++ } });
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return responder(calls.length, init);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [key, name] of [
    ["token", "ORDER_TELEGRAM_BOT_TOKEN"],
    ["channel", "ORDER_TELEGRAM_CHANNEL_ID"]
  ]) {
    if (savedEnv[key] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[key];
  }
});

test("the send budget is 8 seconds", () => {
  assert.equal(telegram.NOTIFY_TIMEOUT_MS, 8000);
});

test("one message is sent and its id returned", async () => {
  assert.equal(await telegram.sendTelegramMessage("one"), 100);
  assert.deepEqual(
    calls.map(({ body }) => body.text),
    ["one"]
  );
});

test("a part goes to sendMessage with the channel, HTML and no link preview", async () => {
  await telegram.sendTelegramMessage("<b>hi</b>");
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `https://api.telegram.org/bot${TOKEN}/sendMessage`
  );
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.cache, "no-store");
  assert.deepEqual(calls[0].body, {
    chat_id: CHANNEL,
    text: "<b>hi</b>",
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true }
  });
});

test("a rejected request reports the status without echoing the description", async () => {
  responder = async () =>
    jsonResponse(
      {
        ok: false,
        error_code: 400,
        description: `Bad Request: can't parse entities at ${TOKEN}`
      },
      400
    );
  await assert.rejects(telegram.sendTelegramMessage("x"), (error) => {
    assert.match(error.message, /400/);
    assert.equal(error.notSent, true);
    assert.doesNotMatch(error.message, /can't parse entities/);
    assert.ok(!error.message.includes(TOKEN));
    assert.ok(!error.message.includes("SECRET"));
    return true;
  });
});

test("a transport error never quotes the request or the buyer", async () => {
  responder = async () => {
    throw new TypeError(
      `fetch failed: https://api.telegram.org/bot${TOKEN}/sendMessage private-buyer`,
      { cause: { code: "private-code", detail: "private-buyer" } }
    );
  };
  await assert.rejects(telegram.sendTelegramMessage("x"), (error) => {
    assert.match(error.message, /fetch failed/);
    assert.doesNotMatch(error.message, /private/);
    assert.ok(!error.message.includes(TOKEN));
    return true;
  });
});

test("only a failure that rules the message out is reported as not sent", async () => {
  const refusal = (status) => async () =>
    jsonResponse({ ok: false, description: "refused" }, status);
  const broken = (code) => async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code } });
  };
  const cases = [
    [refusal(400), true],
    [refusal(403), true],
    [refusal(429), true],
    [refusal(500), false],
    [broken("ENOTFOUND"), true],
    [broken("ECONNREFUSED"), true],
    [broken("UND_ERR_CONNECT_TIMEOUT"), true],
    [broken("ECONNRESET"), false],
    [broken("UND_ERR_SOCKET"), false],
    [async () => new Response("", { status: 404 }), false],
    [async () => new Response("<html>", { status: 502 }), false],
    [async () => new Response("<html>", { status: 200 }), false],
    [async () => jsonResponse({ ok: true, result: {} }), false]
  ];
  for (const [index, [answer, notSent]] of cases.entries()) {
    responder = answer;
    await assert.rejects(telegram.sendTelegramMessage("x"), (error) => {
      assert.equal(error.name, "TelegramSendError");
      assert.equal(error.notSent, notSent, `case ${index}`);
      return true;
    });
  }
  assert.equal(calls.length, cases.length);
});

test("an ok:false answer with a 2xx status is a failure", async () => {
  responder = async () => jsonResponse({ ok: false, description: "nope" });
  await assert.rejects(telegram.sendTelegramMessage("x"), (error) => {
    assert.equal(error.notSent, true);
    assert.match(error.message, /200/);
    assert.doesNotMatch(error.message, /nope/);
    return true;
  });
});

test("an answer without a message id is a failure", async () => {
  responder = async () => jsonResponse({ ok: true, result: {} });
  await assert.rejects(telegram.sendTelegramMessage("x"), /message_id/);
});

test("a non-JSON answer is a failure that names the status", async () => {
  responder = async () =>
    new Response("<html>bad gateway</html>", { status: 502 });
  await assert.rejects(telegram.sendTelegramMessage("x"), /\(502\)/);
});

test("a deadline that fires while the answer is read is reported as a timeout", async () => {
  responder = (count, init) =>
    new Response(
      new ReadableStream({
        start(controller) {
          init.signal.addEventListener("abort", () =>
            controller.error(init.signal.reason)
          );
        }
      }),
      { status: 200 }
    );
  await assert.rejects(telegram.sendTelegramMessage("x", 30), /timed out/);
});

test("a request over its time is aborted and its outcome stays unknown", async () => {
  responder = (count, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    });
  const startedAt = Date.now();
  await assert.rejects(telegram.sendTelegramMessage("a", 50), {
    message: "Telegram request timed out",
    notSent: false
  });
  assert.ok(Date.now() - startedAt < 1000);
  assert.equal(calls.length, 1);
});

test("a missing channel is a configuration error and nothing is sent", async () => {
  delete process.env.ORDER_TELEGRAM_CHANNEL_ID;
  await assert.rejects(
    telegram.sendTelegramMessage("lost"),
    (error) =>
      error.notSent &&
      /ORDER_TELEGRAM_CHANNEL_ID is not configured/.test(error.message)
  );
  assert.equal(calls.length, 0);
});

test("a missing token is a configuration error and nothing is sent", async () => {
  delete process.env.ORDER_TELEGRAM_BOT_TOKEN;
  await assert.rejects(
    telegram.sendTelegramMessage("lost"),
    (error) =>
      error.notSent &&
      /ORDER_TELEGRAM_BOT_TOKEN is not configured/.test(error.message)
  );
  assert.equal(calls.length, 0);
});

test("telegramConfigured needs both variables", () => {
  assert.equal(telegram.telegramConfigured(), true);
  delete process.env.ORDER_TELEGRAM_CHANNEL_ID;
  assert.equal(telegram.telegramConfigured(), false);
  process.env.ORDER_TELEGRAM_CHANNEL_ID = CHANNEL;
  delete process.env.ORDER_TELEGRAM_BOT_TOKEN;
  assert.equal(telegram.telegramConfigured(), false);
});

test("a stored cost order keeps its packing terms only in the immutable snapshot", async () => {
  const { buildStoredOrderPosts } = load(resolve(src, "lib/orderNotifier.ts"));
  const item = {
    compositeId: "private-id",
    name: "Coal",
    price: "123.45",
    quantity: "2",
    discount: "0",
    promoPricing: { status: "cost", packingKop: 2000 }
  };
  const stored = {
    name: "Buyer",
    phoneNumber: "+380000000000",
    address: "City",
    promocode: "COST & <pack>",
    order: [item]
  };
  const [post] = buildStoredOrderPosts(stored, "15");
  assert.deepEqual(
    buildStoredOrderPosts({ ...stored, order: JSON.stringify([item]) }, "15"),
    [post]
  );
  assert.equal(post.snapshot.version, 2);
  assert.deepEqual(post.snapshot.lines[0].promoPricing, item.promoPricing);
  item.promoPricing.packingKop = 0;
  assert.equal(post.snapshot.lines[0].promoPricing.packingKop, 2000);
  assert.ok(Object.isFrozen(post.snapshot.lines[0].promoPricing));
  await telegram.sendTelegramMessage(post.text);
  assert.match(
    calls[0].body.text,
    /COST &amp; &lt;pack&gt; \(за закупівельною ціною\)/
  );
  assert.match(calls[0].body.text, /Пакування:<\/b> 20 грн/);
  assert.match(calls[0].body.text, /До сплати:<\/b> 266\.90 грн/);
  assert.doesNotMatch(
    calls[0].body.text,
    /0%|private-id|promoPricing|packingKop/
  );
});

test("the product ids of a post stay out of the message to Telegram", async () => {
  const { buildStoredOrderPosts } = load(resolve(src, "lib/orderNotifier.ts"));
  const order = Array.from({ length: 20 }, (_, index) => ({
    compositeId: `private-id-${index}`,
    odId: String(index + 1),
    id: 1000 + index,
    name: "A & <B>",
    price: "120",
    quantity: "1"
  }));
  const parts = buildStoredOrderPosts(
    {
      name: "Buyer",
      phoneNumber: "+380000000000",
      address: "City",
      order: JSON.stringify(order)
    },
    "15"
  );
  assert.ok(parts.length > 1);
  const [{ odId, discount, price, quantity, name }] = parts[0].snapshot.lines;
  assert.deepEqual(
    [odId, discount, price, quantity, name],
    [1, 0, 120, 1, "A & <B>"]
  );
  for (const { text } of parts) await telegram.sendTelegramMessage(text);
  assert.deepEqual(
    calls.map(({ body }) => body.text),
    parts.map(({ text }) => text)
  );
  assert.doesNotMatch(
    JSON.stringify(calls.map(({ body }) => body)),
    /snapshot|private-id/
  );
  assert.match(calls[0].body.text, /A &amp; &lt;B&gt;/);
});
