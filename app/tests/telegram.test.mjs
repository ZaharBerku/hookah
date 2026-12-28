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

test("every part is sent in order and its message id returned", async () => {
  const posts = await telegram.sendTelegramMessages(["one", "two", "three"]);
  assert.deepEqual(posts, [
    { messageId: 100, text: "one" },
    { messageId: 101, text: "two" },
    { messageId: 102, text: "three" }
  ]);
  assert.deepEqual(
    calls.map(({ body }) => body.text),
    ["one", "two", "three"]
  );
});

test("a part goes to sendMessage with the channel, HTML and no link preview", async () => {
  await telegram.sendTelegramMessages(["<b>hi</b>"]);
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

test("a rejected request throws the status and description without the token", async () => {
  responder = async () =>
    jsonResponse(
      {
        ok: false,
        error_code: 400,
        description: `Bad Request: can't parse entities at ${TOKEN}`
      },
      400
    );
  await assert.rejects(telegram.sendTelegramMessages(["x"]), (error) => {
    assert.match(error.message, /400/);
    assert.match(error.message, /can't parse entities/);
    assert.ok(!error.message.includes(TOKEN));
    assert.ok(!error.message.includes("SECRET"));
    return true;
  });
});

test("a transport error that quotes the request url loses the token", async () => {
  responder = async () => {
    throw new TypeError(
      `fetch failed: https://api.telegram.org/bot${TOKEN}/sendMessage`
    );
  };
  await assert.rejects(telegram.sendTelegramMessages(["x"]), (error) => {
    assert.match(error.message, /fetch failed/);
    assert.ok(!error.message.includes(TOKEN));
    return true;
  });
});

test("a failing second part throws and sends nothing after it", async () => {
  responder = async (count) =>
    count === 2
      ? jsonResponse({ ok: false, description: "Too Many Requests" }, 429)
      : jsonResponse({ ok: true, result: { message_id: count } });
  await assert.rejects(
    telegram.sendTelegramMessages(["a", "b", "c"]),
    /429.*Too Many Requests/
  );
  assert.equal(calls.length, 2);
});

test("an ok:false answer with a 2xx status is a failure", async () => {
  responder = async () => jsonResponse({ ok: false, description: "nope" });
  await assert.rejects(telegram.sendTelegramMessages(["x"]), /nope/);
});

test("an answer without a message id is a failure", async () => {
  responder = async () => jsonResponse({ ok: true, result: {} });
  await assert.rejects(telegram.sendTelegramMessages(["x"]), /message_id/);
});

test("a non-JSON answer is a failure that names the status", async () => {
  responder = async () =>
    new Response("<html>bad gateway</html>", { status: 502 });
  await assert.rejects(
    telegram.sendTelegramMessages(["x"]),
    /\(502\): no description/
  );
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
  await assert.rejects(telegram.sendTelegramMessages(["x"], 30), /timed out/);
});

test("the budget covers all parts together and aborts the request in flight", async () => {
  responder = (count, init) =>
    count === 1
      ? jsonResponse({ ok: true, result: { message_id: 1 } })
      : new Promise((_, reject) => {
          init.signal.addEventListener("abort", () =>
            reject(init.signal.reason)
          );
        });
  const startedAt = Date.now();
  await assert.rejects(
    telegram.sendTelegramMessages(["a", "b", "c"], 50),
    /timed out/
  );
  assert.ok(Date.now() - startedAt < 1000);
  assert.equal(calls.length, 2);
});

test("a missing channel is a configuration error and nothing is sent", async () => {
  delete process.env.ORDER_TELEGRAM_CHANNEL_ID;
  await assert.rejects(
    telegram.sendTelegramMessages(["lost"]),
    /ORDER_TELEGRAM_CHANNEL_ID is not configured/
  );
  assert.equal(calls.length, 0);
});

test("a missing token is a configuration error and nothing is sent", async () => {
  delete process.env.ORDER_TELEGRAM_BOT_TOKEN;
  await assert.rejects(
    telegram.sendTelegramMessages(["lost"]),
    /ORDER_TELEGRAM_BOT_TOKEN is not configured/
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

test("display snapshots reach registration alongside the sent part but never go to Telegram", async () => {
  const { buildStoredOrderPosts } = load(resolve(src, "lib/placeOrder.ts"));
  const parts = buildStoredOrderPosts({
    name: "Buyer", phoneNumber: "+380000000000", address: "City",
    order: JSON.stringify(Array.from({ length: 20 }, (_, i) => ({
      compositeId: `private-id-${i}`, odId: String(i + 1), id: 1000 + i,
      name: "A & <B>", price: "120", quantity: "1"
    })))
  }, "15");
  assert.ok(parts.length > 1);
  const sent = await telegram.sendTelegramMessages(parts);
  assert.deepEqual(sent, parts.map((part, i) => ({ messageId: 100 + i, ...part })));
  assert.equal(sent[0].snapshot.lines[0].odId, 1);
  assert.equal(sent[0].snapshot.lines[0].discount, 0);
  assert.equal(sent[0].snapshot.lines[0].price, 120);
  assert.equal(sent[0].snapshot.lines[0].quantity, 1);
  assert.equal(sent[0].snapshot.lines[0].name, "A & <B>");
  assert.deepEqual(calls.map(({ body }) => body.text), parts.map(({ text }) => text));
  assert.doesNotMatch(JSON.stringify(calls.map(({ body }) => body)), /snapshot|private-id/);
  assert.match(calls[0].body.text, /A &amp; &lt;B&gt;/);
});
