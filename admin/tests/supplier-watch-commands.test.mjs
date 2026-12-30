import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { afterCommit, refusingCommits } from "./support/supplier-runs.mjs";

const require = createRequire(import.meta.url);
const {
  MAX_COMMAND_AGE_MS,
  createCommandPoller,
  parseCommand,
  startCommandPoller,
  stopCommandPoller,
} = require("../src/supplier-watch/commands.js");
const { findItemsByUrl } = require("../src/supplier-watch/item-commands.js");
const { bootSupplierWatch, stopSupplierWatchScheduler } = require("../src/supplier-watch/scheduler.js");
const { createTelegramClient } = require("../src/supplier-watch/telegram.js");
const { setSenderExpiry } = require("../src/telegram/admin-check.js");
const { createCommandStore } = require("../src/telegram/command-store.js");
const { acquireDealerSampleLock, cancelDealerSampleWaits } = require("../src/supplier-watch/crawl.js");
const { runAndReport } = require("../src/supplier-watch/run.js");
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
} = require("../src/supplier-watch/content-types.js");

const LEASE_MS = 60 * 1000;
const BOT_COMMAND_UID = "api::bot-command.bot-command";
const BOT_CURSOR_UID = "api::bot-cursor.bot-cursor";
const BOT_ID = "123456";
const OTHER_BOT_ID = "654321";
const TOKEN = `${BOT_ID}:secret-bot-token`;
const CHAT = -100777;
const NEXT_CHAT = -100888;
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
    if (method === "getChatMember") return ok({ status: statuses[body.user_id] ?? "left", user: { id: body.user_id } });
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

const matches = (row, where = {}) =>
  Object.entries(where).every(([key, wanted]) => {
    if (key === "$or") return wanted.some((option) => matches(row, option));
    const value = row[key] ?? null;
    if (wanted === null || typeof wanted !== "object") return value === wanted;
    if (wanted.$null) return value === null;
    if (wanted.$in) return wanted.$in.includes(value);
    if (wanted.$gt != null) return value !== null && value > wanted.$gt;
    return value !== null && value < wanted.$lt;
  });

/** The query methods the poller uses, over plain objects. */
const memoryTable = (rows) => {
  const find = (where) => rows.filter((row) => matches(row, where));
  return {
    findOne: async ({ where } = {}) => (find(where)[0] ? { ...find(where)[0] } : null),
    findMany: async ({ where } = {}) => find(where).map((row) => ({ ...row })),
    create: async ({ data }) => rows.push({ id: rows.length + 1, ...data }),
    createMany: async ({ data }) => {
      for (const row of data) rows.push({ id: rows.length + 1, attempts: 0, ...row });
      return { count: data.length };
    },
    update: async ({ where, data }) => Object.assign(find(where)[0], data),
    updateMany: async ({ where, data }) => ({ count: find(where).map((row) => Object.assign(row, data)).length }),
    deleteMany: async ({ where }) => {
      const doomed = find(where);
      rows.splice(0, rows.length, ...rows.filter((row) => !doomed.includes(row)));
      return { count: doomed.length };
    },
  };
};

const fakeStrapi = ({ suppliers = [], settings = {}, nextUpdateId: cursor = null } = {}) => {
  const logs = [];
  const row = { id: 1, telegramChatId: String(CHAT), telegramThreadId: 5, telegramUpdateOffset: null, ...settings };
  const cursors = cursor === null ? [] : [{ id: 1, botId: BOT_ID, nextUpdateId: cursor }];
  const log = (level) => (message) => logs.push([level, String(message)]);
  const tables = {
    [SUPPLIER_WATCH_SETTINGS_UID]: memoryTable([row]),
    [BOT_COMMAND_UID]: memoryTable([]),
    [BOT_CURSOR_UID]: memoryTable(cursors),
    [SUPPLIER_UID]: { findMany: async () => suppliers.map((supplier) => ({ ...supplier })) },
  };
  return {
    logs,
    row,
    cursors,
    suppliers,
    config: { get: (key, fallback) => fallback },
    log: { info: log("info"), warn: log("warn"), error: log("error") },
    db: {
      query: (uid) => tables[uid],
      queryBuilder: (uid) => ({
        select() { return this; },
        first() { return this; },
        forUpdate() { return this; },
        execute: () => tables[uid].findOne(),
      }),
      transaction: (change) => change(),
    },
  };
};

const createBotWith = (...updates) => {
  const bot = createBot();
  bot.queue(...updates);
  return bot;
};

const duringCall = (bot, method, change, occurrence = 1) => {
  let calls = 0;
  bot.fail(async (called, body, respond) => {
    if (called === method && ++calls === occurrence) await change();
    return respond(called, body);
  });
};

