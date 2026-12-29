"use strict";

const { handleReviewCommand, parseReviewCommand } = require("../reviews/telegram");
const { createAdminCheck, setSenderExpiry } = require("../telegram/admin-check");
const { botIdOf, createTelegramClient, isTransient, scrub } = require("../telegram/client");
const { createCommandStore } = require("../telegram/command-store");
const { failureText } = require("../telegram/failure");
const { botTokenOf, groupTargetsOf, timeoutMsOf } = require("../telegram/group-settings");
const {
  COMMANDS,
  HELP_TEXT,
  MONITORING_OFF_TEXT,
  REFUSAL_TEXT,
  REVIEW_COMMANDS,
  REVIEW_HELP_TEXT,
  SUPPLIER_GONE,
  failedText,
  interruptedText,
  notStartedText,
  refusedRunText,
  reviewsTopicText,
} = require("./command-texts");
const { SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID } = require("./content-types");
const { isRunActive, isSupplierRunning } = require("./crawl");
const itemCommands = require("./item-commands");
const { createScheduler } = require("./loop");
const { shorten, splitMessages } = require("./report");
const { runAndReport } = require("./run");
const {
  NO_LAST_RUN, STATUS_TEXT, SUPPLIER_DISABLED, runningText, runFailedText, runReportText,
} = require("./run-texts");
const { DEFAULT_FAILED_RETRY_MS, failedRetryMsOf, formatKyiv, nextScheduledRunAt, runHourOf } = require("./schedule");

