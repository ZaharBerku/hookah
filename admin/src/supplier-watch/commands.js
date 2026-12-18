"use strict";

const { handleReviewCommand } = require("../reviews/telegram");
const { SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID } = require("./content-types");
const { isSupplierRunning } = require("./crawl");
const itemCommands = require("./item-commands");
const { createScheduler } = require("./loop");
const { shorten, splitMessages } = require("./report");
const { runAndReport } = require("./run");
const { DEFAULT_FAILED_RETRY_MS, failedRetryMsOf, formatKyiv, isRunning, nextScheduledRunAt, runHourOf } = require("./schedule");
const { botTokenOf, createTelegramClient, scrub, timeoutMsOf } = require("./telegram");

const DEFAULT_POLL_MS = 30 * 1000;
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
const ADMIN_CACHE_MS = 5 * 60 * 1000;
// A command older than this is dropped, so a lost update offset never replays old runs.
const MAX_COMMAND_AGE_MS = 10 * 60 * 1000;
const ADMIN_STATUSES = new Set(["creator", "administrator"]);

const COMMANDS = [
  { command: "check", description: "Перевірити постачальників зараз: /check або /check назва" },
  { command: "status", description: "Стан моніторингу постачальників" },
  { command: "ignore", description: "Ігнорувати товар постачальника: /ignore посилання" },
  { command: "unignore", description: "Зняти ігнор з товару: /unignore посилання" },
  { command: "ban", description: "Заборонити бренд для всіх постачальників: /ban бренд" },
  { command: "unban", description: "Прибрати бренд із заборонених: /unban бренд" },
  { command: "reviews", description: "Надсилати нові відгуки в цю тему" },
  { command: "help", description: "Список команд" },
];

const HELP_TEXT = [
  "Команди моніторингу постачальників (лише для адміністраторів групи):",
  "/check — перевірити зараз усіх увімкнених постачальників, кожного в його режимі",
  "/check назва — перевірити одного постачальника",
  "/status — стан кожного постачальника і наступна нічна перевірка",
  "/ignore посилання — ігнорувати товар постачальника: він не потрапить у магазин як новий і не впливатиме на ціну й наявність наших товарів",
  "/unignore посилання — зняти ручний ігнор з товару",
  "/ban бренд — заборонити бренд (кілька — через кому) для всіх постачальників з наступної перевірки",
  "/unban бренд — прибрати бренд із заборонених",
  "/reviews — надсилати нові відгуки покупців у тему, де написано команду",
  "/help — цей список",
  "",
  "Ручна перевірка не зсуває нічний розклад. Звіт приходить у тему звітів.",
  "Публікацію наших товарів ці команди не змінюють.",
].join("\n");

const REFUSAL_TEXT = "Ця команда лише для адміністраторів групи.";

const STATUS_TEXT = {
  running: "триває",
  ok: "успішно",
  partial: "частково",
  failed: "помилка",
  blocked: "спрацював запобіжник",
  skipped: "пропущено",
};

const MODE_TEXT = { apply: "застосування змін", report: "лише звіт" };

const SUPPLIER_FIELDS = [
  "id",
  "documentId",
  "name",
  "enabled",
  "mode",
  "intervalDays",
  "runHour",
  "lastRunAt",
  "lastRunStatus",
  "lastRunSummary",
  "lastScheduledRunAt",
  "lastScheduledRunStatus",
];

const errorMessage = (error) => String(error?.message ?? error);

