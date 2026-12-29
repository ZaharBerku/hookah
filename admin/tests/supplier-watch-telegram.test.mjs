import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { TelegramError, botTokenOf, createTelegramClient, readTarget, sendRunReport, timeoutMsOf } = require("../src/supplier-watch/telegram.js");
const shared = require("../src/telegram/client.js");
const { groupTargetsOf } = require("../src/telegram/group-settings.js");
const { MESSAGE_LIMIT } = require("../src/supplier-watch/report.js");

const TOKEN = "123456:secret-bot-token";

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const fakeStrapi = ({ chatId = "-100777", threadId, token = TOKEN, timeoutMs = 1000, settings = true } = {}) => {
  const logs = [];
  const config = { "supplier-watch.telegramBotToken": token, "supplier-watch.telegramTimeoutMs": timeoutMs };
  const row = { telegramChatId: chatId, reviewsThreadId: 31, ...(threadId !== undefined && { telegramThreadId: threadId }) };
  return {
    logs,
    config: { get: (key, fallback) => config[key] ?? fallback },
    documents: () => ({ findFirst: async () => (settings ? row : null) }),
    log: {
      info: (message) => logs.push(["info", message]),
      warn: (message) => logs.push(["warn", message]),
      error: (message) => logs.push(["error", message]),
    },
  };
};

const runResult = (lines = 0) => ({
  supplier: { documentId: "s1", name: "Kalyanchik" },
  mode: "apply",
  status: "ok",
  reason: null,
  crawl: {
    status: "ok",
    partialRun: false,
    missesCounted: true,
    bannedListings: [],
    watches: [
      {
        watch: { documentId: "w1", title: "Hornet" },
        status: "ok",
        counts: { listed: 3 },
        newItems: Array.from({ length: lines }, (_, index) => ({ name: `Новий ${index} ${"x".repeat(400)}`, price: 100, url: `https://opt.example/${index}/` })),
        goneItems: [],
        returnedItems: [],
        linkedItems: [],
        errors: [],
      },
    ],
  },
  apply: { changes: [], warnings: [], heldBack: [], excluded: [] },
});

describe("group bot targets", () => {
  test("missing settings leave the chat and both topics unset", () => {
    const empty = { chatId: null, reportThreadId: null, reviewsThreadId: null };
    assert.deepEqual(groupTargetsOf(null), empty);
    assert.deepEqual(groupTargetsOf(), empty);
  });

  test("report and review topics each preserve zero independently of the chat", () => {
    assert.deepEqual(
      groupTargetsOf({ telegramChatId: " -100777 ", telegramThreadId: 42, reviewsThreadId: 0 }),
      { chatId: "-100777", reportThreadId: 42, reviewsThreadId: 0 }
    );
    assert.deepEqual(
      groupTargetsOf({ telegramChatId: " ", telegramThreadId: 0, reviewsThreadId: 31 }),
      { chatId: null, reportThreadId: 0, reviewsThreadId: 31 }
    );
  });

  test("invalid or absent topics never inherit the other topic", () => {
    for (const invalid of [null, undefined, "12", 1.5]) {
      assert.deepEqual(
        groupTargetsOf({ telegramThreadId: invalid, reviewsThreadId: 31 }),
        { chatId: null, reportThreadId: null, reviewsThreadId: 31 }
      );
      assert.deepEqual(
        groupTargetsOf({ telegramThreadId: 42, reviewsThreadId: invalid }),
        { chatId: null, reportThreadId: 42, reviewsThreadId: null }
      );
    }
  });
});