const DEFAULT_POLL_MS = 30 * 1000;
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
const REFUSAL_INTERVAL_MS = 5 * 60 * 1000;
// A command older than this is dropped, so a lost update offset never replays old runs.
const MAX_COMMAND_AGE_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const CLEAN_UP_EVERY_MS = 60 * 60 * 1000;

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
  "runLeaseUntil",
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
  if (isRunActive(supplier, now)) lines.push(runningText(lastAt));
  else if (!lastAt) lines.push(NO_LAST_RUN);
  else {
    const status = supplier.lastRunStatus === "running" ? "failed" : supplier.lastRunStatus;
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

const readSettings = async (strapi, { lock = false } = {}) => {
  const query = strapi.db.queryBuilder(SUPPLIER_WATCH_SETTINGS_UID)
    .select(["id", "telegramChatId", "telegramThreadId", "reviewsThreadId"]).first();
  const row = await (lock ? query.forUpdate() : query).execute();
  const { chatId, reportThreadId, reviewsThreadId } = groupTargetsOf(row);
  return { id: row?.id ?? null, chatId, threadId: reportThreadId, reviewsThreadId };
};

const sameGroup = (message, settings) =>
  String(message.chat?.id) === settings.chatId && (message.settingsId == null || message.settingsId === settings.id);

const topicOf = (message) => (message.is_topic_message === true ? message.message_thread_id ?? null : null);

const isStale = (message, now) => Number.isFinite(message.date) && now.getTime() - message.date * 1000 > MAX_COMMAND_AGE_MS;

/** The parts of a Telegram message that running a command needs. */
const storedMessage = (message, settings, botUsername) => ({
  settingsId: settings.id,
  ...(parseCommand(message.text, botUsername)?.name === "reviews" && { expectedReviewsThreadId: settings.reviewsThreadId }),
  message_id: message.message_id,
  date: message.date,
  text: message.text,
  chat: { id: message.chat.id },
  ...(message.from && { from: { id: message.from.id, first_name: message.from.first_name } }),
  ...(message.sender_chat && { sender_chat: { id: message.sender_chat.id } }),
  ...(message.is_topic_message === true && { is_topic_message: true, message_thread_id: message.message_thread_id }),
  ...(message.reply_to_message && { reply_to_message: { message_id: message.reply_to_message.message_id } }),
});

const ORDERED_COMMANDS = { reviews: "reviews", ignore: "items", unignore: "items", ban: "brands", unban: "brands" };

/** Commands with the same key change the same thing, so a later one waits until the earlier one is done. */
const orderKey = (message, botUsername) =>
  parseReviewCommand(message?.text)
    ? `review:${message.reply_to_message?.message_id}`
    : ORDERED_COMMANDS[parseCommand(message?.text, botUsername)?.name] ?? null;

// Save commands and the bot cursor together so a restart can resume unfinished work.
const createCommandPoller = ({
  strapi,
  client,
  token = "",
  now = () => new Date(),
  runAndReportImpl = runAndReport,
  runOne = (supplier, { lockWith }) => runAndReportImpl({ strapi, supplier: supplier.documentId, lockWith }),
  cooldownMs = DEFAULT_COOLDOWN_MS,
  failedRetryMs = DEFAULT_FAILED_RETRY_MS,
  supplierCommands = true,
}) => {
  const canApply = async (message) => {
    const current = await readSettings(strapi, { lock: true });
    return sameGroup(message, current) &&
      (!Object.hasOwn(message, "expectedReviewsThreadId") || message.expectedReviewsThreadId === current.reviewsThreadId);
  };
  const store = createCommandStore({ strapi, botId: botIdOf(token), now, canApply });
  const available = supplierCommands ? COMMANDS : REVIEW_COMMANDS;
  let botUsername = null;
  let registeredChat = null;
  let memoryOffset = null;
  let lastError = null;
  let cleanedUpAt = null;
  let stopped = false;
  let queue = Promise.resolve();
  const pending = new Set();
  const isAdmin = createAdminCheck({ client, now });
  const refusedUntil = new Map();
  const answered = new WeakSet();
  const inBackground = new WeakSet();
  let justReceived = new Set();

  const log = (level, message) => strapi.log?.[level]?.(`Supplier watch commands: ${scrub(message, token)}`);

  const reply = async (message, text) => {
    if (!sameGroup(message, await readSettings(strapi))) return;
    await client.sendMessage(message.chat.id, text, { threadId: topicOf(message), replyTo: message.message_id ?? null });
    answered.add(message);
  };

  const setUp = async (chatId) => {
    if (!botUsername) {
      const me = await client.call("getMe");
      botUsername = typeof me?.username === "string" ? me.username : null;
    }
    if (registeredChat === chatId) return;
    registeredChat = chatId;
    try {
      await client.call("setMyCommands", { commands: available, scope: { type: "chat_administrators", chat_id: chatId } });
    } catch (error) {
      log("warn", `the command list was not registered: ${errorMessage(error)}`);
    }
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

  const refusalReason = (supplier, { queued = false } = {}) => {
    if (supplier.enabled !== true) return SUPPLIER_DISABLED;
    if ((!queued && pending.has(supplier.documentId)) || isSupplierRunning(supplier.documentId) || isRunActive(supplier, now())) {
      return "перевірка вже триває";
    }
    const last = lastActivityAt(supplier);
    const left = last === null ? 0 : last + cooldownMs - now().getTime();
    if (left > 0) return `перевіряли щойно, наступну ручну перевірку можна запустити через ${minutesText(left)}`;
    return null;
  };

  const reportRun = async (supplier, message, settings, result) => {
    if (topicOf(message) === settings.threadId) return;
    const link = topicLink(settings.chatId, settings.threadId);
    await reply(message, runReportText(supplierName(supplier), result?.status, settings.threadId, link));
  };

  // Removing a supplier from the saved list and taking its run lock must commit together.
  const runSupplier = async (work, supplier, rest, settings) => {
    const { message } = work;
    let started = false;
    const lockWith = async (take) => {
      started = await work.startNext(rest, take);
      // A normal lock refusal sends a skipped-run report. A retired command must not send one.
      if (!started && !work.held) throw new Error("the command is no longer active");
      return started;
    };
    try {
      const { result } = await runOne(supplier, { lockWith });
      if (!started) {
        const code = result?.reason?.code;
        if (stopped || code === "run-cancelled") return "stopped";
        if (code === "dealer-sample-running") return code;
        if (!(await work.saveWaiting(rest))) return "lost";
        started = true;
      }
      await reportRun(supplier, message, settings, result);
    } catch (error) {
      if (!started && !work.held) return "lost";
      if (!started) throw error;
      log("error", `the run of ${supplier.documentId} failed: ${errorMessage(error)}`);
      try {
        await reply(message, runFailedText(supplierName(supplier)));
      } catch {}
    }
    return null;
  };

  // Suppliers waiting for a dealer sample get another turn after the others.
  const runSuppliers = async (work, suppliers, settings) => {
    const refuseRun = async (rest, text) => {
      if (!(await work.saveWaiting(rest))) return;
      await reply(work.message, text).catch((error) => log("warn", `a refused run was not answered: ${errorMessage(error)}`));
    };
    const samplesMet = new Map();
    let left = [...suppliers];
    while (left.length > 0 && !stopped) {
      const [supplier, ...others] = left;
      const { documentId } = supplier;
      const rest = others.map((other) => other.documentId);
      const current = (await loadSuppliers()).find((row) => row.documentId === documentId);
      const reason = current ? refusalReason(current, { queued: true }) : SUPPLIER_GONE;
      const held = reason === null ? await runSupplier(work, current, rest, settings) : null;
      if (held === "stopped") break;
      if (held === "dealer-sample-running") {
        const met = (samplesMet.get(documentId) ?? 0) + 1;
        samplesMet.set(documentId, met);
        if (met < MAX_ATTEMPTS) {
          if (!(await work.saveWaiting([...rest, documentId]))) return;
          left = [...others, supplier];
          continue;
        }
        await refuseRun(rest, notStartedText([supplierName(supplier)]));
      } else if (reason !== null) await refuseRun(rest, refusedRunText(supplierName(supplier), reason));
      if (!work.held) return;
      pending.delete(documentId);
      left = others;
    }
    await (work.waiting.length > 0 ? work.release() : work.finish());
  };

  const runInBackground = (work, suppliers, settings) => {
    for (const supplier of suppliers) pending.add(supplier.documentId);
    queue = queue.then(async () => {
      try {
        await runSuppliers(work, suppliers, settings);
      } catch (error) {
        log("error", `a /check was interrupted: ${errorMessage(error)}`);
        await release(work);
      } finally {
        for (const supplier of suppliers) pending.delete(supplier.documentId);
      }
    });
  };

  const check = async (work, args, settings) => {
    const { message } = work;
    const suppliers = await loadSuppliers();
    let targets;
    if (work.waiting) {
      targets = suppliers.filter((supplier) => work.waiting.includes(supplier.documentId));
      if (targets.length === 0) return;
    } else if (args) {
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
      const reason = refusalReason(supplier);
      if (reason) refused.push(`${supplierName(supplier)}: ${reason}`);
      else started.push(supplier);
    }
    const lines = [];
    if (started.length > 0) {
      lines.push(`Запустив перевірку: ${started.map(supplierName).join(", ")}. Звіт прийде в тему звітів, коли перевірка закінчиться.`);
    }
    if (refused.length > 0) lines.push(started.length > 0 ? "Не запущено:" : "Перевірку не запущено:", ...refused.map((line) => `• ${line}`));
    if (started.length > 0) {
      if (!(await work.saveWaiting(started.map((supplier) => supplier.documentId)))) return;
      inBackground.add(work);
      runInBackground(work, started, settings);
    }
    await reply(message, lines.join("\n"));
  };

  /** A /check that cannot be resumed any more: names the suppliers it had not started. */
  const reportInterrupted = async (work, textOf) => {
    const names = (await loadSuppliers()).filter((supplier) => work.waiting.includes(supplier.documentId)).map(supplierName);
    if (names.length > 0) await reply(work.message, textOf(names));
  };

  const isLastAttempt = (work) => work.attempts >= MAX_ATTEMPTS;

  /** Changes the database and answers with the lines `change` resolves with. A failure is answered on the last attempt. */
  const runChange = async (work, name, change) => {
    let lines;
    try {
      const result = await work.commit(change);
      if (!result.committed) return;
      lines = result.value;
    } catch (error) {
      if (!isLastAttempt(work)) throw error;
      log("error", `/${name} failed: ${errorMessage(error)}`);
      lines = [failedText(name)];
    }
    for (const text of splitMessages(lines)) await reply(work.message, text);
  };

  const refuse = async (work, text) => {
    if (!(await work.finish())) return;
    const { message } = work;
    const senderKey = `${message.chat.id}:${message.from?.id ?? message.sender_chat?.id}`;
    const at = now().getTime();
    const until = refusedUntil.get(senderKey);
    if (until !== undefined && at < until) return;
    setSenderExpiry(refusedUntil, senderKey, at, REFUSAL_INTERVAL_MS);
    await reply(message, text);
  };

  const bindReviews = (message) => async (reviseFollowing) => {
    const threadId = topicOf(message);
    const { count } = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).updateMany({
      where: { id: message.settingsId }, data: { reviewsThreadId: threadId },
    });
    if (count !== 1) throw new Error("the reviews topic was not saved");
    // Later commands should follow our own committed binding, even after a restart.
    if (threadId !== message.expectedReviewsThreadId) {
      await reviseFollowing((next) => {
        if (next?.settingsId !== message.settingsId || next.chat?.id !== message.chat.id) return null;
        if (next.expectedReviewsThreadId !== message.expectedReviewsThreadId) return null;
        return { ...next, expectedReviewsThreadId: threadId };
      });
    }
    return [reviewsTopicText(threadId)];
  };

  /** False for a command that may not run any more: another chat, too old, or tried too many times. */
  const mayRun = async (work, settings) => {
    const { message } = work;
    if (!sameGroup(message, settings)) return false;
    const stale = isStale(message, now());
    if (!stale && work.attempts <= MAX_ATTEMPTS) return true;
    if (work.waiting?.length > 0) await reportInterrupted(work, stale ? interruptedText : notStartedText);
    else if (!stale) log("warn", `message ${message.message_id} was dropped after ${MAX_ATTEMPTS} attempts`);
    return false;
  };

  const handle = async (work) => {
    const { message, apply, applied } = work;
    if (!message) return;
    const settings = applied ? null : await readSettings(strapi);
    // A saved change was allowed when it was made; only what follows it is left.
    if (!applied && !(await mayRun(work, settings))) return;
    const fresh = work.attempts > 1 || !justReceived.has(work.updateKey);
    const checkAdmin = (sender) => sender.sender_chat
      ? sender.sender_chat.id === sender.chat.id
      : isAdmin(sender.chat.id, sender.from?.id, fresh);
    const review = {
      client, isAdmin: checkAdmin, reply, refuse: (_, text) => refuse(work, text),
      now, apply, applied, lastAttempt: isLastAttempt(work),
    };
    if (await handleReviewCommand(strapi, message, review)) return;
    const command = parseCommand(message.text, botUsername);
    if (!command || !COMMANDS.some((entry) => entry.command === command.name)) return;
    if (!(await checkAdmin(message))) {
      await refuse(work, REFUSAL_TEXT);
      return;
    }
    if (command.name === "help") await reply(message, supplierCommands ? HELP_TEXT : REVIEW_HELP_TEXT);
    else if (command.name === "reviews") {
      message.settingsId ??= settings.id;
      if (!Object.hasOwn(message, "expectedReviewsThreadId")) message.expectedReviewsThreadId = settings.reviewsThreadId;
      await runChange(work, command.name, bindReviews(message));
    } else if (!supplierCommands) await reply(message, MONITORING_OFF_TEXT);
    else if (command.name === "status") await status(message);
    else if (command.name === "check") await check(work, command.args, settings);
    else await runChange(work, command.name, () => itemCommands[command.name](strapi, command.args));
  };

  const release = async (work) => {
    try {
      await work.release();
    } catch (error) {
      log("warn", `a command was not released and waits for its lease to end: ${errorMessage(error)}`);
    }
  };

  /** Resolves false when the command is not done yet, here or in another process. */
  const run = async (work) => {
    let again = false;
    try {
      await handle(work);
    } catch (error) {
      log("warn", `a command was not handled: ${errorMessage(error)}`);
      again = work.held && !answered.has(work.message) && work.attempts < MAX_ATTEMPTS && isTransient(error);
    }
    if (inBackground.has(work)) return true;
    if (!again) return work.finish();
    await release(work);
    return false;
  };

  const runSaved = async () => {
    const waiting = new Set();
    for (const row of await store.unfinished()) {
      if (stopped) return;
      const key = orderKey(row.message, botUsername);
      if (key !== null && waiting.has(key)) continue;
      const work = await store.claim(row);
      const done = work !== null && (await run(work));
      if (!done && key !== null) waiting.add(key);
    }
  };

  const isCommand = (message, settings) => {
    if (!message || String(message.chat?.id) !== settings.chatId || isStale(message, now())) return false;
    if (parseReviewCommand(message.text)) return Number.isSafeInteger(message.reply_to_message?.message_id);
    const command = parseCommand(message.text, botUsername);
    return command !== null && COMMANDS.some((entry) => entry.command === command.name);
  };

  const selectUpdates = async (updates, beforePoll) => {
    const current = await readSettings(strapi, { lock: true });
    const expected = current.chatId === beforePoll.chatId ? beforePoll : current;
    return updates
      .filter((update) => isCommand(update.message, current))
      .map((update) => ({ updateId: Number(update.update_id), message: storedMessage(update.message, expected, botUsername) }))
      .sort((a, b) => a.updateId - b.updateId);
  };

  const receive = async (settings) => {
    justReceived = new Set();
    const offset = Math.max(memoryOffset ?? 0, (await store.nextUpdateId()) ?? 0) || null;
    const updates = await client.call("getUpdates", { ...(offset ? { offset } : {}), timeout: 0, allowed_updates: ["message"] });
    if (!Array.isArray(updates) || updates.length === 0) return;
    const next = Math.max(...updates.map((update) => Number(update.update_id) || 0)) + 1;
    // Telegram may restart the ids lower after a week without updates, and only then answers below the offset.
    const restarted = offset !== null && next <= offset;
    try {
      const commands = await store.save(() => selectUpdates(updates, settings), { next, restarted });
      justReceived = new Set(commands.map(({ updateId }) => store.keyOf(updateId)));
    } catch (error) {
      throw new Error(`the received updates were not saved and will be read again: ${failureText(error)}`);
    }
    memoryOffset = next;
  };

  const cleanUp = async () => {
    const at = now().getTime();
    if (cleanedUpAt !== null && at - cleanedUpAt < CLEAN_UP_EVERY_MS) return;
    cleanedUpAt = at;
    try {
      await store.deleteOld();
    } catch (error) {
      log("warn", `old commands were not deleted: ${errorMessage(error)}`);
    }
  };

  const poll = async () => {
    if (stopped) return;
    try {
      await cleanUp();
      const settings = await readSettings(strapi);
      if (!settings.chatId) return;
      await setUp(settings.chatId);
      let failure = null;
      try {
        await receive(settings);
      } catch (error) {
        failure = error;
      }
      await runSaved();
      if (failure) throw failure;
      if (lastError) log("info", "polling works again");
      lastError = null;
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
    /** After a stop: lets another process continue the commands this one still holds. */
    release: () => store.releaseHeld().catch((error) => log("warn", `held commands were not released: ${errorMessage(error)}`)),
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

const startCommandPoller = (strapi, { fetchImpl = globalThis.fetch, setTimer, clearTimer, supplierCommands = true } = {}) => {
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
    supplierCommands,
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
  await entry.poller.release();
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
