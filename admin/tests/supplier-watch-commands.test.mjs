import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  MAX_COMMAND_AGE_MS,
  createCommandPoller,
  parseCommand,
  startCommandPoller,
  stopCommandPoller,
} = require("../src/supplier-watch/commands.js");
const { findItemsByUrl } = require("../src/supplier-watch/item-commands.js");
const { createTelegramClient } = require("../src/supplier-watch/telegram.js");
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
} = require("../src/supplier-watch/content-types.js");

const TOKEN = "123456:secret-bot-token";
const CHAT = -100777;
const NOW = new Date("2026-12-09T10:00:00.000Z");
const ADMIN = 1;
const MEMBER = 2;
const minutesAgo = (minutes) => new Date(NOW.getTime() - minutes * 60 * 1000).toISOString();

const createBot = ({ username = "HookahWatchBot", statuses = { [ADMIN]: "administrator", [MEMBER]: "member" } } = {}) => {
  const calls = [];
  const batches = [];
  let failure = null;
  const ok = (result) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
  const respond = (method, body) => {
    if (method === "getMe") return ok({ id: 99, is_bot: true, username });
    if (method === "getUpdates") return ok(batches.shift() ?? []);
    if (method === "getChatMember") return ok({ status: statuses[body.user_id] ?? "left" });
    if (method === "sendMessage") return ok({ message_id: calls.length });
    return ok(true);
  };
  const fetchImpl = async (url, init) => {
    const method = url.split("/").at(-1);
    const body = JSON.parse(init.body);
    calls.push({ url, method, body });
    return failure ? failure(method, body, respond) : respond(method, body);
  };
  return {
    calls,
    client: createTelegramClient({ token: TOKEN, fetchImpl }),
    fetchImpl,
    queue: (...updates) => batches.push(updates),
    fail: (handler) => {
      failure = handler;
    },
    sent: () => calls.filter((call) => call.method === "sendMessage").map((call) => call.body),
    of: (method) => calls.filter((call) => call.method === method),
  };
};

let nextUpdateId = 500;
const update = ({ text, chat = CHAT, from = ADMIN, thread = null, date = NOW, senderChat = null, messageId = 10 }) => ({
  update_id: (nextUpdateId += 1),
  message: {
    message_id: messageId,
    chat: { id: chat, type: "supergroup", is_forum: true },
    ...(from !== null && { from: { id: from, is_bot: false, first_name: "Test" } }),
    ...(senderChat && { sender_chat: senderChat }),
    ...(thread !== null && { message_thread_id: thread, is_topic_message: true }),
    date: Math.floor(date.getTime() / 1000),
    text,
  },
});

const fakeStrapi = ({ suppliers = [], settings = {} } = {}) => {
  const logs = [];
  const row = { id: 1, telegramChatId: String(CHAT), telegramThreadId: 5, telegramUpdateOffset: null, ...settings };
  const log = (level) => (message) => logs.push([level, String(message)]);
  return {
    logs,
    row,
    suppliers,
    config: { get: (key, fallback) => fallback },
    log: { info: log("info"), warn: log("warn"), error: log("error") },
    db: {
      query: (uid) =>
        uid === SUPPLIER_WATCH_SETTINGS_UID
          ? {
              findOne: async () => ({ ...row }),
              update: async ({ data }) => Object.assign(row, data),
            }
          : { findMany: async () => suppliers.map((supplier) => ({ ...supplier })) },
    },
  };
};

const supplier = (fields) => ({
  documentId: fields.name.toLowerCase(),
  enabled: true,
  mode: "report",
  intervalDays: 7,
  runHour: 3,
  lastRunAt: null,
  lastRunStatus: null,
  lastRunSummary: null,
  lastScheduledRunAt: null,
  lastScheduledRunStatus: null,
  ...fields,
});

const setup = ({ suppliers = [], settings, bot = createBot(), cooldownMs, gate = Promise.resolve() } = {}) => {
  const strapi = fakeStrapi({ suppliers, settings });
  const runs = [];
  const poller = createCommandPoller({
    strapi,
    client: bot.client,
    token: TOKEN,
    now: () => NOW,
    ...(cooldownMs === undefined ? {} : { cooldownMs }),
    runOne: async (target) => {
      runs.push(target.documentId);
      await gate;
      return { result: { status: "ok" } };
    },
  });
  return { strapi, bot, poller, runs };
};

describe("supplier watch command parsing", () => {
  test("reads /command, /command@bot and arguments", () => {
    assert.deepEqual(parseCommand("/check", "HookahWatchBot"), { name: "check", args: "" });
    assert.deepEqual(parseCommand("/check@hookahwatchbot  Kalyanchik Opt ", "HookahWatchBot"), { name: "check", args: "Kalyanchik Opt" });
    assert.deepEqual(parseCommand("/STATUS", null), { name: "status", args: "" });
    assert.equal(parseCommand("/check@OtherBot", "HookahWatchBot"), null, "a command for another bot");
    assert.equal(parseCommand("/check@HookahWatchBot", null), null, "an addressed command before the bot name is known");
    assert.equal(parseCommand("check", "HookahWatchBot"), null);
    assert.equal(parseCommand(undefined, "HookahWatchBot"), null);
  });
});