describe("supplier watch Telegram client", () => {
  test("is the client every bot shares", () => {
    assert.equal(createTelegramClient, shared.createTelegramClient);
    assert.equal(TelegramError, shared.TelegramError);
  });

  test("the group bot trims its token and falls back to the client timeout for zero", () => {
    const configured = fakeStrapi({ token: ` ${TOKEN} `, timeoutMs: "2500" });
    assert.equal(botTokenOf(configured), TOKEN);
    assert.equal(timeoutMsOf(configured), 2500);
    const empty = fakeStrapi({ token: " ", timeoutMs: 0 });
    assert.equal(botTokenOf(empty), "");
    assert.equal(timeoutMsOf(empty), shared.DEFAULT_TIMEOUT_MS);
  });

  test("the report target keeps topic zero and never falls back to the reviews topic", async () => {
    assert.deepEqual(await readTarget(fakeStrapi({ chatId: " -100777 ", threadId: 0 })), { chatId: "-100777", threadId: 0 });
    assert.deepEqual(await readTarget(fakeStrapi({ chatId: 0, threadId: "42" })), { chatId: null, threadId: null });
    assert.deepEqual(await readTarget(fakeStrapi({ chatId: " ", threadId: null })), { chatId: null, threadId: null });
    assert.deepEqual(await readTarget(fakeStrapi({ settings: false })), { chatId: null, threadId: null });
  });

  test("a bot is known by the public part of its token", () => {
    assert.equal(shared.botIdOf(TOKEN), "123456");
    assert.equal(shared.botIdOf(""), null);
    assert.equal(shared.botIdOf("secret"), null);
  });

  test("posts plain text to the Bot API sendMessage method", async () => {
    const calls = [];
    const client = createTelegramClient({
      token: TOKEN,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return json(200, { ok: true, result: { message_id: 1 } });
      },
    });
    await client.sendMessage("-100777", "Привіт");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    assert.equal(calls[0].init.method, "POST");
    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(body, { chat_id: "-100777", text: "Привіт", link_preview_options: { is_disabled: true } });
    assert.equal(Object.hasOwn(body, "parse_mode"), false);
    assert.ok(calls[0].init.signal instanceof AbortSignal);
  });

  test("errors never contain the token", async () => {
    const echoing = createTelegramClient({
      token: TOKEN,
      fetchImpl: async () => json(401, { ok: false, description: `Unauthorized for bot${TOKEN}` }),
    });
    await assert.rejects(echoing.sendMessage("1", "x"), (error) => {
      assert.ok(error instanceof TelegramError);
      assert.equal(error.status, 401);
      assert.doesNotMatch(error.message, /secret-bot-token/);
      assert.match(error.message, /HTTP 401/);
      return true;
    });

    const unreachable = createTelegramClient({
      token: TOKEN,
      fetchImpl: async (url) => {
        throw new TypeError(`fetch failed: ${url}`);
      },
    });
    await assert.rejects(unreachable.sendMessage("1", "x"), (error) => {
      assert.doesNotMatch(error.message, /secret-bot-token/);
      assert.equal(error.message, "Telegram is unreachable");
      return true;
    });

    const timeout = createTelegramClient({
      token: TOKEN,
      fetchImpl: async () => {
        throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
      },
    });
    await assert.rejects(timeout.sendMessage("1", "x"), /timed out/);
  });

  test("a report without a token or chat is logged and skipped", async () => {
    let fetched = 0;
    const fetchImpl = async () => {
      fetched += 1;
      return json(200, { ok: true });
    };
    for (const strapi of [fakeStrapi({ token: "" }), fakeStrapi({ chatId: "" }), fakeStrapi({ settings: false })]) {
      const outcome = await sendRunReport({ strapi, result: runResult(), fetchImpl });
      assert.deepEqual(outcome, { sent: false, reason: "not-configured", messages: 0 });
      assert.equal(strapi.logs.length, 1);
      assert.match(strapi.logs[0][1], /not sent/);
    }
    assert.equal(fetched, 0);
  });

  test("a long report is sent as several messages to the settings chat", async () => {
    const sent = [];
    const strapi = fakeStrapi();
    const outcome = await sendRunReport({
      strapi,
      result: runResult(15),
      fetchImpl: async (url, init) => {
        sent.push(JSON.parse(init.body));
        return json(200, { ok: true, result: {} });
      },
    });
    assert.equal(outcome.sent, true);
    assert.ok(outcome.messages > 1);
    assert.equal(sent.length, outcome.messages);
    for (const message of sent) {
      assert.equal(message.chat_id, "-100777");
      assert.ok(message.text.length <= MESSAGE_LIMIT);
    }
  });

  test("splits a long change list without dropping purchase updates", async () => {
    const result = runResult();
    result.apply.changes = Array.from({ length: 90 }, (_, index) => ({
      productName: `Шланг Hornet ${index} ${"x".repeat(35)}`,
      field: "purchasePrice",
      from: 125,
      to: 130,
      status: "applied",
    }));
    const sent = [];
    const outcome = await sendRunReport({
      strapi: fakeStrapi(),
      result,
      fetchImpl: async (_url, init) => {
        sent.push(JSON.parse(init.body).text);
        return json(200, { ok: true });
      },
    });
    assert.equal(outcome.sent, true);
    assert.ok(sent.length > 1);
    assert.ok(sent.every((message) => message.length <= MESSAGE_LIMIT));
    assert.deepEqual(sent.join("\n").split("\n"), [
      "Kalyanchik: 90 змін",
      ...result.apply.changes.map(({ productName }) => `• ${productName}: закупка 125 → 130 грн`),
    ]);
  });

  test("a thread id sends every report message to that forum topic", async () => {
    const sent = [];
    const outcome = await sendRunReport({
      strapi: fakeStrapi({ threadId: 42 }),
      result: runResult(15),
      fetchImpl: async (url, init) => {
        sent.push(JSON.parse(init.body));
        return json(200, { ok: true, result: {} });
      },
    });
    assert.equal(outcome.sent, true);
    assert.ok(sent.length > 1);
    for (const message of sent) {
      assert.equal(message.chat_id, "-100777");
      assert.equal(message.message_thread_id, 42);
    }
  });

  test("without a thread id the request has no message_thread_id", async () => {
    for (const threadId of [undefined, null]) {
      const sent = [];
      await sendRunReport({
        strapi: fakeStrapi({ threadId }),
        result: runResult(),
        fetchImpl: async (url, init) => {
          sent.push(JSON.parse(init.body));
          return json(200, { ok: true, result: {} });
        },
      });
      assert.ok(sent.length > 0);
      for (const message of sent) assert.equal(Object.hasOwn(message, "message_thread_id"), false);
    }
  });

  test("a failed send is logged without the token and does not throw", async () => {
    const strapi = fakeStrapi();
    const outcome = await sendRunReport({
      strapi,
      result: runResult(),
      fetchImpl: async () => json(400, { ok: false, description: `chat not found ${TOKEN}` }),
    });
    assert.equal(outcome.sent, false);
    assert.equal(outcome.reason, "error");
    assert.doesNotMatch(outcome.error, /secret-bot-token/);
    assert.equal(strapi.logs.length, 1);
    assert.doesNotMatch(strapi.logs[0][1], /secret-bot-token/);
  });
});