const normalize = (value) => String(value ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("uk");

const parseCommand = (text, botUsername) => {
  const match = /^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(String(text ?? "").trim());
  if (!match) return null;
  if (match[2] && (!botUsername || match[2].toLowerCase() !== botUsername.toLowerCase())) return null;
  return { name: match[1].toLowerCase(), args: (match[3] ?? "").trim() };
};

const supplierName = (supplier) => supplier.name || supplier.documentId;

const minutesText = (ms) => `${Math.max(1, Math.ceil(ms / 60000))} хв`;

const lastActivityAt = (supplier) => {
  const times = [supplier.lastRunAt, supplier.lastRunSummary?.finishedAt]
    .map((value) => (value ? new Date(value).getTime() : NaN))
    .filter(Number.isFinite);
  return times.length > 0 ? Math.max(...times) : null;
};

const countsText = (summary) => {
  if (!summary || typeof summary !== "object") return null;
  const watches = Array.isArray(summary.watches) ? summary.watches : [];
  const sum = (key) => watches.reduce((total, watch) => total + (Number(watch?.[key]) || 0), 0);
  const changed = Number(summary.changedProducts) || 0;
  const parts = [
    summary.mode === "apply" ? `змінено товарів ${Number(summary.written) || 0} з ${changed}` : `змінилось би товарів ${changed}`,
    `у лістингах ${sum("listed")}`,
    `нових ${sum("new")}`,
    `зникло ${sum("gone")}`,
  ];
  if (Number(summary.warnings) > 0) parts.push(`попереджень ${summary.warnings}`);
  if (Number(summary.ownStockProducts) > 0) parts.push(`на нашому складі ${summary.ownStockProducts}, не перевіряються`);
  if (Number(summary.ruleProducts) > 0) parts.push(`з власним правилом ціни ${summary.ruleProducts}`);
  return parts.join(", ");
};

const statusMessage = (supplier, now, { failedRetryMs }) => {
  const lines = [supplierName(supplier)];
  const mode = supplier.mode === "apply" ? "apply" : "report";
  lines.push(`Увімкнено: ${supplier.enabled === true ? "так" : "ні"}; режим: ${MODE_TEXT[mode]} (${mode})`);
  const lastAt = formatKyiv(supplier.lastRunAt);
  if (!lastAt) lines.push("Останній обхід: ще не було");
  else if (isRunning(supplier, now)) lines.push(`Останній обхід: триває, почався ${lastAt}`);
  else {
    const status = supplier.lastRunStatus;
    lines.push(`Останній обхід: ${lastAt}, ${STATUS_TEXT[status] ?? status ?? "стан невідомий"}`);
    const counts = countsText(supplier.lastRunSummary);
    if (counts) lines.push(counts[0].toUpperCase() + counts.slice(1));
  }
  const hour = String(runHourOf(supplier)).padStart(2, "0");
  const days = Number(supplier.intervalDays) >= 1 ? Number(supplier.intervalDays) : 7;
  if (supplier.enabled !== true) lines.push(`Розклад: о ${hour}:00 раз на ${days} дн.; вимкнено, не запускається`);
  else {
    const next = formatKyiv(nextScheduledRunAt(supplier, now, { failedRetryMs }));
    lines.push(`Розклад: о ${hour}:00 за Києвом раз на ${days} дн.; наступна нічна перевірка ${next ?? "невідомо"}`);
  }
  return lines.join("\n");
};

// t.me/c links work only for supergroups, whose ids start with -100.
const topicLink = (chatId, threadId) => {
  const match = /^-100(\d+)$/.exec(String(chatId));
  return match && threadId != null ? `https://t.me/c/${match[1]}/${threadId}` : null;
};

const readSettings = async (strapi) => {
  const row = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({
    select: ["id", "telegramChatId", "telegramThreadId", "reviewsThreadId", "telegramUpdateOffset"],
  });
  const chatId = typeof row?.telegramChatId === "string" ? row.telegramChatId.trim() : "";
  const offset = Number(row?.telegramUpdateOffset);
  return {
    id: row?.id ?? null,
    chatId: chatId || null,
    threadId: Number.isInteger(row?.telegramThreadId) ? row.telegramThreadId : null,
    reviewsThreadId: Number.isInteger(row?.reviewsThreadId) ? row.reviewsThreadId : null,
    offset: Number.isSafeInteger(offset) && offset > 0 ? offset : null,
  };
};

const saveOffset = async (strapi, settingsId, offset) => {
  if (settingsId == null) return;
  await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).update({ where: { id: settingsId }, data: { telegramUpdateOffset: offset } });
};

