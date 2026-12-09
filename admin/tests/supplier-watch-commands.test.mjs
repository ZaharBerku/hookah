import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  MAX_COMMAND_AGE_MS,
  createCommandPoller,
  parseCommand,
  startCommandPoller,
  stopCommandPoller,
} = require("../src/supplier-watch/commands.js");
const { createTelegramClient } = require("../src/supplier-watch/telegram.js");
const { SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID } = require("../src/supplier-watch/content-types.js");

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
    assert.deepEqual(registered[0].body.commands.map((entry) => entry.command), ["check", "status", "help"]);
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

    await strapi.documents(SUPPLIER_UID).create({ data: { name: "Bad hour", runHour: 24 } }).then(
      () => assert.fail("runHour 24 must be refused"),
      (error) => assert.match(String(error?.message ?? error), /runHour|23/)
    );
  });
});