const until = async (reached) => {
  const deadline = Date.now() + 5000;
  while (!reached()) {
    if (Date.now() > deadline) assert.fail("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

/** A run that takes its lock the way a real one does, without the supplier's site. */
const locking = (run) => async (target, { lockWith }) =>
  (await lockWith(async () => true)) ? run(target) : { result: { status: "skipped" } };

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

const setup = ({ suppliers = [], settings, nextUpdateId: cursor, bot = createBot(), cooldownMs, gate = Promise.resolve() } = {}) => {
  const strapi = fakeStrapi({ suppliers, settings, nextUpdateId: cursor });
  const runs = [];
  const poller = createCommandPoller({
    strapi,
    client: bot.client,
    token: TOKEN,
    now: () => NOW,
    ...(cooldownMs === undefined ? {} : { cooldownMs }),
    runOne: locking(async (target) => {
      runs.push(target.documentId);
      await gate;
      return { result: { status: "ok" } };
    }),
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
  test("renewing a sender window still lets the next write remove all expired senders", () => {
    const deadlines = new Map();
    setSenderExpiry(deadlines, "renewed", 0, 100);
    setSenderExpiry(deadlines, "inactive", 1, 100);
    setSenderExpiry(deadlines, "also inactive", 2, 100);
    setSenderExpiry(deadlines, "renewed", 3, 100);
    setSenderExpiry(deadlines, "new", 102, 100);
    assert.deepEqual(deadlines, new Map([["renewed", 103], ["new", 202]]));
  });

  test("persists the update offset and resumes from it after a restart", async () => {
    const { strapi, bot, poller } = setup();
    bot.queue(update({ text: "hello" }), update({ text: "/help" }));
    await poller.poll();
    const first = bot.of("getUpdates");
    assert.equal(Object.hasOwn(first[0].body, "offset"), false, "no offset before the first update");
    assert.deepEqual(first[0].body.allowed_updates, ["message"]);
    assert.deepEqual(strapi.cursors.map(({ botId, nextUpdateId: next }) => [botId, next]), [[BOT_ID, nextUpdateId + 1]]);

    await poller.poll();
    assert.equal(bot.of("getUpdates")[1].body.offset, nextUpdateId + 1);

    const restarted = createCommandPoller({ strapi, client: bot.client, token: TOKEN, now: () => NOW });
    await restarted.poll();
    assert.equal(bot.of("getUpdates")[2].body.offset, nextUpdateId + 1, "a new process reads the saved offset");

    strapi.cursors[0].nextUpdateId = 3;
    await poller.poll();
    assert.equal(bot.of("getUpdates")[3].body.offset, nextUpdateId + 1, "an older saved offset never moves it back");
  });

  test("follows update ids that start again below the saved offset", async () => {
    const { strapi, bot, poller } = setup({ nextUpdateId: "900000" });
    const { update_id: id, message } = update({ text: "/help" });
    bot.queue({ update_id: id, message });
    await poller.poll();
    assert.equal(bot.sent().length, 1);
    assert.equal(strapi.cursors[0].nextUpdateId, id + 1);
    await poller.poll();
    assert.equal(bot.of("getUpdates")[1].body.offset, id + 1);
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
    const { query } = strapi.db;
    strapi.db.query = (uid) => {
      if (![SUPPLIER_WATCH_SETTINGS_UID, BOT_COMMAND_UID, BOT_CURSOR_UID].includes(uid)) throw new Error(`unexpected query of ${uid}`);
      return query(uid);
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

  test("an item command that keeps throwing gets one short error reply and a log line", async () => {
    const { strapi, bot, poller } = setup();
    const query = strapi.db.query;
    strapi.db.query = (uid) => (uid === SUPPLIER_UID ? { findMany: async () => Promise.reject(new Error("database is down")) } : query(uid));
    bot.queue(update({ text: "/ignore https://opt.kalyanchik.ua/123_x/" }));
    for (let round = 0; round < 5; round += 1) await poller.poll();
    assert.deepEqual(bot.sent().map((message) => message.text), ["Не вдалося виконати /ignore, деталі в логах сервера."]);
    assert.deepEqual(strapi.logs, [
      ...Array(2).fill(["warn", "Supplier watch commands: a command was not handled: database is down"]),
      ["error", "Supplier watch commands: /ignore failed: database is down"],
    ]);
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
    assert.deepEqual(Object.keys(calls[0]).sort(), ["lockWith", "strapi", "supplier"], "no scheduled flag and no mode");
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
      runOne: locking(async () => {
        throw new Error(`boom ${TOKEN}`);
      }),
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

  test("a run with a valid lease is reported as going on whatever status the supplier carries", async () => {
    const runLeaseUntil = new Date(NOW.getTime() + 60 * 1000).toISOString();
    const { bot, poller, runs } = setup({
      suppliers: [
        supplier({ name: "Finished", lastRunStatus: "ok", lastRunAt: minutesAgo(60), runLeaseUntil }),
        supplier({ name: "Unknown", runLeaseUntil }),
      ],
    });
    bot.queue(update({ text: "/check" }), update({ text: "/status" }));
    await poller.poll();
    await poller.idle();
    const [check, ...statuses] = bot.sent().map((message) => message.text);
    assert.match(check, /Finished: перевірка вже триває\n• Unknown: перевірка вже триває/);
    assert.deepEqual(statuses.map((text) => /Останній обхід: триває/.test(text)), [true, true]);
    assert.deepEqual(runs, []);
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

  test("the offset is stored for the bot, and status reads real rows", async () => {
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
      runOne: locking(async (target) => {
        runs.push(target.name);
        return { result: { status: "ok" } };
      }),
    });
    bot.queue(update({ text: "/status" }), update({ text: "/check KALYANCHIK" }));
    await poller.poll();
    await poller.idle();
    assert.deepEqual(runs, ["Kalyanchik"]);
    const texts = bot.sent().map((message) => message.text);
    assert.match(texts[0], /^Kalyanchik\nУвімкнено: так; режим: лише звіт \(report\)\nОстанній обхід: ще не було\nРозклад: о 02:00 за Києвом раз на 7 дн\.; наступна нічна перевірка 10\.12, 02:00$/);
    assert.match(texts[1], /^Запустив перевірку: Kalyanchik\./);

    const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
    const [cursor] = await strapi.db.query(BOT_CURSOR_UID).findMany({});
    assert.deepEqual([cursor.botId, Number(cursor.nextUpdateId)], [BOT_ID, nextUpdateId + 1]);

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
      select: ["bannedBrands", "telegramChatId", "telegramThreadId", "bannedCategoryUrls", "inStockOnlyBrands"],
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

  test("/ban and /unban keep every other setting", async () => {
    const before = await settingsRow();
    await send("/ban Keeper");
    await send("/unban Keeper");
    const after = await settingsRow();
    assert.deepEqual(after, before);
    assert.deepEqual(
      { telegramChatId: after.telegramChatId, telegramThreadId: after.telegramThreadId, bannedCategoryUrls: after.bannedCategoryUrls, inStockOnlyBrands: after.inStockOnlyBrands },
      OTHER_SETTINGS
    );
  });

  test("a group change during the role lookup prevents an item from being ignored", async () => {
    const item = await kalyanchikItem();
    const bot = createBotWith(update({ text: `/ignore ${item.url}` }));
    const settings = strapi.documents(SUPPLIER_WATCH_SETTINGS_UID);
    const { documentId } = await settings.findFirst();
    const selectChat = (chat) => settings.update({ documentId, data: { telegramChatId: String(chat) } });
    duringCall(bot, "getChatMember", () => selectChat(NEXT_CHAT));
    const poller = createCommandPoller({ strapi, client: bot.client, token: TOKEN, now: () => NOW });
    await poller.poll();
    assert.equal((await settingsRow()).telegramChatId, String(NEXT_CHAT));
    await selectChat(CHAT);
    await poller.poll();
    assert.equal((await itemRow(item)).state, "new");
    assert.deepEqual(bot.sent(), []);
  });
});

describe("supplier watch command recovery on Strapi", { skip: SKIP_REASON }, () => {
  const REPORT_TOPIC = 5;
  let app;
  let strapi;
  let settingsId;
  let clock;
  const abandoned = [];

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_command_recovery" });
    strapi = app.strapi;
    const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { telegramChatId: String(CHAT) } });
    settingsId = settings.id;
  });

  after(async () => {
    for (const poller of abandoned) poller.stop();
    await app?.stop();
  });

  beforeEach(async () => {
    clock = NOW.getTime();
    for (const uid of [BOT_COMMAND_UID, BOT_CURSOR_UID]) {
      if (strapi.contentTypes[uid]) await strapi.db.query(uid).deleteMany({});
    }
    await strapi.db.query(SUPPLIER_UID).deleteMany({});
    await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).update({
      where: { id: settingsId },
      data: { telegramChatId: String(CHAT), telegramThreadId: REPORT_TOPIC, reviewsThreadId: null, telegramUpdateOffset: null, bannedBrands: null },
    });
  });

  const pass = (ms) => {
    clock += ms;
  };
  const settingsRow = () => strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ where: { id: settingsId } });
  const saveSettings = (data) => strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).update({ where: { id: settingsId }, data });
  const commandRows = () => strapi.db.query(BOT_COMMAND_UID).findMany({ orderBy: { id: "asc" } });
  const cursorOf = async (botId = BOT_ID) => {
    const row = await strapi.db.query(BOT_CURSOR_UID).findOne({ where: { botId } });
    return row && Number(row.nextUpdateId);
  };
  const addSuppliers = async (...names) => {
    for (const name of names) await strapi.documents(SUPPLIER_UID).create({ data: { name, baseUrl: "https://supplier.test/", enabled: true } });
  };

  const startPoller = (bot, options = {}) => {
    const runs = [];
    const poller = createCommandPoller({
      strapi,
      client: bot.client,
      token: TOKEN,
      now: () => new Date(clock),
      runOne: locking(async (target) => {
        runs.push(target.name);
        return { result: { status: "ok" } };
      }),
      ...options,
    });
    abandoned.push(poller);
    return { poller, runs };
  };

  const numbered = (id, fields) => ({ ...update(fields), update_id: id });
  const texts = (bot) => bot.sent().map((message) => message.text);
  const moveGroup = async () => strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({
    documentId: (await settingsRow()).documentId,
    data: { telegramChatId: String(NEXT_CHAT), reviewsThreadId: 50 },
  });

  /** Counts every write that sets the reviews topic. */
  const watchTopicWrites = () => {
    const saved = [];
    const note = ({ params }) => {
      if (Object.hasOwn(params.data, "reviewsThreadId")) saved.push(params.data.reviewsThreadId);
    };
    const stop = strapi.db.lifecycles.subscribe({ models: [SUPPLIER_WATCH_SETTINGS_UID], afterUpdate: note, afterUpdateMany: note });
    return { saved, stop };
  };

  /** A process that dies on the given Bot API call: the call never answers and nothing after it runs. */
  const crashOn = (bot, method, when = () => true) => {
    let reached;
    const crashed = new Promise((resolve) => {
      reached = resolve;
    });
    bot.fail((called, body, respond) => {
      if (called !== method || !when(body)) return respond(called, body);
      reached();
      return new Promise(() => {});
    });
    return crashed;
  };

  test("a command left unfinished by a stop runs once after the restart, with no new updates", async () => {
    const topic = watchTopicWrites();
    const bot = createBot();
    const { poller } = startPoller(bot);
    bot.fail((method, body, respond) => {
      if (method === "sendMessage") poller.stop();
      return respond(method, body);
    });
    bot.queue(numbered(601, { text: "/help" }), numbered(602, { text: "/reviews", thread: 77 }));
    await poller.poll();
    assert.equal(bot.sent().length, 1, "stopped after the first reply");
    assert.equal((await settingsRow()).reviewsThreadId, null);

    const next = createBot();
    const restarted = startPoller(next);
    await restarted.poller.poll();
    assert.equal(next.of("getUpdates")[0].body.offset, 603, "Telegram has nothing left to deliver");
    assert.equal((await settingsRow()).reviewsThreadId, 77);
    assert.deepEqual(texts(next), ["Готово: нові відгуки приходитимуть у цю тему."]);
    await restarted.poller.poll();
    await startPoller(createBot()).poller.poll();
    topic.stop();
    assert.deepEqual(topic.saved, [77]);
    assert.equal(next.sent().length, 1);
  });

  test("a /check delivered again after the saved offset was lost runs once", async () => {
    await addSuppliers("Kalyanchik");
    const check = numbered(701, { text: "/check" });
    const bot = createBot();
    const first = startPoller(bot);
    bot.queue(check);
    await first.poller.poll();
    await first.poller.idle();
    assert.deepEqual(first.runs, ["Kalyanchik"]);

    await strapi.db.query(BOT_CURSOR_UID).deleteMany({});
    const again = createBot();
    const second = startPoller(again);
    again.queue(check);
    await second.poller.poll();
    await second.poller.idle();
    assert.deepEqual(second.runs, []);
    assert.deepEqual(again.sent(), []);
    assert.equal(await cursorOf(), 702);
  });

  test("two pollers given the same batch run every command once", async () => {
    await addSuppliers("Kalyanchik");
    const batch = [numbered(711, { text: "/check" }), numbered(712, { text: "/reviews", thread: 31 }), numbered(713, { text: "/help" })];
    const topic = watchTopicWrites();
    const bots = [createBot(), createBot()];
    const pollers = bots.map((bot) => startPoller(bot));
    for (const bot of bots) bot.queue(...batch);
    await Promise.all(pollers.map(({ poller }) => poller.poll()));
    for (const { poller } of pollers) await poller.poll();
    await Promise.all(pollers.map(({ poller }) => poller.idle()));
    topic.stop();
    assert.deepEqual(pollers.flatMap(({ runs }) => runs), ["Kalyanchik"]);
    assert.deepEqual(topic.saved, [31]);
    const replies = bots.flatMap(texts);
    assert.equal(replies.filter((text) => text.startsWith("Запустив перевірку")).length, 1);
    assert.equal(replies.filter((text) => text.startsWith("Команди моніторингу")).length, 1);
  });

  test("a chat removed from the settings does not keep old commands", async () => {
    await strapi.db.query(BOT_COMMAND_UID).create({
      data: { updateKey: `${BOT_ID}:1`, botId: BOT_ID, message: { text: "/help" }, receivedAt: new Date(clock - 25 * 60 * 60 * 1000) },
    });
    await saveSettings({ telegramChatId: null });
    const bot = createBot();
    await startPoller(bot).poller.poll();
    assert.deepEqual(await commandRows(), []);
    assert.deepEqual(bot.calls, []);
  });

  for (const mixed of [false, true]) {
    test(`a group change during getUpdates admits the new chat before advancing the cursor (mixed: ${mixed})`, async () => {
      await saveSettings({ reviewsThreadId: 31 });
      const bind = (id, chat, thread) => numbered(id, { text: "/reviews", chat, thread, messageId: id });
      const batch = mixed
        ? [bind(711, CHAT, 41), bind(712, NEXT_CHAT, 51), bind(713, CHAT, 42), bind(714, NEXT_CHAT, 52)]
        : [bind(712, NEXT_CHAT, 51)];
      const bot = createBotWith(...batch);
      duringCall(bot, "getUpdates", moveGroup);
      const { poller } = startPoller(bot);
      await poller.poll();
      poller.stop();
      const expected = mixed ? [712, 714] : [712];
      assert.deepEqual((await commandRows()).map(({ updateKey }) => updateKey), expected.map((id) => `${BOT_ID}:${id}`));
      assert.equal(await cursorOf(), expected.at(-1) + 1);
      assert.equal((await settingsRow()).reviewsThreadId, mixed ? 52 : 51);
      assert.deepEqual(bot.sent().map(({ chat_id, reply_parameters }) => [chat_id, reply_parameters.message_id]),
        expected.map((id) => [NEXT_CHAT, id]));

      const restarted = createBot();
      await startPoller(restarted).poller.poll();
      assert.equal(restarted.of("getUpdates")[0].body.offset, expected.at(-1) + 1);
      assert.deepEqual(restarted.sent(), []);
    });
  }

  test("a poll with an old group snapshot cannot retire another poller's new chat command", async () => {
    const slow = createBot();
    duringCall(slow, "getUpdates", async () => {
      await moveGroup();
      const other = createBotWith(numbered(715, { chat: NEXT_CHAT, text: "/reviews", thread: 51 }));
      const { poller } = startPoller(other);
      duringCall(other, "getUpdates", () => poller.stop());
      await poller.poll();
    });
    await startPoller(slow).poller.poll();
    await startPoller(createBot()).poller.poll();
    assert.equal(await cursorOf(), 716);
    assert.equal((await settingsRow()).reviewsThreadId, 51);
  });

  for (const text of ["/reviews", "/ban ExampleBrand", "/check", "/status"]) {
    test(`a group change during the role lookup retires ${text} without a reply or a new action`, async () => {
      await addSuppliers("First");
      const command = numbered(717, { text, thread: 41 });
      const bot = createBotWith(command);
      duringCall(bot, "getChatMember", moveGroup);
      const poller = startRealPoller(bot);
      await poller.poll();
      await poller.idle();
      const settings = await settingsRow();
      assert.equal(settings.telegramChatId, String(NEXT_CHAT));
      assert.equal(settings.reviewsThreadId, 50);
      assert.equal(settings.bannedBrands, null);
      assert.equal((await supplierRow("First")).lastRunAt, null);
      assert.deepEqual(bot.sent(), []);
      assert.ok((await commandRows())[0].finishedAt);
      await saveSettings({ telegramChatId: String(CHAT) });
      const restarted = createBotWith(command);
      await startPoller(restarted).poller.poll();
      assert.deepEqual(restarted.of("getChatMember"), []);
    });
  }

  test("a group change after a committed /reviews keeps the receipt and suppresses the obsolete reply", async () => {
    const bot = createBotWith(numbered(718, { text: "/reviews", thread: 41 }));
    const { poller } = startPoller(bot);
    await afterCommit(strapi, async () => (await settingsRow()).reviewsThreadId === 41, moveGroup, poller.poll);
    assert.equal((await settingsRow()).reviewsThreadId, 50);
    assert.ok((await commandRows())[0].finishedAt);
    assert.deepEqual(bot.sent(), []);
  });

  for (const [method, thread, manual] of [["getUpdates", 41, 55], ["getChatMember", 41, null], ["getChatMember", null, 55]]) {
    test(`a newer manual review topic (${manual}) survives /reviews during ${method}`, async () => {
      await saveSettings({ reviewsThreadId: 31 });
      const bot = createBotWith(numbered(719, { text: "/reviews", thread }));
      duringCall(bot, method, () => saveSettings({ reviewsThreadId: manual }));
      await startPoller(bot).poller.poll();
      assert.equal((await settingsRow()).reviewsThreadId, manual);
      assert.equal((await settingsRow()).telegramThreadId, REPORT_TOPIC);
      assert.deepEqual(bot.sent(), []);
      assert.ok((await commandRows())[0].finishedAt);
    });
  }

  test("a manual review topic chosen during the second role lookup wins over two successive commands", async () => {
    await saveSettings({ reviewsThreadId: 31 });
    const bot = createBotWith(numbered(720, { text: "/reviews", thread: 41 }), numbered(721, { text: "/reviews", thread: 42 }));
    duringCall(bot, "getChatMember", () => saveSettings({ reviewsThreadId: 60 }), 2);
    await startPoller(bot).poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 60);
    assert.deepEqual(bot.sent().map(({ message_thread_id }) => message_thread_id), [41]);
  });

  test("a second /reviews can clear the first binding after a restart and an unrelated settings edit", async () => {
    const bot = createBotWith(numbered(722, { text: "/reviews", thread: 41 }), numbered(723, { text: "/reviews" }));
    const { poller } = startPoller(bot);
    duringCall(bot, "sendMessage", () => poller.stop());
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 41);
    await saveSettings({ telegramThreadId: 85 });
    const restarted = createBot();
    await startPoller(restarted).poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, null);
    assert.equal((await settingsRow()).telegramThreadId, 85);
    assert.equal(restarted.sent().length, 1);
  });

  test("a manual review topic survives restart after a failed /reviews commit", async () => {
    await saveSettings({ reviewsThreadId: 31 });
    const bot = createBotWith(numbered(724, { text: "/reviews", thread: 41 }));
    const { poller } = startPoller(bot);
    await refusingCommits(strapi, { table: "supplier_watch_settings", when: "new.reviews_thread_id = 41" }, poller.poll);
    assert.equal((await settingsRow()).reviewsThreadId, 31);
    assert.equal((await commandRows())[0].finishedAt, null);
    poller.stop();
    await saveSettings({ reviewsThreadId: 55 });
    const restarted = createBot();
    await startPoller(restarted).poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 55);
    assert.deepEqual(restarted.sent(), []);
    assert.ok((await commandRows())[0].finishedAt);
  });

  test("a command that could not be saved is not confirmed to Telegram and runs when it is read again", async () => {
    let failing = true;
    const stop = strapi.db.lifecycles.subscribe({
      models: [BOT_CURSOR_UID],
      beforeUpdateMany() {
        if (failing) throw new Error("database is down");
      },
    });
    const bot = createBot();
    const { poller } = startPoller(bot);
    const batch = [numbered(721, { text: "/help" }), numbered(722, { text: "/reviews", thread: 12 })];
    bot.queue(...batch);
    await poller.poll();
    failing = false;
    stop();
    assert.deepEqual(bot.sent(), [], "nothing runs from an unsaved batch");
    assert.deepEqual(await commandRows(), [], "the batch is saved as a whole or not at all");

    bot.queue(...batch);
    await poller.poll();
    assert.equal(Object.hasOwn(bot.of("getUpdates")[1].body, "offset"), false, "the same updates are asked for again");
    assert.equal(bot.sent().length, 2);
    assert.equal((await settingsRow()).reviewsThreadId, 12);
    await poller.poll();
    assert.equal(bot.of("getUpdates")[2].body.offset, 723);
  });

  test("updates whose COMMIT the database refuses are not confirmed to Telegram", async () => {
    const bot = createBot();
    const { poller } = startPoller(bot);
    const reviews = numbered(601, { text: "/reviews", thread: 77 });
    bot.queue(reviews);
    await refusingCommits(strapi, { table: "bot_commands", when: "true" }, () => poller.poll());
    assert.deepEqual(await commandRows(), []);
    assert.deepEqual(bot.sent(), []);

    bot.queue(reviews);
    await poller.poll();
    assert.equal(Object.hasOwn(bot.of("getUpdates")[1].body, "offset"), false, "the same updates are asked for again");
    assert.equal((await settingsRow()).reviewsThreadId, 77);
    await poller.poll();
    assert.equal(bot.of("getUpdates")[2].body.offset, 602);
  });

  test("a /reviews whose COMMIT the database refuses is not answered as done and is tried again", async () => {
    const bot = createBot();
    const { poller } = startPoller(bot);
    bot.queue(numbered(601, { text: "/reviews", thread: 77 }));
    await refusingCommits(strapi, { table: "supplier_watch_settings", when: "new.reviews_thread_id = 77" }, () => poller.poll());
    assert.equal((await settingsRow()).reviewsThreadId, null);
    assert.deepEqual(texts(bot), []);

    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 77);
    assert.deepEqual(texts(bot), ["Готово: нові відгуки приходитимуть у цю тему."]);
  });

  test("a change whose COMMIT went through without an answer is answered as done", async () => {
    const bot = createBot();
    const { poller } = startPoller(bot);
    bot.queue(numbered(601, { text: "/reviews", thread: 77 }));
    const { transaction } = strapi.db;
    let lost = 0;
    strapi.db.transaction = async (...args) => {
      const value = await transaction.apply(strapi.db, args);
      if (!args[0] || strapi.db.inTransaction() || lost > 0 || (await settingsRow()).reviewsThreadId !== 77) return value;
      lost += 1;
      throw new Error("Connection terminated unexpectedly");
    };
    try {
      await poller.poll();
    } finally {
      strapi.db.transaction = transaction;
    }
    assert.equal(lost, 1);
    assert.deepEqual(texts(bot), ["Готово: нові відгуки приходитимуть у цю тему."]);
    await poller.poll();
    assert.equal(bot.sent().length, 1);
  });

  test("a second attempt asks Telegram for the sender's rights again", async () => {
    const statuses = { [ADMIN]: "administrator" };
    const bot = createBot({ statuses });
    const { poller } = startPoller(bot);
    bot.queue(numbered(605, { text: "/reviews", thread: 77 }));
    await refusingCommits(strapi, { table: "supplier_watch_settings", when: "new.reviews_thread_id = 77" }, () => poller.poll());
    statuses[ADMIN] = "member";
    pass(30 * 1000);
    await poller.poll();
    assert.equal(bot.of("getChatMember").length, 2);
    assert.equal((await settingsRow()).reviewsThreadId, null);
    assert.deepEqual(texts(bot), ["Ця команда лише для адміністраторів групи."]);
  });

  test("a demotion blocks topic changes and supplier runs until the denial expires", async (t) => {
    await addSuppliers("First");
    const statuses = { [ADMIN]: "creator" };
    const bot = createBot({ statuses });
    const { poller, runs } = startPoller(bot);
    const topic = watchTopicWrites();
    t.after(topic.stop);
    const bind = (thread) => numbered(600 + thread, { text: "/reviews", thread, messageId: thread });
    bot.queue(bind(41), bind(42));
    await poller.poll();
    assert.deepEqual(topic.saved, [41, 42]);

    statuses[ADMIN] = "member";
    bot.queue(bind(43), bind(44), numbered(645, { text: "/check", messageId: 45 }));
    await poller.poll();
    await poller.idle();
    assert.deepEqual(topic.saved, [41, 42]);
    assert.deepEqual(runs, []);
    assert.equal(bot.of("getChatMember").length, 3);
    assert.deepEqual(bot.sent().map(({ reply_parameters }) => reply_parameters.message_id), [41, 42, 43]);

    statuses[ADMIN] = "administrator";
    pass(5 * 60 * 1000 - 1);
    bot.queue(bind(46));
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 42);
    pass(1);
    bot.queue(bind(47));
    await poller.poll();
    assert.deepEqual(topic.saved, [41, 42, 47]);
    assert.equal(bot.of("getChatMember").length, 4);
    assert.deepEqual(bot.sent().map(({ reply_parameters }) => reply_parameters.message_id), [41, 42, 43, 47]);
  });

  test("missing or malformed membership leaves a topic change for the next poller", async (t) => {
    const topic = watchTopicWrites();
    t.after(topic.stop);
    const command = numbered(651, { text: "/reviews", thread: 47 });
    const bot = createBotWith(command);
    const { poller } = startPoller(bot);
    const incomplete = [null, { status: ["administrator"] }];
    bot.fail((method, body, respond) => method === "getChatMember"
      ? { ok: true, status: 200, json: async () => ({ ok: true, result: incomplete.shift() }) }
      : respond(method, body));
    await poller.poll();
    await poller.poll();
    assert.equal(await cursorOf(), 652);
    const [waiting] = await commandRows();
    assert.equal(waiting.attempts, 2);
    assert.equal(waiting.finishedAt, null);
    assert.deepEqual(topic.saved, []);
    assert.deepEqual(bot.sent(), []);
    poller.stop();

    const next = createBot();
    const { poller: restarted } = startPoller(next);
    await restarted.poll();
    next.queue(command);
    await restarted.poll();
    assert.deepEqual(topic.saved, [47]);
    assert.equal((await settingsRow()).reviewsThreadId, 47);
    assert.equal(next.of("getChatMember").length, 1);
    assert.equal(next.sent().length, 1);
    assert.ok((await commandRows())[0].finishedAt);
  });

  for (const status of ["administrator", "member"]) {
    test(`the ${status} role without a user leaves the topic change pending and does not block a new command`, async (t) => {
      const topic = watchTopicWrites();
      t.after(topic.stop);
      const logs = [];
      for (const level of ["warn", "error"]) t.mock.method(strapi.log, level, (...args) => logs.push(args));
      const command = numbered(653, { text: "/reviews", thread: 47, messageId: 47 });
      command.message.from.first_name = "private-actor";
      const bot = createBotWith(command, numbered(654, { text: "/help", messageId: 48 }));
      const { poller } = startPoller(bot);
      bot.fail((method, body, respond) => {
        if (method !== "getChatMember") return respond(method, body);
        bot.fail(null);
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { status } }) };
      });
      await poller.poll();
      const [waiting, help] = await commandRows();
      assert.equal(waiting.finishedAt, null);
      assert.equal(waiting.attempts, 1);
      assert.ok(help.finishedAt);
      assert.deepEqual(topic.saved, []);
      assert.deepEqual(bot.sent().map(({ reply_parameters }) => reply_parameters.message_id), [48]);
      assert.match(texts(bot)[0], /\/check/);
      assert.equal(bot.of("getChatMember").length, 2);
      assert.match(JSON.stringify(logs), /membership could not be verified/);
      assert.doesNotMatch(JSON.stringify(logs), /private-actor|secret-bot-token|\/reviews/);
      poller.stop();

      const next = createBot();
      const { poller: restarted } = startPoller(next);
      await restarted.poll();
      assert.equal(next.of("getUpdates")[0].body.offset, 655);
      assert.equal((await settingsRow()).reviewsThreadId, 47);
      next.queue(command);
      await restarted.poll();
      assert.deepEqual(topic.saved, [47]);
      assert.equal(next.of("getChatMember").length, 1);
      assert.deepEqual(next.sent().map(({ reply_parameters }) => reply_parameters.message_id), [47]);
      assert.ok((await commandRows())[0].finishedAt);
    });
  }

  test("a retry clears a cached denial independently of the refusal throttle", async () => {
    const statuses = { [ADMIN]: "member" };
    const bot = createBot({ statuses });
    const { poller } = startPoller(bot);
    let first = true;
    bot.fail((method, body, respond) => {
      if (method === "getChatMember" && first) {
        first = false;
        return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
      }
      return respond(method, body);
    });
    bot.queue(numbered(661, { text: "/reviews", thread: 51 }), numbered(662, { text: "/help", messageId: 52 }));
    await poller.poll();
    assert.deepEqual(bot.sent().map(({ reply_parameters }) => reply_parameters.message_id), [52]);
    statuses[ADMIN] = "administrator";
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 51);
    bot.queue(numbered(663, { text: "/reviews", thread: 53 }));
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 53);
    statuses[ADMIN] = "member";
    bot.queue(numbered(664, { text: "/reviews", thread: 54 }));
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 53);
    assert.equal(bot.of("getChatMember").length, 5);
    assert.equal(bot.sent().length, 3);
  });

  test("a cached denial applies only to the same bot, chat and sender", async () => {
    const statuses = { [ADMIN]: "restricted", [MEMBER]: "creator" };
    const bot = createBot({ statuses });
    const { poller } = startPoller(bot);
    bot.queue(numbered(671, { text: "/reviews", thread: 61 }));
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, null);

    bot.queue(numbered(672, { text: "/reviews", from: MEMBER, thread: 62 }));
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 62);
    const other = createBotWith(numbered(671, { text: "/reviews", thread: 63 }));
    await startPoller(other, { token: `${OTHER_BOT_ID}:token` }).poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 63);
    await saveSettings({ telegramChatId: "-100888" });
    statuses[ADMIN] = "administrator";
    bot.queue(numbered(673, { text: "/reviews", thread: 64, chat: -100888 }));
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 64);
    assert.deepEqual(bot.of("getChatMember").map(({ body }) => [body.chat_id, body.user_id]),
      [[CHAT, ADMIN], [CHAT, MEMBER], [-100888, ADMIN]]);
  });

  test("a failed refusal reply cannot revive a denied command after promotion", async () => {
    const command = numbered(681, { text: "/reviews", thread: 71 });
    const bot = createBot({ statuses: { [ADMIN]: "member" } });
    bot.fail((method, body, respond) => method === "sendMessage"
      ? { ok: false, status: 502, json: async () => ({ ok: false }) }
      : respond(method, body));
    bot.queue(command);
    await startPoller(bot).poller.poll();
    assert.equal(bot.sent().length, 1);
    const next = createBotWith(command);
    await startPoller(next).poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, null);
    assert.deepEqual(next.of("getChatMember"), []);
    assert.deepEqual(next.sent(), []);
    assert.ok((await commandRows())[0].finishedAt);
  });

  test("a failed refusal uses one attempt per sender and chat until exactly five minutes have passed", async () => {
    const bot = createBot({ statuses: { [ADMIN]: "member", [MEMBER]: "member" } });
    const { poller } = startPoller(bot);
    const refused = (id, from = MEMBER, chat = CHAT) => numbered(id, { text: "/reviews", thread: id, messageId: id, from, chat });
    const attempts = () => bot.sent().map(({ reply_parameters }) => reply_parameters.message_id);
    bot.fail((method, body, respond) => method === "sendMessage"
      ? { ok: false, status: 502, json: async () => ({ ok: false }) }
      : respond(method, body));
    bot.queue(refused(682));
    await poller.poll();
    assert.deepEqual(attempts(), [682]);
    assert.ok((await commandRows())[0].finishedAt);

    bot.fail(null);
    pass(299_999);
    bot.queue(refused(683), refused(684, ADMIN));
    await poller.poll();
    assert.deepEqual(attempts(), [682, 684]);
    await saveSettings({ telegramChatId: "-100888" });
    bot.queue(refused(685, MEMBER, -100888));
    await poller.poll();
    assert.deepEqual(attempts(), [682, 684, 685]);
    await saveSettings({ telegramChatId: String(CHAT) });
    pass(1);
    bot.queue(refused(686), refused(687), refused(688, ADMIN));
    await poller.poll();
    assert.deepEqual(attempts(), [682, 684, 685, 686]);
    assert.equal((await settingsRow()).reviewsThreadId, null);
    assert.ok((await commandRows()).every((row) => row.finishedAt));
  });

  test("a command that waited since an earlier poll does not use rights checked back then", async () => {
    const other = 3;
    const statuses = { [ADMIN]: "administrator", [other]: "administrator" };
    const bot = createBot({ statuses });
    const { poller } = startPoller(bot);
    bot.queue(
      numbered(606, { text: "/help", from: other }),
      numbered(607, { text: "/reviews", thread: 77 }),
      numbered(608, { text: "/reviews", thread: 78, from: other })
    );
    await refusingCommits(strapi, { table: "supplier_watch_settings", when: "new.reviews_thread_id = 77" }, () => poller.poll());
    statuses[other] = "member";
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 77);
    assert.equal(texts(bot).at(-1), "Ця команда лише для адміністраторів групи.");
  });

  test("a poller with an older list of commands counts the attempts of the others and asks for the rights again", async () => {
    const batch = [numbered(606, { text: "/help" }), numbered(607, { text: "/reviews", thread: 77 })];
    const statuses = { [ADMIN]: "administrator" };
    const slow = createBot({ statuses });
    slow.queue(...batch);
    let answer;
    slow.fail((method, body, respond) =>
      method === "sendMessage" && !answer ? new Promise((resolve) => (answer = () => resolve(respond(method, body)))) : respond(method, body)
    );
    const polling = startPoller(slow).poller.poll();
    await until(() => answer);

    const { poller: other } = startPoller(createBotWith(...batch));
    await refusingCommits(strapi, { table: "supplier_watch_settings", when: "new.reviews_thread_id = 77" }, () => other.poll());
    statuses[ADMIN] = "member";
    answer();
    await polling;
    assert.equal((await settingsRow()).reviewsThreadId, null);
    assert.equal(slow.of("getChatMember").length, 2);
    assert.equal(texts(slow).at(-1), "Ця команда лише для адміністраторів групи.");
    assert.equal((await commandRows()).at(-1).attempts, 2);
  });

  test("a claim counts from the stored attempts, and one of two claims at once succeeds", async () => {
    const row = await strapi.db.query(BOT_COMMAND_UID).create({
      data: { updateKey: `${BOT_ID}:609`, botId: BOT_ID, message: { text: "/help" }, receivedAt: new Date(clock) },
    });
    const stores = [0, 1].map(() => createCommandStore({ strapi, botId: BOT_ID, now: () => new Date(clock) }));
    const attempts = [];
    for (const store of [...stores, ...stores]) {
      const work = await store.claim(row);
      attempts.push(work.attempts);
      await work.release();
    }
    assert.deepEqual(attempts, [1, 2, 3, 4]);

    const claimed = (await Promise.all(stores.map((store) => store.claim(row)))).filter(Boolean);
    assert.deepEqual(claimed.map((work) => work.attempts), [5]);
    await claimed[0].release();

    let between = null;
    const stop = strapi.db.lifecycles.subscribe({
      models: [BOT_COMMAND_UID],
      async beforeUpdateMany() {
        if (between) return;
        between = "claiming";
        between = await stores[1].claim(row);
        await between.release();
      },
    });
    const late = await stores[0].claim(row).finally(stop);
    assert.deepEqual([between.attempts, late], [6, null], "an attempt made after the read is not lost");
  });

  test("a saved command checks the sender's rights again when it runs", async () => {
    const bot = createBot();
    const { poller } = startPoller(bot);
    bot.fail((method, body, respond) => {
      if (method === "sendMessage") poller.stop();
      return respond(method, body);
    });
    bot.queue(numbered(731, { text: "/help" }), numbered(732, { text: "/reviews", thread: 77 }));
    await poller.poll();

    const next = createBot({ statuses: { [ADMIN]: "member" } });
    await startPoller(next).poller.poll();
    assert.equal(next.of("getChatMember").length, 1);
    assert.deepEqual(texts(next), ["Ця команда лише для адміністраторів групи."]);
    assert.equal((await settingsRow()).reviewsThreadId, null);
  });

  test("a saved command that got too old, or whose chat is no longer the report chat, is dropped", async () => {
    for (const change of [() => pass(MAX_COMMAND_AGE_MS + 1000), () => saveSettings({ telegramChatId: "-100888" })]) {
      const bot = createBot();
      const { poller } = startPoller(bot);
      bot.fail((method, body, respond) => {
        if (method === "sendMessage") poller.stop();
        return respond(method, body);
      });
      nextUpdateId += 2;
      const date = new Date(clock);
      bot.queue(update({ text: "/help", date }), update({ text: "/reviews", thread: 77, date }));
      await poller.poll();
      assert.equal((await commandRows()).filter((row) => row.finishedAt === null).length, 1);

      await change();
      const next = createBot();
      await startPoller(next).poller.poll();
      assert.deepEqual(next.sent(), []);
      assert.equal((await settingsRow()).reviewsThreadId, null);
      assert.ok((await commandRows()).every((row) => row.finishedAt !== null));
    }
  });

  test("a process that dies inside a /check leaves the suppliers it had not started, and never repeats one", async () => {
    await addSuppliers("First", "Second", "Third");
    const started = [];
    const dead = startPoller(createBotWith(numbered(741, { text: "/check" })), {
      runOne: locking((target) => {
        started.push(target.name);
        return new Promise(() => {});
      }),
    });
    await dead.poller.poll();
    await until(() => started.length === 1);

    const early = startPoller(createBot());
    await early.poller.poll();
    await early.poller.idle();
    assert.deepEqual(early.runs, [], "the first process may still be alive");

    pass(LEASE_MS + 1000);
    const bot = createBot();
    const next = startPoller(bot);
    await next.poller.poll();
    await next.poller.idle();
    assert.deepEqual([...started, ...next.runs], ["First", "Second", "Third"]);
    assert.match(texts(bot)[0], /^Запустив перевірку: Second, Third\./);
    assert.deepEqual(next.poller.pending, new Set());
    await next.poller.poll();
    await next.poller.idle();
    assert.deepEqual(next.runs, ["Second", "Third"]);
    assert.ok((await commandRows()).every((row) => row.finishedAt !== null && row.message === null));
  });

  test("a /check interrupted for longer than the command age says which suppliers were not started", async () => {
    await addSuppliers("First", "Second");
    let started = 0;
    const dead = startPoller(createBotWith(numbered(751, { text: "/check", thread: 9 })), {
      runOne: locking(() => {
        started += 1;
        return new Promise(() => {});
      }),
    });
    await dead.poller.poll();
    await until(() => started === 1);

    pass(MAX_COMMAND_AGE_MS + 1000);
    const bot = createBot();
    const next = startPoller(bot);
    await next.poller.poll();
    await next.poller.idle();
    assert.deepEqual(next.runs, []);
    assert.deepEqual(texts(bot), ["Перевірку перервав перезапуск сервера, не запущено: Second. Надішліть /check ще раз."]);
    assert.equal(bot.sent()[0].message_thread_id, 9);
  });

  const supplierRow = (name) => strapi.db.query(SUPPLIER_UID).findOne({ where: { name } });

  /** A poller that runs suppliers for real. Without watches a run takes its lock, reads no site and is skipped. */
  const startRealPoller = (bot, { through = strapi } = {}) =>
    startPoller(bot, {
      runOne: undefined,
      runAndReportImpl: (options) => runAndReport({ ...options, strapi: through, deps: { sendReport: async () => ({ sent: false }) } }),
    }).poller;

  /** Strapi whose next read of a supplier document stops until `resume`. */
  const stoppingAtSupplierRead = () => {
    let resume;
    let reached;
    const reading = new Promise((resolve) => (reached = resolve));
    const gate = new Promise((resolve) => (resume = resolve));
    const documents = (uid) => {
      const service = strapi.documents(uid);
      if (uid !== SUPPLIER_UID) return service;
      return { ...service, findOne: async (options) => (reached(), await gate, service.findOne(options)) };
    };
    return { reading, resume, through: new Proxy(strapi, { get: (target, key) => (key === "documents" ? documents : target[key]) }) };
  };

  test("a group change before taking the supplier lock retires the queued /check", async () => {
    await addSuppliers("First");
    const { reading, resume, through } = stoppingAtSupplierRead();
    const bot = createBotWith(numbered(751, { text: "/check" }));
    const poller = startRealPoller(bot, { through });
    await poller.poll();
    await reading;
    await moveGroup();
    resume();
    await poller.idle();
    assert.equal((await supplierRow("First")).lastRunAt, null);
    assert.ok((await commandRows())[0].finishedAt);
    assert.equal(bot.sent().length, 1, "only the initial queue acknowledgement");
    assert.equal(poller.pending.size, 0);
  });

  test("a group change between suppliers stops the rest of a /check", async () => {
    await addSuppliers("First", "Second");
    const bot = createBotWith(numbered(752, { text: "/check" }));
    const { poller } = startPoller(bot, {
      runOne: undefined,
      runAndReportImpl: (options) => runAndReport({ ...options, deps: { sendReport: moveGroup } }),
    });
    await poller.poll();
    await poller.idle();
    assert.ok((await supplierRow("First")).lastRunAt);
    assert.equal((await supplierRow("Second")).lastRunAt, null);
    assert.ok((await commandRows())[0].finishedAt);
    assert.equal(bot.sent().length, 1);
    assert.equal(poller.pending.size, 0);
  });

  test("a supplier whose run had not taken its lock is started by the next process, once", async () => {
    await addSuppliers("Kalyanchik");
    const { reading, resume, through } = stoppingAtSupplierRead();
    const slowBot = createBotWith(numbered(755, { text: "/check" }));
    const slow = startRealPoller(slowBot, { through });
    await slow.poll();
    await reading;
    assert.equal((await supplierRow("Kalyanchik")).lastRunAt, null);

    pass(LEASE_MS + 1000);
    const bot = createBot();
    const next = startRealPoller(bot);
    await next.poll();
    await next.idle();
    const ran = await supplierRow("Kalyanchik");
    assert.deepEqual([ran.lastRunStatus, ran.lastRunSummary?.reason], ["skipped", "no-watches"], "the run took place");
    assert.match(texts(bot)[0], /^Запустив перевірку: Kalyanchik\./);

    resume();
    await slow.idle();
    const after = await supplierRow("Kalyanchik");
    assert.deepEqual([after.lastRunAt, after.lastRunStatus], [ran.lastRunAt, "skipped"], "the first process takes no lock any more");
    assert.equal(slowBot.sent().length, 1);
    assert.ok((await commandRows()).every((row) => row.finishedAt !== null));
  });

  test("a supplier whose lock the database refused at COMMIT stays in the /check and is started later", async () => {
    await addSuppliers("Kalyanchik");
    const bot = createBotWith(numbered(756, { text: "/check" }));
    const poller = startRealPoller(bot);
    await refusingCommits(strapi, { table: "suppliers", when: "new.last_run_status = 'running'" }, async () => {
      await poller.poll();
      await poller.idle();
    });
    assert.equal((await supplierRow("Kalyanchik")).lastRunAt, null);
    const [row] = await commandRows();
    assert.equal(row.finishedAt, null);
    assert.equal(row.waiting.length, 1);

    await poller.poll();
    await poller.idle();
    assert.equal((await supplierRow("Kalyanchik")).lastRunStatus, "skipped");
    assert.ok((await commandRows()).every(({ finishedAt }) => finishedAt !== null));
  });

  test("a /check that never gets a lock is given up with a word about it", async () => {
    await addSuppliers("Kalyanchik");
    const bot = createBotWith(numbered(757, { text: "/check" }));
    let attempts = 0;
    const { poller } = startPoller(bot, {
      runOne: async () => {
        attempts += 1;
        throw new Error("database is down");
      },
    });
    for (let round = 0; round < 6; round += 1) {
      await poller.poll();
      await poller.idle();
    }
    assert.equal(attempts, 3);
    assert.equal(texts(bot).at(-1), "Не вдалося запустити перевірку: Kalyanchik. Надішліть /check ще раз.");
    assert.ok((await commandRows()).every(({ finishedAt }) => finishedAt !== null));
  });

  test("a supplier waiting for a dealer sample at a stop is left to the next process", async () => {
    await strapi.documents(SUPPLIER_UID).create({
      data: { name: "Dealer", baseUrl: "https://supplier.test/", adapter: "kalyanchik-opt", enabled: true },
    });
    const finishSample = acquireDealerSampleLock({ documentId: "sampled" });
    try {
      const stopping = startRealPoller(createBotWith(numbered(758, { text: "/check" })));
      await stopping.poll();
      await new Promise((resolve) => setTimeout(resolve, 50));
      cancelDealerSampleWaits(strapi);
      stopping.stop();
      await stopping.idle();
    } finally {
      finishSample();
    }
    assert.equal((await supplierRow("Dealer")).lastRunAt, null);

    const next = startRealPoller(createBot());
    await next.poll();
    await next.idle();
    assert.equal((await supplierRow("Dealer")).lastRunStatus, "skipped");
  });

  const addSupplier = (name, adapter) =>
    strapi.documents(SUPPLIER_UID).create({ data: { name, baseUrl: "https://supplier.test/", adapter, enabled: true } });

  /** Names of the suppliers whose run took its lock while `act` ran. */
  const runsStartedDuring = async (act) => {
    const ids = [];
    const stop = strapi.db.lifecycles.subscribe({
      models: [SUPPLIER_UID],
      afterUpdateMany({ params, result }) {
        if (params.data.lastRunStatus === "running" && result.count === 1) ids.push(params.where.id);
      },
    });
    try {
      await act(ids);
    } finally {
      stop();
    }
    const rows = await strapi.db.query(SUPPLIER_UID).findMany({ where: { id: { $in: ids } } });
    return ids.map((id) => rows.find((row) => row.id === id).name);
  };

  /** Runs `act` during a dealer sample, with a run waiting 20 ms for it instead of 90 seconds. */
  const duringDealerSample = async (act) => {
    const setTimer = globalThis.setTimeout;
    let waits = 0;
    globalThis.setTimeout = (run, delay, ...rest) => {
      if (delay !== 90_000) return setTimer(run, delay, ...rest);
      waits += 1;
      return setTimer(run, 20, ...rest);
    };
    const finishSample = acquireDealerSampleLock({ documentId: "sampled" });
    try {
      await act({ finishSample, waits: () => waits });
    } finally {
      finishSample();
      globalThis.setTimeout = setTimer;
    }
  };

  test("a supplier that could not start during a dealer sample starts after the others, once", async () => {
    await addSupplier("Dealer", "kalyanchik-opt");
    await addSupplier("Storm", "stormhookah");
    const bot = createBotWith(numbered(763, { text: "/check" }));
    const poller = startRealPoller(bot);
    const started = await runsStartedDuring((ids) =>
      duringDealerSample(async ({ finishSample }) => {
        await poller.poll();
        await until(() => ids.length === 1);
        finishSample();
        await poller.idle();
        await poller.poll();
        await poller.idle();
      })
    );
    assert.deepEqual(started, ["Storm", "Dealer"]);
    assert.equal((await supplierRow("Dealer")).lastRunSummary.reason, "no-watches", "the run took place");
    assert.deepEqual(texts(bot).map((text) => text.split(/[.:]/)[0]), ["Запустив перевірку", "Готово", "Готово"]);
    assert.ok((await commandRows()).every(({ finishedAt }) => finishedAt !== null));
    assert.deepEqual(poller.pending, new Set());
  });

  test("a supplier that never gets past a dealer sample is given up with a word about it, and can be checked later", async () => {
    await addSupplier("Dealer", "kalyanchik-opt");
    const bot = createBotWith(numbered(764, { text: "/check" }));
    const poller = startRealPoller(bot);
    await duringDealerSample(async ({ waits }) => {
      await poller.poll();
      await poller.idle();
      await poller.poll();
      await poller.idle();
      assert.equal(waits(), 3);
    });
    assert.equal((await supplierRow("Dealer")).lastRunAt, null);
    assert.equal(texts(bot).length, 2);
    assert.equal(texts(bot)[1], "Не вдалося запустити перевірку: Dealer. Надішліть /check ще раз.");
    assert.ok((await commandRows()).every(({ finishedAt }) => finishedAt !== null));

    bot.queue(numbered(765, { text: "/check" }));
    const started = await runsStartedDuring(async () => {
      await poller.poll();
      await poller.idle();
    });
    assert.deepEqual(started, ["Dealer"]);
  });

  test("a supplier another process started first is refused once and not tried again", async () => {
    await addSuppliers("Kalyanchik");
    const { reading, resume, through } = stoppingAtSupplierRead();
    const bot = createBotWith(numbered(766, { text: "/check" }));
    const poller = startRealPoller(bot, { through });
    await poller.poll();
    await reading;
    const other = { lastRunStatus: "running", lastRunAt: new Date(), runLeaseUntil: new Date(Date.now() + 60 * 1000) };
    await strapi.db.query(SUPPLIER_UID).updateMany({ where: { name: "Kalyanchik" }, data: other });
    resume();
    await poller.idle();
    await poller.poll();
    await poller.idle();
    assert.equal(texts(bot).length, 2);
    assert.match(texts(bot)[1], /^Готово: Kalyanchik — пропущено\./);
    assert.equal(new Date((await supplierRow("Kalyanchik")).lastRunAt).getTime(), other.lastRunAt.getTime());
    assert.ok((await commandRows()).every(({ finishedAt }) => finishedAt !== null));
  });

  test("a supplier whose run died is offered again when its lease ends, and /status calls the run failed", async () => {
    await addSuppliers("Kalyanchik");
    const setLease = (ms) =>
      strapi.db.query(SUPPLIER_UID).updateMany({
        where: { name: "Kalyanchik" },
        data: { lastRunStatus: "running", lastRunAt: new Date(clock - 60 * 60 * 1000), runLeaseUntil: new Date(clock + ms) },
      });
    await setLease(60 * 1000);
    const bot = createBot();
    const { poller, runs } = startPoller(bot);
    bot.queue(numbered(759, { text: "/check" }), numbered(760, { text: "/status" }));
    await poller.poll();
    await poller.idle();
    assert.deepEqual(runs, []);
    assert.match(texts(bot)[0], /Kalyanchik: перевірка вже триває/);
    assert.match(texts(bot)[1], /Останній обхід: триває/);

    await setLease(-1000);
    bot.queue(numbered(761, { text: "/status" }), numbered(762, { text: "/check" }));
    await poller.poll();
    await poller.idle();
    assert.match(texts(bot)[2], /Останній обхід: .*, помилка/);
    assert.deepEqual(runs, ["Kalyanchik"]);
  });

  test("stopping the poller hands the rest of a /check to the next process at once", async () => {
    await addSuppliers("First", "Second");
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const bot = createBotWith(numbered(761, { text: "/check" }));
    const started = [];
    const { poller } = startPoller(bot, {
      runOne: locking(async (target) => {
        started.push(target.name);
        await gate;
        return { result: { status: "ok" } };
      }),
    });
    await poller.poll();
    await until(() => started.length === 1);
    poller.stop();
    await poller.release();

    const next = startPoller(createBot());
    await next.poller.poll();
    await next.poller.idle();
    release();
    await poller.idle();
    assert.deepEqual(started, ["First"]);
    assert.deepEqual(next.runs, ["Second"]);
    assert.deepEqual(poller.pending, new Set(), "nothing stays queued");
  });

  test("a poller whose /check was taken over starts no more of its suppliers", async () => {
    await addSuppliers("First", "Second");
    let finishFirst;
    const slow = startPoller(createBotWith(numbered(765, { text: "/check" })), {
      runOne: locking((target) => {
        slow.runs.push(target.name);
        const done = { result: { status: "ok" } };
        return finishFirst ? done : new Promise((resolve) => (finishFirst = () => resolve(done)));
      }),
    });
    await slow.poller.poll();
    await until(() => finishFirst);

    pass(LEASE_MS + 1000);
    const next = startPoller(createBot());
    await next.poller.poll();
    await next.poller.idle();
    finishFirst();
    await slow.poller.idle();
    assert.deepEqual(slow.runs, ["First"]);
    assert.deepEqual(next.runs, ["Second"]);
    assert.deepEqual(slow.poller.pending, new Set());
  });

  test("a queued supplier that was checked meanwhile is not checked again", async () => {
    await addSuppliers("First", "Second");
    const bot = createBotWith(numbered(771, { text: "/check" }));
    const { poller, runs } = startPoller(bot, {
      runOne: locking(async (target) => {
        runs.push(target.name);
        await strapi.db.query(SUPPLIER_UID).updateMany({ where: { name: "Second" }, data: { lastRunStatus: "ok", lastRunAt: new Date(clock) } });
        return { result: { status: "ok" } };
      }),
    });
    await poller.poll();
    await poller.idle();
    assert.deepEqual(runs, ["First"]);
    assert.match(texts(bot).at(-1), /^Second не запущено: перевіряли щойно/);
  });

  test("a command held by a dead process waits for its lease, then runs once and in order", async () => {
    const topic = watchTopicWrites();
    const dead = createBotWith(numbered(781, { text: "/reviews", thread: 31 }), numbered(782, { text: "/reviews", thread: 32 }), numbered(783, { text: "/help" }));
    const crashed = crashOn(dead, "getChatMember");
    startPoller(dead).poller.poll();
    await crashed;

    const bot = createBot();
    const { poller } = startPoller(bot);
    await poller.poll();
    assert.deepEqual(topic.saved, [], "the later topic does not overtake the earlier one");
    assert.equal(bot.sent().length, 1, "an unrelated command does not wait");

    pass(LEASE_MS + 1000);
    await poller.poll();
    await poller.poll();
    topic.stop();
    assert.deepEqual(topic.saved, [31, 32]);
    assert.equal(bot.sent().length, 3);
  });

  test("a slow poller whose command was taken over changes nothing and answers nothing", async () => {
    const topic = watchTopicWrites();
    let answer;
    const slow = createBotWith(numbered(791, { text: "/reviews", thread: 31 }));
    slow.fail((method, body, respond) =>
      method === "getChatMember" ? new Promise((resolve) => (answer = () => resolve(respond(method, body)))) : respond(method, body)
    );
    const polling = startPoller(slow).poller.poll();
    await until(() => answer);

    pass(LEASE_MS + 1000);
    const bot = createBotWith(numbered(792, { text: "/reviews", thread: 32 }));
    await startPoller(bot).poller.poll();
    answer();
    await polling;
    topic.stop();
    assert.deepEqual(topic.saved, [31, 32]);
    assert.equal(bot.sent().length, 2);
    assert.deepEqual(slow.sent(), []);
  });

  test("a failed rights check is tried again on the next polls, a limited number of times", async () => {
    let failures = 1;
    const bot = createBotWith(numbered(801, { text: "/reviews", thread: 31 }));
    bot.fail((method, body, respond) => {
      if (method !== "getChatMember" || failures === 0) return respond(method, body);
      failures -= 1;
      return { ok: false, status: 502, json: async () => ({ ok: false, description: "Bad Gateway" }) };
    });
    const { poller } = startPoller(bot);
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, null);
    await poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 31);

    failures = Infinity;
    bot.queue(numbered(802, { text: "/reviews", thread: 32, from: 3 }));
    for (let round = 0; round < 6; round += 1) await poller.poll();
    assert.equal(bot.of("getChatMember").filter((call) => call.body.user_id === 3).length, 3);
    assert.ok((await commandRows()).every((row) => row.finishedAt !== null));

    bot.fail((method, body, respond) =>
      method === "getChatMember" ? { ok: false, status: 400, json: async () => ({ ok: false, description: "user not found" }) } : respond(method, body)
    );
    bot.queue(numbered(803, { text: "/reviews", thread: 33, from: 4 }));
    for (let round = 0; round < 3; round += 1) await poller.poll();
    assert.equal(bot.of("getChatMember").filter((call) => call.body.user_id === 4).length, 1, "a refusal by Telegram is final");
  });

  test("saved commands run while Telegram gives no updates", async () => {
    const first = createBot();
    const { poller } = startPoller(first);
    first.fail((method, body, respond) => {
      if (method === "sendMessage") poller.stop();
      return respond(method, body);
    });
    first.queue(numbered(805, { text: "/help" }), numbered(806, { text: "/reviews", thread: 77 }));
    await poller.poll();

    const bot = createBot();
    bot.fail((method, body, respond) =>
      method === "getUpdates" ? { ok: false, status: 502, json: async () => ({ ok: false, description: "Bad Gateway" }) } : respond(method, body)
    );
    await startPoller(bot).poller.poll();
    assert.equal((await settingsRow()).reviewsThreadId, 77);
  });

  test("a brand command that fails halfway leaves the brands as they were", async () => {
    const bot = createBotWith(numbered(808, { text: "/ban Amy" }));
    const { poller } = startPoller(bot);
    const { query } = strapi.db;
    strapi.db.query = (uid) => {
      if (uid === SUPPLIER_ITEM_UID) throw new Error("database is down");
      return query.call(strapi.db, uid);
    };
    try {
      for (let round = 0; round < 3; round += 1) await poller.poll();
    } finally {
      strapi.db.query = query;
    }
    assert.deepEqual(texts(bot), ["Не вдалося виконати /ban, деталі в логах сервера."]);
    assert.equal((await settingsRow()).bannedBrands, null);
    assert.ok((await commandRows()).every((row) => row.finishedAt !== null));
  });

  test("only commands are stored, a finished one keeps no message, and all are deleted after a day", async () => {
    const bot = createBotWith(
      numbered(811, { text: "just chatting" }),
      numbered(812, { text: "/help", chat: -100999 }),
      numbered(813, { text: "/start" }),
      numbered(814, { text: "/help" })
    );
    const { poller } = startPoller(bot);
    await poller.poll();
    const [row, ...others] = await commandRows();
    assert.deepEqual(others, []);
    assert.equal(row.updateKey, "123456:814");
    assert.equal(row.message, null);
    assert.equal(row.leaseUntil, null);
    assert.equal(JSON.stringify(row).includes("secret-bot-token"), false);

    pass(23 * 60 * 60 * 1000);
    await poller.poll();
    assert.equal((await commandRows()).length, 1, "a day of redeliveries is still recognised");
    pass(2 * 60 * 60 * 1000);
    await poller.poll();
    assert.deepEqual(await commandRows(), []);
  });

  test("bots do not share stored commands", async () => {
    const bot = createBotWith(numbered(821, { text: "/reviews", thread: 31 }));
    crashOn(bot, "getChatMember");
    startPoller(bot).poller.poll();
    await until(() => bot.of("getChatMember").length === 1);
    pass(LEASE_MS + 1000);

    const other = createBotWith(numbered(821, { text: "/reviews", thread: 32 }));
    await startPoller(other, { token: `${OTHER_BOT_ID}:another-token` }).poller.poll();
    assert.equal(other.sent().length, 1);
    assert.equal((await settingsRow()).reviewsThreadId, 32);
  });

  test("every bot keeps its own place in the updates, also after its token is replaced", async () => {
    const first = createBotWith(numbered(9999, { text: "/help" }));
    await startPoller(first).poller.poll();

    const other = createBotWith(numbered(15, { text: "/reviews", thread: 32 }));
    const { poller } = startPoller(other, { token: `${OTHER_BOT_ID}:another-token` });
    await poller.poll();
    assert.equal(Object.hasOwn(other.of("getUpdates")[0].body, "offset"), false, "a new bot asks for everything it has not read");
    assert.equal((await settingsRow()).reviewsThreadId, 32);
    assert.deepEqual([await cursorOf(), await cursorOf(OTHER_BOT_ID)], [10000, 16]);

    const rotated = createBot();
    await startPoller(rotated, { token: `${BOT_ID}:replaced-secret` }).poller.poll();
    assert.equal(rotated.of("getUpdates")[0].body.offset, 10000);
  });

  test("the offset an earlier version kept for all bots neither skips a command nor is sent, on the first poll or later", async () => {
    await saveSettings({ telegramUpdateOffset: 602 });
    const topic = watchTopicWrites();
    const batch = (first) => [
      numbered(600, { text: "/reviews", thread: first }),
      numbered(601, { text: "/help" }),
      numbered(602, { text: "/reviews", thread: first + 1 }),
    ];
    const bot = createBotWith(...batch(31));
    const { poller } = startPoller(bot);
    await poller.poll();
    assert.equal(Object.hasOwn(bot.of("getUpdates")[0].body, "offset"), false);
    assert.deepEqual(topic.saved, [31, 32], "an update right below the offset proves nothing");
    assert.equal(bot.sent().length, 3);
    await poller.poll();
    assert.equal(bot.of("getUpdates")[1].body.offset, 603);

    const other = createBotWith(numbered(598, { text: "/help" }));
    const { poller: later } = startPoller(other, { token: `${OTHER_BOT_ID}:another-token` });
    await later.poll();
    other.queue(...batch(33));
    await later.poll();
    topic.stop();
    assert.equal(other.of("getUpdates")[1].body.offset, 599);
    assert.deepEqual(topic.saved, [31, 32, 33, 34], "a bot that has its own place reads the same ids");
    assert.equal(other.sent().length, 4);
    assert.equal(Number((await settingsRow()).telegramUpdateOffset), 602, "the old value stays for a rollback");
  });

  test("a /check an earlier version has just run is refused by the cooldown when it comes again", async () => {
    await addSuppliers("Kalyanchik");
    await saveSettings({ telegramUpdateOffset: 602 });
    await strapi.db.query(SUPPLIER_UID).updateMany({ where: { name: "Kalyanchik" }, data: { lastRunStatus: "ok", lastRunAt: new Date(clock - 60 * 1000) } });
    const bot = createBotWith(numbered(601, { text: "/check" }));
    const { poller, runs } = startPoller(bot);
    await poller.poll();
    await poller.idle();
    assert.deepEqual(runs, []);
    assert.match(texts(bot)[0], /перевіряли щойно/);
  });

  test("the database refuses a second row for one update and a second cursor for one bot", async () => {
    const add = () => strapi.db.query(BOT_COMMAND_UID).create({ data: { updateKey: "123456:831", botId: "123456", receivedAt: new Date(clock) } });
    await add();
    await assert.rejects(add(), { code: "23505" });
    const addCursor = () => strapi.db.query(BOT_CURSOR_UID).create({ data: { botId: BOT_ID } });
    await addCursor();
    await assert.rejects(addCursor(), { code: "23505" });
  });

  test("the stored commands and cursors are in no API, admin list or MCP tool", () => {
    const listed = strapi.plugin("content-manager").service("content-types").findDisplayedContentTypes();
    for (const type of [BOT_COMMAND_UID, BOT_CURSOR_UID]) {
      assert.equal(listed.some(({ uid }) => uid === type), false);
      const attributes = Object.entries(strapi.contentTypes[type].attributes);
      assert.ok(attributes.every(([name, { private: hidden }]) => hidden || ["createdAt", "updatedAt", "publishedAt"].includes(name)));
    }
    const graphqlTypes = Object.keys(strapi.plugin("graphql").service("content-api").buildSchema().getTypeMap());
    assert.ok(graphqlTypes.includes("Product"));
    assert.equal(graphqlTypes.some((name) => /BotCommand|BotCursor/.test(name)), false);
  });
});