describe("supplier watch Telegram commands", () => {
  test("persists the update offset and resumes from it after a restart", async () => {
    const { strapi, bot, poller } = setup();
    bot.queue(update({ text: "hello" }), update({ text: "/help" }));
    await poller.poll();
    const first = bot.of("getUpdates");
    assert.equal(Object.hasOwn(first[0].body, "offset"), false, "no offset before the first update");
    assert.deepEqual(first[0].body.allowed_updates, ["message"]);
    assert.equal(strapi.row.telegramUpdateOffset, nextUpdateId + 1);

    await poller.poll();
    assert.equal(bot.of("getUpdates")[1].body.offset, nextUpdateId + 1);

    const restarted = createCommandPoller({ strapi, client: bot.client, token: TOKEN, now: () => NOW });
    await restarted.poll();
    assert.equal(bot.of("getUpdates")[2].body.offset, nextUpdateId + 1, "a new process reads the saved offset");

    strapi.row.telegramUpdateOffset = 3;
    await poller.poll();
    assert.equal(bot.of("getUpdates")[3].body.offset, nextUpdateId + 1, "an older saved offset never moves it back");
  });

  test("registers the commands for the report chat once", async () => {
    const { bot, poller } = setup();
    await poller.poll();
    await poller.poll();
    assert.equal(bot.of("getMe").length, 1);
    const registered = bot.of("setMyCommands");
    assert.equal(registered.length, 1);
    assert.deepEqual(registered[0].body.scope, { type: "chat_administrators", chat_id: String(CHAT) });
    assert.deepEqual(registered[0].body.commands.map((entry) => entry.command), ["check", "status", "ignore", "unignore", "ban", "unban", "reviews", "help"]);
    assert.ok(registered[0].body.commands.every((entry) => entry.description.length <= 256));
  });

  test("does not poll until the chat is configured", async () => {
    const { bot, poller } = setup({ settings: { telegramChatId: null } });
    await poller.poll();
    assert.deepEqual(bot.calls, []);
  });

  test("ignores other chats, unknown commands, other bots and stale commands silently", async () => {
    const { bot, poller, runs } = setup({ suppliers: [supplier({ name: "Kalyanchik" })] });
    bot.queue(
      update({ text: "/check", chat: -100999 }),
      update({ text: "/start" }),
      update({ text: "/check@OtherBot" }),
      update({ text: "/check", date: new Date(NOW.getTime() - MAX_COMMAND_AGE_MS - 1000) }),
      update({ text: "just chatting" })
    );
    await poller.poll();
    await poller.idle();
    assert.deepEqual(bot.sent(), []);
    assert.deepEqual(bot.of("getChatMember"), []);
    assert.deepEqual(runs, []);
  });

  test("refuses members who are not administrators once, then ignores them, and caches the check", async () => {
    const { bot, poller, runs } = setup({ suppliers: [supplier({ name: "Kalyanchik" })] });
    bot.queue(
      update({ text: "/check", from: MEMBER }),
      update({ text: "/status", from: MEMBER }),
      ...Array.from({ length: 20 }, () => update({ text: "/check", from: MEMBER }))
    );
    await poller.poll();
    await poller.idle();
    assert.deepEqual(bot.sent().map((message) => message.text), ["Ця команда лише для адміністраторів групи."]);
    assert.equal(bot.of("getChatMember").length, 1, "the member status is cached");
    assert.deepEqual(bot.of("getChatMember")[0].body, { chat_id: CHAT, user_id: MEMBER });
    assert.deepEqual(runs, []);
  });

  test("lets an anonymous administrator in and refuses a channel", async () => {
    const { bot, poller } = setup();
    bot.queue(
      update({ text: "/help", from: 1087968824, senderChat: { id: CHAT, type: "supergroup" } }),
      update({ text: "/help", from: 136817688, senderChat: { id: -100555, type: "channel" } })
    );
    await poller.poll();
    const texts = bot.sent().map((message) => message.text);
    assert.match(texts[0], /\/check назва/);
    assert.equal(texts[1], "Ця команда лише для адміністраторів групи.");
    assert.deepEqual(bot.of("getChatMember"), []);
  });

  test("/check@bot runs every enabled supplier in the background and reports back in the command topic", async () => {
    const { bot, poller, runs } = setup({
      suppliers: [supplier({ name: "Kalyanchik" }), supplier({ name: "Off", enabled: false }), supplier({ name: "Second" })],
    });
    bot.queue(update({ text: "/check@HookahWatchBot", thread: 42, messageId: 77 }));
    await poller.poll();
    const [started] = bot.sent();
    assert.match(started.text, /^Запустив перевірку: Kalyanchik, Second\./);
    assert.equal(started.message_thread_id, 42, "the reply goes to the topic of the command");
    assert.deepEqual(started.reply_parameters, { message_id: 77, allow_sending_without_reply: true });
    assert.equal(Object.hasOwn(started, "parse_mode"), false);
    await poller.idle();
    assert.deepEqual(runs, ["kalyanchik", "second"]);
    const done = bot.sent().slice(1);
    assert.deepEqual(done.map((message) => message.text), [
      "Готово: Kalyanchik — успішно. Звіт у темі звітів: https://t.me/c/777/5.",
      "Готово: Second — успішно. Звіт у темі звітів: https://t.me/c/777/5.",
    ]);
    assert.ok(done.every((message) => message.message_thread_id === 42));
    assert.deepEqual(poller.pending, new Set(), "nothing stays queued");
  });

  test("a /check from the report topic gets no extra done line, and General replies carry no thread", async () => {
    const { bot, poller, runs } = setup({ suppliers: [supplier({ name: "Kalyanchik" })] });
    bot.queue(update({ text: "/check", thread: 5 }));
    await poller.poll();
    await poller.idle();
    assert.equal(bot.sent().length, 1);
    assert.deepEqual(runs, ["kalyanchik"]);

    bot.queue(update({ text: "/help" }));
    await poller.poll();
    assert.equal(Object.hasOwn(bot.sent().at(-1), "message_thread_id"), false);
  });

  test("/help lists the item and brand commands", async () => {
    const { bot, poller } = setup();
    bot.queue(update({ text: "/help" }));
    await poller.poll();
    const text = bot.sent().at(-1).text;
    for (const command of ["/check", "/status", "/ignore посилання", "/unignore посилання", "/ban бренд", "/unban бренд", "/reviews", "/help"]) {
      assert.ok(text.includes(`\n${command} — `), `help lists ${command}`);
    }
  });

  test("/reviews in a topic binds new reviews to that topic", async () => {
    const { strapi, bot, poller } = setup();
    bot.queue(update({ text: "/reviews", thread: 31, messageId: 44 }));
    await poller.poll();
    assert.equal(strapi.row.reviewsThreadId, 31);
    assert.deepEqual(bot.sent(), [
      {
        chat_id: CHAT,
        message_thread_id: 31,
        text: "Готово: нові відгуки приходитимуть у цю тему.",
        reply_parameters: { message_id: 44, allow_sending_without_reply: true },
        link_preview_options: { is_disabled: true },
      },
    ]);
    assert.equal(strapi.row.telegramThreadId, 5, "the report topic stays");
  });

  test("/reviews in the general topic clears the binding", async () => {
    const { strapi, bot, poller } = setup({ settings: { reviewsThreadId: 31 } });
    bot.queue(update({ text: "/reviews@HookahWatchBot" }));
    await poller.poll();
    assert.equal(strapi.row.reviewsThreadId, null);
    assert.deepEqual(bot.sent().map((message) => message.text), ["Готово: нові відгуки приходитимуть у загальну тему."]);
    assert.equal(Object.hasOwn(bot.sent()[0], "message_thread_id"), false);
  });

  test("/reviews in a reply thread outside a topic clears the binding", async () => {
    const { strapi, bot, poller } = setup({ settings: { reviewsThreadId: 31 } });
    const reply = update({ text: "/reviews", messageId: 45 });
    reply.message.message_thread_id = 40;
    reply.message.reply_to_message = { message_id: 40 };
    bot.queue(reply);
    await poller.poll();
    assert.equal(strapi.row.reviewsThreadId, null);
    assert.deepEqual(bot.sent().map((message) => message.text), ["Готово: нові відгуки приходитимуть у загальну тему."]);
    assert.equal(Object.hasOwn(bot.sent()[0], "message_thread_id"), false);
  });

  test("/reviews from a member who is not an admin is refused", async () => {
    const { strapi, bot, poller } = setup({ settings: { reviewsThreadId: 31 } });
    bot.queue(update({ text: "/reviews", thread: 40, from: MEMBER }));
    await poller.poll();
    assert.equal(strapi.row.reviewsThreadId, 31);
    assert.deepEqual(bot.sent().map((message) => message.text), ["Ця команда лише для адміністраторів групи."]);
  });

  test("members who are not administrators cannot ignore items or ban brands", async () => {
    const { strapi, bot, poller } = setup();
    strapi.db.query = (uid) => {
      if (uid !== SUPPLIER_WATCH_SETTINGS_UID) throw new Error(`unexpected query of ${uid}`);
      return { findOne: async () => ({ ...strapi.row }), update: async ({ data }) => Object.assign(strapi.row, data) };
    };
    strapi.documents = (uid) => {
      throw new Error(`unexpected document call on ${uid}`);
    };
    bot.queue(
      update({ text: "/ignore https://opt.kalyanchik.ua/123_x/", from: MEMBER }),
      update({ text: "/unignore https://opt.kalyanchik.ua/123_x/", from: 5 }),
      update({ text: "/ban Amy", from: 3 }),
      update({ text: "/unban Amy", from: 4 })
    );
    await poller.poll();
    assert.deepEqual(bot.sent().map((message) => message.text), Array(4).fill("Ця команда лише для адміністраторів групи."));
    assert.deepEqual(strapi.logs, []);
  });

  test("an item command that throws gets a short error reply and a log line", async () => {
    const { strapi, bot, poller } = setup();
    const query = strapi.db.query;
    strapi.db.query = (uid) => (uid === SUPPLIER_UID ? { findMany: async () => Promise.reject(new Error("database is down")) } : query(uid));
    bot.queue(update({ text: "/ignore https://opt.kalyanchik.ua/123_x/" }));
    await poller.poll();
    assert.deepEqual(bot.sent().map((message) => message.text), ["Не вдалося виконати /ignore, деталі в логах сервера."]);
    assert.deepEqual(strapi.logs, [["error", "Supplier watch commands: /ignore failed: database is down"]]);
  });

  test("a long item command reply is capped and split under the Telegram limit", async () => {
    const { strapi, bot, poller } = setup();
    const settings = { documentId: "settings", bannedBrands: Array.from({ length: 40 }, (_, index) => `Old${String(index).padStart(2, "0")}`) };
    const query = strapi.db.query;
    strapi.db.query = (uid) => (uid === SUPPLIER_ITEM_UID ? { findMany: async () => [] } : query(uid));
    strapi.documents = (uid) => {
      if (uid !== SUPPLIER_WATCH_SETTINGS_UID) throw new Error(`unexpected document call on ${uid}`);
      return {
        findFirst: async () => ({ ...settings }),
        update: async ({ data }) => Object.assign(settings, data),
      };
    };
    const added = Array.from({ length: 150 }, (_, index) => `Brand${String(index).padStart(3, "0")}${"x".repeat(40)}`);
    const missing = Array.from({ length: 80 }, (_, index) => `Missing${String(index).padStart(2, "0")}${"y".repeat(40)}`);
    bot.queue(update({ text: `/ban ${added.join(", ")}` }), update({ text: `/unban ${missing.join("; ")}` }));
    await poller.poll();
    const texts = bot.sent().map((message) => message.text);
    assert.ok(texts.length > 2, "the long /ban reply is split into several messages");
    assert.ok(texts.every((text) => text.length <= 4096), "every message fits Telegram's limit");
    const lines = texts.join("\n").split("\n");
    assert.equal(lines.filter((line) => line.startsWith("Додав «Brand")).length, 150, "no added brand is lost between messages");
    assert.equal(settings.bannedBrands.length, 190);
    const unban = texts.at(-1);
    assert.match(unban, /^Немає в заборонених брендах: Missing00y+, .*, Missing14y+ і ще 65\. Зараз там: Old00, .*, Old14 і ще 175\.$/);
  });

  test("/check name runs one supplier by name, ignoring case", async () => {
    const { bot, poller, runs } = setup({
      suppliers: [supplier({ name: "Kalyanchik Opt" }), supplier({ name: "Second" })],
    });
    bot.queue(update({ text: "/check   kalyanchik   OPT" }));
    await poller.poll();
    await poller.idle();
    assert.deepEqual(runs, ["kalyanchik opt"]);
    assert.match(bot.sent()[0].text, /^Запустив перевірку: Kalyanchik Opt\./);
  });

  test("the default runner starts a manual run in the supplier's own mode", async () => {
    const strapi = fakeStrapi({ suppliers: [supplier({ name: "Kalyanchik" })] });
    const bot = createBot();
    const calls = [];
    const poller = createCommandPoller({
      strapi,
      client: bot.client,
      token: TOKEN,
      now: () => NOW,
      runAndReportImpl: async (args) => {
        calls.push(args);
        return { result: { status: "ok" } };
      },
    });
    bot.queue(update({ text: "/check" }));
    await poller.poll();
    await poller.idle();
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.keys(calls[0]).sort(), ["strapi", "supplier"], "no scheduled flag and no mode");
    assert.equal(calls[0].supplier, "kalyanchik");
  });

  test("a run that throws is reported back to the command", async () => {
    const strapi = fakeStrapi({ suppliers: [supplier({ name: "Kalyanchik" })] });
    const bot = createBot();
    const poller = createCommandPoller({
      strapi,
      client: bot.client,
      token: TOKEN,
      now: () => NOW,
      runOne: async () => {
        throw new Error(`boom ${TOKEN}`);
      },
    });
    bot.queue(update({ text: "/check" }));
    await poller.poll();
    await poller.idle();
    const texts = bot.sent().map((message) => message.text);
    assert.equal(texts.at(-1), "Перевірка Kalyanchik не вдалася, деталі в логах сервера.");
    assert.ok(strapi.logs.every(([, message]) => !message.includes(TOKEN)));
  });

  test("an unknown supplier name is echoed shortened", async () => {
    const { bot, poller } = setup({ suppliers: [supplier({ name: "Kalyanchik" })] });
    bot.queue(update({ text: `/check ${"x".repeat(5000)}` }));
    await poller.poll();
    const [reply] = bot.sent();
    assert.ok(reply.text.length < 200);
    assert.match(reply.text, /«x{60}…»/);
  });

  test("/check with an unknown or disabled supplier runs nothing", async () => {
    const { bot, poller, runs } = setup({ suppliers: [supplier({ name: "Kalyanchik" }), supplier({ name: "Off", enabled: false })] });
    bot.queue(update({ text: "/check Nope" }), update({ text: "/check off" }));
    await poller.poll();
    await poller.idle();
    assert.deepEqual(bot.sent().map((message) => message.text), [
      "Не знайшов постачальника «Nope». Є: Kalyanchik, Off.",
      "Off вимкнено, перевірку не запущено.",
    ]);
    assert.deepEqual(runs, []);
  });

  test("/check refuses a supplier that is running or still queued", async () => {
    let release;
    const { bot, poller, runs } = setup({
      gate: new Promise((resolve) => {
        release = resolve;
      }),
      suppliers: [
        supplier({ name: "Busy", lastRunStatus: "running", lastRunAt: minutesAgo(30) }),
        supplier({ name: "Kalyanchik", lastRunAt: minutesAgo(60), lastRunStatus: "ok" }),
      ],
    });
    bot.queue(update({ text: "/check busy" }), update({ text: "/check kalyanchik" }), update({ text: "/check kalyanchik" }));
    await poller.poll();
    release();
    await poller.idle();
    const texts = bot.sent().map((message) => message.text);
    assert.equal(texts[0], "Перевірку не запущено:\n• Busy: перевірка вже триває");
    assert.match(texts[1], /^Запустив перевірку: Kalyanchik\./);
    assert.equal(texts[2], "Перевірку не запущено:\n• Kalyanchik: перевірка вже триває");
    assert.deepEqual(runs, ["kalyanchik"]);
  });

  test("/check waits for the cooldown after the last run of a supplier", async () => {
    const { bot, poller, runs } = setup({
      suppliers: [
        supplier({ name: "Fresh", lastRunAt: minutesAgo(20), lastRunStatus: "ok", lastRunSummary: { finishedAt: minutesAgo(5) } }),
        supplier({ name: "Old", lastRunAt: minutesAgo(16), lastRunStatus: "ok" }),
      ],
    });
    bot.queue(update({ text: "/check" }));
    await poller.poll();
    await poller.idle();
    assert.equal(
      bot.sent()[0].text,
      "Запустив перевірку: Old. Звіт прийде в тему звітів, коли перевірка закінчиться.\nНе запущено:\n• Fresh: перевіряли щойно, наступну ручну перевірку можна запустити через 10 хв"
    );
    assert.deepEqual(runs, ["old"]);

    const relaxed = setup({ cooldownMs: 0, suppliers: [supplier({ name: "Fresh", lastRunAt: minutesAgo(1), lastRunStatus: "ok" })] });
    relaxed.bot.queue(update({ text: "/check" }));
    await relaxed.poller.poll();
    await relaxed.poller.idle();
    assert.deepEqual(relaxed.runs, ["fresh"], "the cooldown is configurable");
  });

  test("/status sends one message per supplier with the last run and the next night run", async () => {
    const { bot, poller } = setup({
      suppliers: [
        supplier({
          name: "Kalyanchik",
          mode: "apply",
          lastRunAt: "2026-12-09T01:05:00.000Z",
          lastRunStatus: "ok",
          lastRunSummary: { mode: "apply", changedProducts: 3, written: 3, warnings: 1, ownStockProducts: 2, watches: [{ listed: 40, new: 2, gone: 1 }] },
          lastScheduledRunAt: "2026-12-09T01:05:00.000Z",
          lastScheduledRunStatus: "ok",
        }),
        supplier({ name: "Off", enabled: false }),
      ],
    });
    bot.queue(update({ text: "/status", thread: 9 }));
    await poller.poll();
    const texts = bot.sent().map((message) => message.text);
    assert.equal(texts.length, 2);
    assert.equal(
      texts[0],
      [
        "Kalyanchik",
        "Увімкнено: так; режим: застосування змін (apply)",
        "Останній обхід: 09.12, 03:05, успішно",
        "Змінено товарів 3 з 3, у лістингах 40, нових 2, зникло 1, попереджень 1, на нашому складі 2, не перевіряються",
        "Розклад: о 03:00 за Києвом раз на 7 дн.; наступна нічна перевірка 16.12, 03:00",
      ].join("\n")
    );
    assert.equal(
      texts[1],
      ["Off", "Увімкнено: ні; режим: лише звіт (report)", "Останній обхід: ще не було", "Розклад: о 03:00 раз на 7 дн.; вимкнено, не запускається"].join("\n")
    );
    assert.ok(bot.sent().every((message) => message.message_thread_id === 9));
  });

  test("polling errors are logged once, without the token, and never thrown", async () => {
    const { strapi, bot, poller } = setup();
    bot.fail(async () => ({ ok: false, status: 401, json: async () => ({ ok: false, description: `Unauthorized bot${TOKEN}` }) }));
    await poller.poll();
    await poller.poll();
    bot.fail(async () => {
      throw new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TOKEN}/getUpdates`);
    });
    await poller.poll();
    const text = JSON.stringify(strapi.logs);
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes("secret-bot-token"), false);
    const warnings = strapi.logs.filter(([level]) => level === "warn").map(([, message]) => message);
    assert.equal(warnings.length, 2, "the same error is logged once");
    assert.match(warnings[0], /HTTP 401: Unauthorized bot<token>/);
    assert.match(warnings[1], /Telegram is unreachable/);
  });

  test("a failing command does not stop the others", async () => {
    const { strapi, bot, poller } = setup();
    let first = true;
    bot.fail(async (method, body, respond) => {
      if (method === "getChatMember" && first) {
        first = false;
        return { ok: false, status: 500, json: async () => ({ ok: false, description: "boom" }) };
      }
      return respond(method, body);
    });
    bot.queue(update({ text: "/help" }), update({ text: "/help", from: 3 }));
    await poller.poll();
    assert.match(strapi.logs.find(([level]) => level === "warn")[1], /a command was not handled: Telegram answered HTTP 500: boom/);
    assert.equal(bot.sent().at(-1).text, "Ця команда лише для адміністраторів групи.");
  });
});

describe("supplier watch command poller lifecycle", () => {
  const strapiWith = (config) => ({
    ...fakeStrapi(),
    config: { get: (key, fallback) => (Object.hasOwn(config, key) ? config[key] : fallback) },
  });

  test("starts only with a token and a poll interval, and stops cleanly", async () => {
    assert.equal(startCommandPoller(strapiWith({ "supplier-watch.telegramBotToken": "" })), null);
    assert.equal(
      startCommandPoller(strapiWith({ "supplier-watch.telegramBotToken": TOKEN, "supplier-watch.commandPollMs": 0 })),
      null
    );

    const bot = createBot();
    const timers = [];
    const cleared = [];
    const strapi = strapiWith({ "supplier-watch.telegramBotToken": TOKEN, "supplier-watch.commandPollMs": 45_000 });
    const started = startCommandPoller(strapi, {
      fetchImpl: bot.fetchImpl,
      setTimer: (fn, delay) => {
        const timer = { fn, delay };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => cleared.push(timer),
    });
    assert.ok(started);
    assert.equal(timers[0].delay, 0);
    await timers[0].fn();
    assert.equal(bot.of("getUpdates").length, 1);
    assert.equal(timers[1].delay, 45_000, "one poll at a time, the next after the interval");

    await stopCommandPoller(strapi);
    assert.deepEqual(cleared, [timers[1]]);
    await timers[1].fn();
    assert.equal(bot.of("getUpdates").length, 1, "a stopped poller does not poll");
    await stopCommandPoller(strapi);
  });
});

describe("supplier watch commands on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_commands" });
    strapi = app.strapi;
  });

  after(() => app?.stop());

  test("the offset is stored in the settings, survives a settings edit, and status reads real rows", async () => {
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { telegramChatId: String(CHAT), telegramThreadId: 5 } });
    await strapi.documents(SUPPLIER_UID).create({
      data: { name: "Kalyanchik", baseUrl: "https://supplier.test/", enabled: true, runHour: 2, intervalDays: 7 },
    });
    const bot = createBot();
    const runs = [];
    const poller = createCommandPoller({
      strapi,
      client: bot.client,
      token: TOKEN,
      now: () => NOW,
      runOne: async (target) => {
        runs.push(target.name);
        return { result: { status: "ok" } };
      },
    });
    bot.queue(update({ text: "/status" }), update({ text: "/check KALYANCHIK" }));
    await poller.poll();
    await poller.idle();
    assert.deepEqual(runs, ["Kalyanchik"]);
    const texts = bot.sent().map((message) => message.text);
    assert.match(texts[0], /^Kalyanchik\nУвімкнено: так; режим: лише звіт \(report\)\nОстанній обхід: ще не було\nРозклад: о 02:00 за Києвом раз на 7 дн\.; наступна нічна перевірка 10\.12, 02:00$/);
    assert.match(texts[1], /^Запустив перевірку: Kalyanchik\./);

    const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
    const stored = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ where: { id: settings.id } });
    assert.equal(Number(stored.telegramUpdateOffset), nextUpdateId + 1);
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({ documentId: settings.documentId, data: { telegramThreadId: 6 } });
    const edited = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ where: { id: settings.id } });
    assert.equal(Number(edited.telegramUpdateOffset), nextUpdateId + 1, "editing the settings keeps the offset");

    bot.queue(update({ text: "/reviews", thread: 31 }));
    await poller.poll();
    assert.equal((await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ where: { id: settings.id } })).reviewsThreadId, 31);

    await strapi.documents(SUPPLIER_UID).create({ data: { name: "Bad hour", runHour: 24 } }).then(
      () => assert.fail("runHour 24 must be refused"),
      (error) => assert.match(String(error?.message ?? error), /runHour|23/)
    );
  });
});

describe("supplier watch item and brand commands on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let kalyanchik;
  let storm;
  let sequence = 0;
  const KALYANCHIK = "https://opt.kalyanchik.ua/";
  const STORM = "https://www.stormhookah.com.ua/";
  const OTHER_SETTINGS = {
    telegramChatId: String(CHAT),
    telegramThreadId: 5,
    bannedCategoryUrls: [`${KALYANCHIK}banned-category/`],
    inStockOnlyBrands: ["Tiaga"],
  };

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_item_commands" });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { ...OTHER_SETTINGS, bannedBrands: ["Hi-tech", "Amy"] } });
    kalyanchik = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Kalyanchik", baseUrl: KALYANCHIK, adapter: "kalyanchik-opt" } });
    storm = await strapi.documents(SUPPLIER_UID).create({ data: { name: "Storm Hookah", baseUrl: STORM, adapter: "stormhookah" } });
  });

  after(() => app?.stop());

  const createItem = (supplier, fields) =>
    strapi.documents(SUPPLIER_ITEM_UID).create({ data: { supplier: supplier.documentId, state: "new", ...fields } });

  const kalyanchikItem = (fields = {}) => {
    sequence += 1;
    const externalId = String(7000 + sequence);
    return createItem(kalyanchik, { externalId, url: `${KALYANCHIK}${externalId}_kalyan-test-${sequence}/`, name: `Кальян Test ${sequence}`, ...fields });
  };

  const stormItem = (fields = {}) => {
    sequence += 1;
    return createItem(storm, { externalId: String(4500 + sequence), url: `${STORM}kalyan-storm-${sequence}`, name: `Кальян Storm ${sequence}`, ...fields });
  };

  const itemRow = (item) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findOne({
      select: ["state", "ignoredBy", "stateBeforeGone", "updatedAt"],
      where: { documentId: item.documentId },
    });

  const replies = async (text, from = ADMIN) => {
    const bot = createBot();
    const poller = createCommandPoller({ strapi, client: bot.client, token: TOKEN, now: () => NOW });
    bot.queue(update({ text, from }));
    await poller.poll();
    return bot.sent().map((message) => message.text);
  };

  const send = async (text, from = ADMIN) => {
    const sent = await replies(text, from);
    assert.equal(sent.length, 1, `one reply to ${text}`);
    return sent[0];
  };

  const found = async (url) => {
    const { items, reply } = await findItemsByUrl(strapi, url, "ignore");
    return items ? items.map((item) => item.documentId) : reply;
  };

  const linkTo = async (item, name) => {
    const product = await fixtures.createProduct({ name, ruName: `${name} ru` });
    await strapi.documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId, supplierItem: item.documentId } });
    return product;
  };

  const settingsRow = () =>
    strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({
      select: ["bannedBrands", "telegramUpdateOffset", "telegramChatId", "telegramThreadId", "bannedCategoryUrls", "inStockOnlyBrands"],
    });

  test("/ignore finds a Kalyanchik item by its URL and ignores it as a person's decision", async () => {
    const item = await kalyanchikItem();
    const text = await send(`/ignore http://opt.kalyanchik.ua${new URL(item.url).pathname}?utm_source=tg#reviews`);
    assert.equal(text, `Проігнорував: ${item.name} (Kalyanchik). Як новий товар у магазин він більше не потрапить.`);
    const row = await itemRow(item);
    assert.equal(row.state, "ignored");
    assert.equal(row.ignoredBy, "person");
  });

  test("a Storm Hookah URL is found with or without www, a /uk/ or /ru/ prefix, a query, a fragment or trailing punctuation", async () => {
    const item = await stormItem();
    const path = new URL(item.url).pathname;
    for (const url of [
      `https://stormhookah.com.ua${path}`,
      `https://www.stormhookah.com.ua/uk${path}`,
      `https://www.stormhookah.com.ua/ru${path}`,
      `https://stormhookah.com.ua/RU${path}?tab=reviews&utm_source=tg`,
      `${item.url}?page=2`,
      `${item.url}#reviews`,
      `<${item.url}>`,
      `${item.url}.`,
      `${item.url}),`,
      `stormhookah.com.ua/ru${path}?x=1`,
    ]) {
      assert.deepEqual(await found(url), [item.documentId], url);
    }
    assert.equal(await send(`/ignore https://stormhookah.com.ua/ru${path}?utm_source=tg`), `Проігнорував: ${item.name} (Storm Hookah). Як новий товар у магазин він більше не потрапить.`);
    assert.equal((await itemRow(item)).state, "ignored");
  });

  test("a Kalyanchik URL is found with a /ru/ or /uk/ prefix, and by its id when the slug changed", async () => {
    const item = await kalyanchikItem();
    const path = new URL(item.url).pathname;
    for (const url of [`${KALYANCHIK}ru${path}`, `${KALYANCHIK}uk${path}?utm_source=tg`, `${KALYANCHIK}${item.externalId}_new-slug/`, `${KALYANCHIK}ru/${item.externalId}_slug/`]) {
      assert.deepEqual(await found(url), [item.documentId], url);
    }
    assert.match(await send(`/ignore ${KALYANCHIK}uk/${item.externalId}_slug/`), /^Проігнорував: Кальян Test/);
    assert.equal((await itemRow(item)).ignoredBy, "person");
  });

  test("/ignore of an item already ignored by a person changes nothing", async () => {
    const item = await kalyanchikItem({ state: "ignored", ignoredBy: "person" });
    const before = await itemRow(item);
    assert.equal(await send(`/ignore ${item.url}`), `Вже в ігнорі: ${item.name} (Kalyanchik). Нічого не змінював.`);
    assert.deepEqual(await itemRow(item), before);
  });

  test("/ignore turns a rule's ignore into a person's, and marks a gone item to stay ignored when it returns", async () => {
    const ruled = await kalyanchikItem({ state: "ignored", ignoredBy: "rule" });
    assert.match(await send(`/ignore ${ruled.url}`), /Раніше його ігнорувало правило, тепер ігнор ручний/);
    assert.equal((await itemRow(ruled)).ignoredBy, "person");

    const gone = await kalyanchikItem({ state: "gone", stateBeforeGone: "new" });
    assert.match(await send(`/ignore ${gone.url}`), /Зараз його немає в лістингах постачальника; коли повернеться, лишиться в ігнорі\.$/);
    const row = await itemRow(gone);
    assert.deepEqual([row.state, row.stateBeforeGone], ["gone", "ignored"]);
    assert.match(await send(`/ignore ${gone.url}`), /^Вже в ігнорі/);
  });

  test("/unignore of a gone item makes it come back new, or linked when it has links", async () => {
    const gone = await kalyanchikItem({ state: "gone", stateBeforeGone: "ignored" });
    assert.equal(
      await send(`/unignore ${gone.url}`),
      `Зняв ігнор: ${gone.name} (Kalyanchik). Зараз його немає в лістингах постачальника; коли повернеться, буде в роботі.`
    );
    assert.deepEqual(Object.values(await itemRow(gone)).slice(0, 3), ["gone", null, "new"]);

    const linked = await kalyanchikItem({ state: "gone", stateBeforeGone: "ignored" });
    await linkTo(linked, "Gone linked");
    assert.match(await send(`/unignore ${linked.url}`), /^Зняв ігнор/);
    assert.equal((await itemRow(linked)).stateBeforeGone, "linked");
    assert.equal(await send(`/unignore ${linked.url}`), `${linked.name} (Kalyanchik) не в ігнорі. Нічого не змінював.`);
  });

  test("/ignore of a linked item lists our products, says it no longer drives them, and leaves them as they are", async () => {
    const item = await kalyanchikItem({ state: "linked" });
    const published = await fixtures.createProduct({ name: "Linked published", ruName: "Связан" });
    const draft = await fixtures.createProduct({ name: "Linked draft", publish: false });
    for (const product of [published, draft]) {
      await strapi.documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId, supplierItem: item.documentId } });
    }
    const productRows = () =>
      strapi.db.query(PRODUCT_UID).findMany({
        select: ["documentId", "locale", "name", "numberOf", "price", "publishedAt", "updatedAt"],
        where: { documentId: { $in: [published.documentId, draft.documentId] } },
        orderBy: { id: "asc" },
      });
    const before = await productRows();

    const text = await send(`/ignore ${item.url}`);
    assert.equal(
      text,
      [
        `Проігнорував: ${item.name} (Kalyanchik). Як новий товар у магазин він більше не потрапить.`,
        "Він пов'язаний з нашими товарами:",
        "• Linked published — опубліковано",
        "• Linked draft — не опубліковано",
        "Тепер цей товар постачальника не впливає на ціну й наявність наших товарів. Якщо наш товар прив'язаний ще й до іншого постачальника, з наступної перевірки ціну й наявність визначає той постачальник; товари без інших прив'язок лишаються як є. Самі товари я не змінював і з публікації не знімав; якщо їх треба прибрати, зніміть їх з публікації в адмінці.",
      ].join("\n")
    );
    assert.deepEqual(await productRows(), before, "the products are untouched");
    assert.equal(await strapi.db.query(SUPPLIER_LINK_UID).count({ where: { supplierItem: { documentId: item.documentId } } }), 2);
    assert.equal((await itemRow(item)).state, "ignored");

    assert.equal(
      await send(`/unignore ${item.url}`),
      [
        `Зняв ігнор: ${item.name} (Kalyanchik). Тепер стан linked (пов'язаний з нашими товарами).`,
        "З наступної перевірки ціна й наявність пов'язаних товарів знову враховують цей товар постачальника.",
      ].join("\n")
    );
    const row = await itemRow(item);
    assert.deepEqual([row.state, row.ignoredBy], ["linked", null]);
  });

  test("a URL shared by a gone item and a live one acts on the live one; several live items are all changed", async () => {
    const live = await kalyanchikItem();
    const old = await createItem(kalyanchik, { externalId: `${live.externalId}0`, url: live.url, name: "Old copy", state: "gone", stateBeforeGone: "new" });
    assert.equal(await send(`/ignore ${live.url}`), `Проігнорував: ${live.name} (Kalyanchik). Як новий товар у магазин він більше не потрапить.`);
    assert.equal((await itemRow(live)).state, "ignored");
    assert.deepEqual([(await itemRow(old)).state, (await itemRow(old)).stateBeforeGone], ["gone", "new"], "the gone copy is left alone");

    const goneOnly = await kalyanchikItem({ state: "gone", stateBeforeGone: "new" });
    assert.deepEqual(await found(goneOnly.url), [goneOnly.documentId], "a gone item is found when nothing live has the URL");

    const first = await kalyanchikItem();
    const second = await createItem(kalyanchik, { externalId: `${first.externalId}1`, url: first.url, name: "Second copy" });
    assert.equal(
      await send(`/ignore ${first.url}`),
      [
        "Цьому посиланню відповідає кілька товарів постачальників (2), виконую для кожного:",
        `Проігнорував: ${first.name} (Kalyanchik). Як новий товар у магазин він більше не потрапить.`,
        "Проігнорував: Second copy (Kalyanchik). Як новий товар у магазин він більше не потрапить.",
      ].join("\n")
    );
    for (const item of [first, second]) assert.deepEqual(Object.values(await itemRow(item)).slice(0, 2), ["ignored", "person"]);
    assert.match(await send(`/unignore ${first.url}`), /^Цьому посиланню відповідає кілька товарів постачальників \(2\)[^]*\nЗняв ігнор: Second copy/);
    for (const item of [first, second]) assert.equal((await itemRow(item)).state, "new");
  });

  test("/ignore explains an unsupported site, an unknown item and a missing URL", async () => {
    assert.equal(
      await send("/ignore https://example.com/product/1"),
      "Це не посилання на товар постачальника: https://example.com/product/1. Підтримуються сайти: opt.kalyanchik.ua, stormhookah.com.ua, kalyanchik.ua."
    );
    assert.equal(await send(`/ignore ${KALYANCHIK}999999_nothing/`), `Не знайшов товар з таким посиланням: ${KALYANCHIK}999999_nothing/.`);
    assert.equal(await send(`/ignore ${STORM}ru/no-such-item?x=1`), `Не знайшов товар з таким посиланням: ${STORM}ru/no-such-item?x=1.`);
    assert.equal(await send("/ignore"), "Надішліть посилання на товар постачальника: /ignore https://…");
    assert.equal(await send("/unignore просто текст"), "Надішліть посилання на товар постачальника: /unignore https://…");
  });

  test("a member who is not an administrator cannot ignore or unignore an item", async () => {
    const item = await kalyanchikItem();
    assert.equal(await send(`/ignore ${item.url}`, 7), "Ця команда лише для адміністраторів групи.");
    assert.equal((await itemRow(item)).state, "new");
    const ignored = await kalyanchikItem({ state: "ignored", ignoredBy: "person" });
    assert.equal(await send(`/unignore ${ignored.url}`, 8), "Ця команда лише для адміністраторів групи.");
    assert.deepEqual(Object.values(await itemRow(ignored)).slice(0, 2), ["ignored", "person"]);
  });

  test("/unignore returns a person's ignore to new and leaves a rule's ignore alone", async () => {
    const person = await kalyanchikItem({ state: "ignored", ignoredBy: "person" });
    assert.equal(await send(`/unignore ${person.url}`), `Зняв ігнор: ${person.name} (Kalyanchik). Тепер стан new.`);
    const row = await itemRow(person);
    assert.deepEqual([row.state, row.ignoredBy], ["new", null]);

    const banned = await kalyanchikItem({ state: "ignored", ignoredBy: "person", name: "Кальян Amy Deluxe 1", brand: "Amy" });
    assert.match(
      await send(`/unignore ${banned.url}`),
      /\nАле під правило він підпадає, тож наступна перевірка знову його проігнорує: заборонений бренд Amy\.$/
    );

    const ruled = await kalyanchikItem({
      state: "ignored",
      ignoredBy: "rule",
      lastChange: { at: NOW.toISOString(), fields: {}, ignoredReasons: [{ code: "banned-brand", value: "Hi-tech" }] },
    });
    const before = await itemRow(ruled);
    assert.equal(
      await send(`/unignore ${ruled.url}`),
      `${ruled.name} (Kalyanchik) ігнорує правило: заборонений бренд Hi-tech. Нічого не змінював; щоб повернути товар, змініть правило в налаштуваннях моніторингу.`
    );
    assert.deepEqual(await itemRow(ruled), before);

    const fresh = await kalyanchikItem();
    assert.equal(await send(`/unignore ${fresh.url}`), `${fresh.name} (Kalyanchik) не в ігнорі. Нічого не змінював.`);
  });

  test("/ban adds brands split by commas, refuses short and generic words, counts matching items; /unban removes them", async () => {
    await kalyanchikItem({ name: "Кальян Zorrolux Mini", brand: null });
    await stormItem({ name: "Чаша Clay", brand: "Zorro-lux" });
    await kalyanchikItem({ name: "Кальян Zorrolux Old", state: "gone", stateBeforeGone: "new" });

    assert.equal(await send("/ban HI TECH"), "«Hi-tech» вже в заборонених брендах.\nНічого не змінював (заборонених брендів 2).");
    assert.equal(
      await send("/ban  Zorrolux ; Ya-Hya,  , A, Ya, Кальян, hookah, SHISHA, yahya"),
      [
        "Додав «Zorrolux» до заборонених брендів; зараз у постачальників товарів цього бренду: 2.",
        "Додав «Ya-Hya» до заборонених брендів; зараз у постачальників товарів цього бренду: 0.",
        "«A» не додав: закоротко, потрібно щонайменше 3 літери чи цифри.",
        "«Ya» не додав: закоротко, потрібно щонайменше 3 літери чи цифри.",
        "«Кальян» не додав: це назва категорії, а не бренд, під неї підпали б усі товари.",
        "«hookah» не додав: це назва категорії, а не бренд, під неї підпали б усі товари.",
        "«SHISHA» не додав: це назва категорії, а не бренд, під неї підпали б усі товари.",
        "«Ya-Hya» вже в заборонених брендах.",
        "Усього заборонених брендів: 4. Діє для всіх постачальників з наступної перевірки: нові товари цих брендів йтимуть в ігнор. Наші товари, вже пов'язані з постачальником, не змінюються.",
      ].join("\n")
    );
    assert.deepEqual((await settingsRow()).bannedBrands, ["Hi-tech", "Amy", "Zorrolux", "Ya-Hya"]);

    assert.equal(await send("/unban hitech, zorro lux"), "Прибрав «Hi-tech», «Zorrolux» із заборонених брендів (лишилось 2). Діє з наступної перевірки.");
    assert.equal(await send("/unban Tiaga"), "Немає в заборонених брендах: Tiaga. Зараз там: Amy, Ya-Hya.");
    assert.equal(await send("/ban"), "Напишіть бренд: /ban назва (кілька — через кому)");
    assert.deepEqual((await settingsRow()).bannedBrands, ["Amy", "Ya-Hya"]);
    await send("/unban Ya-Hya");
    await send("/ban Hi-tech");
  });

  test("/ban and /unban keep every other setting, and the update offset moves on", async () => {
    const before = await settingsRow();
    const offset = Number(before.telegramUpdateOffset);
    assert.ok(offset > 0);
    await send("/ban Keeper");
    await send("/unban Keeper");
    const after = await settingsRow();
    assert.ok(Number(after.telegramUpdateOffset) > offset, "the brand edits keep the update offset");
    const others = ({ telegramUpdateOffset, ...row }) => row;
    assert.deepEqual(others(after), others(before));
    assert.deepEqual(
      { telegramChatId: after.telegramChatId, telegramThreadId: after.telegramThreadId, bannedCategoryUrls: after.bannedCategoryUrls, inStockOnlyBrands: after.inStockOnlyBrands },
      OTHER_SETTINGS
    );
  });
});