// Offsets are saved before the commands run, so a crash never repeats a run.
const createCommandPoller = ({
  strapi,
  client,
  token = "",
  now = () => new Date(),
  runAndReportImpl = runAndReport,
  runOne = (supplier) => runAndReportImpl({ strapi, supplier: supplier.documentId }),
  cooldownMs = DEFAULT_COOLDOWN_MS,
  failedRetryMs = DEFAULT_FAILED_RETRY_MS,
}) => {
  let botUsername = null;
  let registeredChat = null;
  let memoryOffset = null;
  let lastError = null;
  let stopped = false;
  let queue = Promise.resolve();
  const pending = new Set();
  const admins = new Map();
  const refusedAt = new Map();

  const log = (level, message) => strapi.log?.[level]?.(`Supplier watch commands: ${scrub(message, token)}`);

  const reply = (message, text) =>
    client.sendMessage(message.chat.id, text, {
      threadId: message.is_topic_message === true ? message.message_thread_id ?? null : null,
      replyTo: message.message_id ?? null,
    });

  const setUp = async (chatId) => {
    if (!botUsername) {
      const me = await client.call("getMe");
      botUsername = typeof me?.username === "string" ? me.username : null;
    }
    if (registeredChat === chatId) return;
    registeredChat = chatId;
    try {
      await client.call("setMyCommands", { commands: COMMANDS, scope: { type: "chat_administrators", chat_id: chatId } });
    } catch (error) {
      log("warn", `the command list was not registered: ${errorMessage(error)}`);
    }
  };

  const isAdmin = async (message) => {
    if (message.sender_chat) return message.sender_chat.id === message.chat.id;
    const userId = message.from?.id;
    if (userId == null) return false;
    const key = `${message.chat.id}:${userId}`;
    const cached = admins.get(key);
    if (cached && now().getTime() - cached.at < ADMIN_CACHE_MS) return cached.admin;
    const member = await client.call("getChatMember", { chat_id: message.chat.id, user_id: userId });
    const admin = ADMIN_STATUSES.has(member?.status);
    admins.set(key, { admin, at: now().getTime() });
    return admin;
  };

  const loadSuppliers = () => strapi.db.query(SUPPLIER_UID).findMany({ select: SUPPLIER_FIELDS, orderBy: { id: "asc" } });

  const status = async (message) => {
    const suppliers = await loadSuppliers();
    if (suppliers.length === 0) {
      await reply(message, "Постачальників ще немає.");
      return;
    }
    for (const supplier of suppliers) await reply(message, statusMessage(supplier, now(), { failedRetryMs }));
  };

  const busyReason = (supplier) => {
    if (pending.has(supplier.documentId) || isSupplierRunning(supplier.documentId) || isRunning(supplier, now())) {
      return "перевірка вже триває";
    }
    const last = lastActivityAt(supplier);
    const left = last === null ? 0 : last + cooldownMs - now().getTime();
    if (left > 0) return `перевіряли щойно, наступну ручну перевірку можна запустити через ${minutesText(left)}`;
    return null;
  };

  const runInBackground = (suppliers, message, settings) => {
    const commandThread = message.is_topic_message === true ? message.message_thread_id ?? null : null;
    const elsewhere = commandThread !== settings.threadId;
    const link = topicLink(settings.chatId, settings.threadId);
    for (const supplier of suppliers) pending.add(supplier.documentId);
    queue = queue.then(async () => {
      for (const supplier of suppliers) {
        try {
          if (stopped) continue;
          const { result } = await runOne(supplier);
          if (elsewhere) {
            const where = settings.threadId == null ? "у загальній темі" : `у темі звітів${link ? `: ${link}` : ""}`;
            const outcome = STATUS_TEXT[result?.status] ?? result?.status ?? "невідомо";
            await reply(message, `Готово: ${supplierName(supplier)} — ${outcome}. Звіт ${where}.`);
          }
        } catch (error) {
          log("error", `the run of ${supplier.documentId} failed: ${errorMessage(error)}`);
          try {
            await reply(message, `Перевірка ${supplierName(supplier)} не вдалася, деталі в логах сервера.`);
          } catch {}
        } finally {
          pending.delete(supplier.documentId);
        }
      }
    });
  };

  const check = async (message, args, settings) => {
    const suppliers = await loadSuppliers();
    let targets;
    if (args) {
      const wanted = normalize(args);
      const match = suppliers.find((supplier) => normalize(supplier.name) === wanted);
      if (!match) {
        const known = suppliers.map(supplierName).join(", ") || "немає жодного";
        await reply(message, `Не знайшов постачальника «${shorten(args)}». Є: ${known}.`);
        return;
      }
      if (match.enabled !== true) {
        await reply(message, `${supplierName(match)} вимкнено, перевірку не запущено.`);
        return;
      }
      targets = [match];
    } else {
      targets = suppliers.filter((supplier) => supplier.enabled === true);
      if (targets.length === 0) {
        await reply(message, "Немає увімкнених постачальників.");
        return;
      }
    }
    const started = [];
    const refused = [];
    for (const supplier of targets) {
      const reason = busyReason(supplier);
      if (reason) refused.push(`${supplierName(supplier)}: ${reason}`);
      else started.push(supplier);
    }
    const lines = [];
    if (started.length > 0) {
      lines.push(`Запустив перевірку: ${started.map(supplierName).join(", ")}. Звіт прийде в тему звітів, коли перевірка закінчиться.`);
    }
    if (refused.length > 0) lines.push(started.length > 0 ? "Не запущено:" : "Перевірку не запущено:", ...refused.map((line) => `• ${line}`));
    if (started.length > 0) runInBackground(started, message, settings);
    await reply(message, lines.join("\n"));
  };

  const runItemCommand = async (message, command) => {
    let lines;
    try {
      lines = await itemCommands[command.name](strapi, command.args);
    } catch (error) {
      log("error", `/${command.name} failed: ${errorMessage(error)}`);
      lines = [`Не вдалося виконати /${command.name}, деталі в логах сервера.`];
    }
    for (const text of splitMessages(lines)) await reply(message, text);
  };

  const refuse = async (message, text) => {
    const senderKey = `${message.chat.id}:${message.from?.id ?? message.sender_chat?.id}`;
    const last = refusedAt.get(senderKey);
    if (last !== undefined && now().getTime() - last < ADMIN_CACHE_MS) return;
    refusedAt.set(senderKey, now().getTime());
    await reply(message, text);
  };

  const bindReviews = async (message, settings) => {
    const threadId = message.is_topic_message === true ? message.message_thread_id ?? null : null;
    await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).update({ where: { id: settings.id }, data: { reviewsThreadId: threadId } });
    await reply(message, `Готово: нові відгуки приходитимуть у ${threadId === null ? "загальну тему" : "цю тему"}.`);
  };

  const handle = async (message, settings) => {
    if (!message || String(message.chat?.id) !== settings.chatId) return;
    if (Number.isFinite(message.date) && now().getTime() - message.date * 1000 > MAX_COMMAND_AGE_MS) return;
    const review = { client, chatId: settings.chatId, isAdmin, reply, refuse, now };
    if (await handleReviewCommand(strapi, message, review)) return;
    const command = parseCommand(message.text, botUsername);
    if (!command || !COMMANDS.some((entry) => entry.command === command.name)) return;
    if (!(await isAdmin(message))) {
      await refuse(message, REFUSAL_TEXT);
      return;
    }
    if (command.name === "help") await reply(message, HELP_TEXT);
    else if (command.name === "reviews") await bindReviews(message, settings);
    else if (command.name === "status") await status(message);
    else if (command.name === "check") await check(message, command.args, settings);
    else await runItemCommand(message, command);
  };

  const poll = async () => {
    if (stopped) return;
    try {
      const settings = await readSettings(strapi);
      if (!settings.chatId) return;
      await setUp(settings.chatId);
      const offset = Math.max(memoryOffset ?? 0, settings.offset ?? 0) || null;
      const updates = await client.call("getUpdates", { ...(offset ? { offset } : {}), timeout: 0, allowed_updates: ["message"] });
      if (lastError) log("info", "polling works again");
      lastError = null;
      if (!Array.isArray(updates) || updates.length === 0) return;
      memoryOffset = Math.max(...updates.map((update) => Number(update.update_id) || 0)) + 1;
      try {
        await saveOffset(strapi, settings.id, memoryOffset);
      } catch (error) {
        log("error", `the update offset was not saved: ${errorMessage(error)}`);
      }
      for (const update of updates) {
        if (stopped) break;
        try {
          await handle(update.message, settings);
        } catch (error) {
          log("warn", `a command was not handled: ${errorMessage(error)}`);
        }
      }
    } catch (error) {
      const text = errorMessage(error);
      if (text !== lastError) log("warn", `polling failed: ${text}`);
      lastError = text;
    }
  };

  return {
    poll,
    stop() {
      stopped = true;
    },
    idle: () => queue,
    get pending() {
      return new Set(pending);
    },
  };
};