describe("Telegram commands without the supplier scheduler", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let bot;
  let review;
  const realFetch = globalThis.fetch;
  const configure = (values) => {
    for (const [key, value] of Object.entries(values)) strapi.config.set(`supplier-watch.${key}`, value);
  };

  before(async () => {
    app = await startStrapi({ name: "telegram_without_scheduler" });
    strapi = app.strapi;
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { telegramChatId: String(CHAT) } });
    await strapi.documents(SUPPLIER_UID).create({ data: { name: "Kalyanchik", baseUrl: "https://supplier.test/", enabled: true, mode: "apply" } });
    review = await strapi.db.query("api::review.review").create({
      data: {
        productOdId: 987654321,
        rating: 1,
        firstName: "Test",
        lastName: "Buyer",
        phone: "380000000000",
        dedupeKey: "987654321:380000000000",
        hidden: false,
        groupChatId: String(CHAT),
        groupMessageId: 900,
        messageText: "review",
      },
    });
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await app?.stop();
  });

  beforeEach(() => {
    bot = createBot();
    globalThis.fetch = bot.fetchImpl;
    configure({ schedulerEnabled: false, commandsEnabled: true, commandPollMs: 60 * 60 * 1000, telegramBotToken: TOKEN });
  });

  test("moderation works, and supplier commands start and change nothing", async () => {
    const now = new Date();
    const hide = update({ text: "🙈", date: now });
    hide.message.reply_to_message = { message_id: 900 };
    bot.queue(
      hide,
      update({ text: "/reviews", thread: 31, date: now }),
      update({ text: "/check", date: now }),
      update({ text: "/ban Amy", date: now }),
      update({ text: "/help", date: now })
    );
    assert.equal(await bootSupplierWatch(strapi), null, "no supplier schedule");
    await until(() => bot.sent().length === 4);
    await stopSupplierWatchScheduler(strapi);

    assert.equal((await strapi.db.query("api::review.review").findOne({ where: { id: review.id } })).hidden, true);
    const settings = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({});
    assert.equal(settings.reviewsThreadId, 31);
    assert.equal(settings.bannedBrands, null);
    const [supplier] = await strapi.db.query(SUPPLIER_UID).findMany({});
    assert.deepEqual([supplier.lastRunAt, supplier.lastRunStatus], [null, null]);
    const texts = bot.sent().map((message) => message.text);
    assert.deepEqual(texts.slice(1, 3), Array(2).fill("Моніторинг постачальників на сервері вимкнено, працюють лише команди для відгуків: /help."));
    assert.match(texts[3], /\/reviews — /);
    assert.doesNotMatch(texts[3], /\/check/);
    assert.deepEqual(bot.of("setMyCommands")[0].body.commands.map(({ command }) => command), ["reviews", "help"]);
  });

  test("with the scheduler on every command is offered", async () => {
    configure({ schedulerEnabled: true, schedulerStartDelayMs: 60 * 60 * 1000 });
    bot.queue(update({ text: "/help", date: new Date() }));
    assert.notEqual(await bootSupplierWatch(strapi), null);
    await until(() => bot.sent().length === 1);
    await stopSupplierWatchScheduler(strapi);
    assert.match(bot.sent()[0].text, /\/check — /);
    assert.equal(bot.of("setMyCommands")[0].body.commands.length, 8);
  });

  test("no request is made when polling is off, or commands are off, or there is no token", async () => {
    for (const off of [{ commandPollMs: 0 }, { commandsEnabled: false }, { telegramBotToken: "" }]) {
      configure({ commandsEnabled: true, commandPollMs: 10, telegramBotToken: TOKEN, ...off });
      await bootSupplierWatch(strapi);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await stopSupplierWatchScheduler(strapi);
      assert.deepEqual(bot.calls, [], JSON.stringify(off));
    }
  });
});