const pollers = new WeakMap();

const pollMsOf = (strapi) => {
  const value = Number(strapi.config.get("supplier-watch.commandPollMs", DEFAULT_POLL_MS));
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_POLL_MS;
};

const cooldownMsOf = (strapi) => {
  const value = Number(strapi.config.get("supplier-watch.commandCooldownMs", DEFAULT_COOLDOWN_MS));
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_COOLDOWN_MS;
};

const startCommandPoller = (strapi, { fetchImpl = globalThis.fetch, setTimer, clearTimer } = {}) => {
  const previous = pollers.get(strapi);
  if (previous) {
    previous.poller.stop();
    previous.loop.stop();
    pollers.delete(strapi);
  }
  const token = botTokenOf(strapi);
  const pollMs = pollMsOf(strapi);
  if (!token || pollMs === 0) return null;
  const poller = createCommandPoller({
    strapi,
    token,
    client: createTelegramClient({ token, fetchImpl, timeoutMs: timeoutMsOf(strapi) }),
    cooldownMs: cooldownMsOf(strapi),
    failedRetryMs: failedRetryMsOf(strapi),
  });
  const loop = createScheduler({
    tick: poller.poll,
    tickMs: pollMs,
    startDelayMs: 0,
    label: "Supplier watch command poll",
    log: (message) => strapi.log.error(scrub(message, token)),
    ...(setTimer ? { setTimer } : {}),
    ...(clearTimer ? { clearTimer } : {}),
  });
  pollers.set(strapi, { poller, loop });
  loop.start();
  return { poller, loop };
};

const stopCommandPoller = async (strapi) => {
  const entry = pollers.get(strapi);
  if (!entry) return;
  pollers.delete(strapi);
  entry.poller.stop();
  entry.loop.stop();
  await entry.loop.idle();
};

module.exports = {
  COMMANDS,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_POLL_MS,
  MAX_COMMAND_AGE_MS,
  createCommandPoller,
  parseCommand,
  startCommandPoller,
  statusMessage,
  stopCommandPoller,
};
