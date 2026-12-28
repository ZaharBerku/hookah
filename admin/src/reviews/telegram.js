"use strict";

const { findProductRoute } = require("../storefront/product-routes");
const { botTokenOf, timeoutMsOf } = require("../supplier-watch/bot-config");
const { SUPPLIER_WATCH_SETTINGS_UID } = require("../supplier-watch/content-types");
const { createTelegramClient, isTransient } = require("../telegram/client");
const { SafeError, failureText, toSafeError } = require("../telegram/failure");
const { senderOf } = require("../telegram/sender");
const { REVIEW_UID } = require("./content-types");
const { refreshReviewedProduct } = require("./rating");

const NO_TEXT = "(без тексту)";
const FOOTER = "Приховати: 🙈 у відповідь на це повідомлення. Повернути: 👁";
const NOT_ADMIN = "Приховувати відгуки можуть лише адміністратори групи.";
const FAILED = "Відгук не змінено: помилка на сервері, деталі в логах.";
const NO_PREVIEW = { is_disabled: true };
const THUMBS_UP = [{ type: "emoji", emoji: "👍" }];

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Kyiv",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const formatKyivTime = (at) => {
  const parts = Object.fromEntries(timeFormat.formatToParts(at).map((part) => [part.type, part.value]));
  return `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}`;
};

const formatPhone = (phone) => {
  const digits = String(phone ?? "");
  const match = /^(380)(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(digits);
  return match ? `+${match.slice(1).join(" ")}` : `+${digits}`;
};

const reviewMessageText = ({ review, product, link }) =>
  [
    `⭐ Новий відгук: ${review.rating} з 5`,
    `Товар: ${product.name}`,
    ...(link ? [link] : []),
    `Покупець: ${review.firstName} ${review.lastName}`,
    `Телефон: ${formatPhone(review.phone)}`,
    "",
    review.text || NO_TEXT,
    "",
    FOOTER,
  ].join("\n");

const storefrontOrigin = (strapi) => {
  try {
    const url = new URL(String(strapi.config.get("storefront.revalidateUrl", "") || "").trim());
    return ["http:", "https:"].includes(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
};

const productLink = async (strapi, compositeId) => {
  const origin = storefrontOrigin(strapi);
  if (!origin) return null;
  let route;
  try {
    route = await findProductRoute(strapi, { locale: "uk", compositeId });
  } catch {
    return null;
  }
  const path = route?.exact?.path;
  return Array.isArray(path) && path.length > 0 ? `${origin}/uk/${path.join("/")}` : null;
};

const readReviewTarget = async (strapi) => {
  const row = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ select: ["telegramChatId", "reviewsThreadId"] });
  const chatId = typeof row?.telegramChatId === "string" ? row.telegramChatId.trim() : "";
  return { chatId: chatId || null, threadId: Number.isInteger(row?.reviewsThreadId) ? row.reviewsThreadId : null };
};

const SAVE_ATTEMPTS = 2;

const saveReviewMessage = async (strapi, review, data) => {
  for (let attempt = 1; attempt <= SAVE_ATTEMPTS; attempt += 1) {
    try {
      await strapi.db.query(REVIEW_UID).update({ where: { id: review.id }, data });
      return;
    } catch (error) {
      if (attempt < SAVE_ATTEMPTS) continue;
      strapi.log.error(
        `Review ${review.id} was posted to Telegram as message ${data.groupMessageId}, but the link to it was not saved ` +
          `(${failureText(error)}), so replies to it cannot hide it: hide it in the admin panel`
      );
    }
  }
};

// Never rejects: a review is kept whether or not the group hears about it.
const sendReviewMessage = async (strapi, review, product, { fetchImpl = globalThis.fetch } = {}) => {
  const token = botTokenOf(strapi);
  let chatId;
  let text;
  let sent;
  try {
    let threadId;
    ({ chatId, threadId } = await readReviewTarget(strapi));
    if (!token || !chatId) {
      const missing = [!token && "TELEGRAM_BOT_TOKEN", !chatId && "the telegramChatId setting"].filter(Boolean).join(" and ");
      strapi.log.info(`Review ${review.id} was not posted to Telegram: ${missing} is not set`);
      return;
    }
    const client = createTelegramClient({ token, fetchImpl, timeoutMs: timeoutMsOf(strapi) });
    const link = await productLink(strapi, product.compositeId);
    text = reviewMessageText({ review, product, link });
    sent = await client.sendMessage(chatId, text, { threadId });
  } catch (error) {
    strapi.log.error(`Review ${review.id} was not posted to Telegram: ${failureText(error)}`);
    return;
  }
  await saveReviewMessage(strapi, review, { groupMessageId: sent?.message_id ?? null, groupChatId: chatId, messageText: text });
};

const parseReviewCommand = (text) => {
  const command = typeof text === "string" ? text.trim() : "";
  if (command.startsWith("🙈")) return "hide";
  if (command.startsWith("👁")) return "show";
  return null;
};

const findReviewByMessage = async (strapi, chatId, messageId) => {
  if (chatId == null || !Number.isSafeInteger(messageId) || messageId <= 0) return null;
  return (
    (await strapi.db.query(REVIEW_UID).findOne({
      where: { groupChatId: String(chatId), groupMessageId: messageId },
      select: ["id", "productOdId", "hidden", "groupChatId", "groupMessageId", "messageText"],
    })) ?? null
  );
};

const visibilityLine = (hidden, { by, at }) =>
  `${hidden ? "🙈 Приховано" : "👁 Повернуто"}: ${by ?? ""}, ${formatKyivTime(at)}`;

const runDirectly = async (change) => ({ committed: true, value: await change() });

// `apply` runs the change. Resolves null when it refused, because another process has the command.
const setReviewHidden = async (strapi, review, hidden, { by, at }, { apply = runDirectly } = {}) => {
  const { committed, value } = await apply(async () => {
    const { count } = await strapi.db.query(REVIEW_UID).updateMany({
      where: {
        id: review.id,
        ...(hidden ? { $or: [{ hidden: false }, { hidden: { $null: true } }] } : { hidden: true }),
      },
      data: {
        ...(hidden ? { hidden: true, hiddenBy: by, hiddenAt: at } : { hidden: false, hiddenBy: null, hiddenAt: null }),
        visibilityNote: visibilityLine(hidden, { by, at }),
      },
    });
    return { changed: count > 0 };
  });
  return committed ? value : null;
};

const MAX_EDITS = 5;
const NOT_MODIFIED = /message is not modified/;
const SHOWN_FIELDS = ["groupChatId", "groupMessageId", "messageText", "visibilityNote"];

/**
 * Edits the review message until it shows the decision saved last, which another process may make during an edit.
 * Rejects when a later try may still do it.
 */
const showReviewState = async (strapi, { client, review }) => {
  let shown = null;
  for (let edits = 0; ; edits += 1) {
    const current = await strapi.db.query(REVIEW_UID).findOne({ where: { id: review.id }, select: SHOWN_FIELDS });
    if (!current?.groupMessageId || !current.messageText || !current.visibilityNote || current.visibilityNote === shown) return;
    const { chatId } = await readReviewTarget(strapi);
    if (!chatId || current.groupChatId !== chatId) return;
    if (edits === MAX_EDITS) throw new SafeError(`the decision changed during each of ${MAX_EDITS} edits`);
    try {
      await client.call("editMessageText", {
        chat_id: chatId,
        message_id: Number(current.groupMessageId),
        text: `${current.messageText}\n\n${current.visibilityNote}`,
        link_preview_options: NO_PREVIEW,
      });
    } catch (error) {
      if (isTransient(error)) throw error;
      if (!NOT_MODIFIED.test(error.message)) {
        strapi.log.warn(`Review ${review.id} message was not edited in Telegram: ${failureText(error)}`);
        return;
      }
    }
    shown = current.visibilityNote;
  }
};

const EDIT_ATTEMPTS = 3;
const EDIT_RETRY_MS = 1000;
const MAX_EDIT_WAIT_MS = 30 * 1000;

/** Shows a decision made outside the chat in the message the review already has. Never rejects. */
const updateReviewMessage = async (strapi, review, { fetchImpl = globalThis.fetch } = {}) => {
  const token = botTokenOf(strapi);
  if (!token) return;
  const client = createTelegramClient({ token, fetchImpl, timeoutMs: timeoutMsOf(strapi) });
  for (let attempt = 1; attempt <= EDIT_ATTEMPTS; attempt += 1) {
    try {
      await showReviewState(strapi, { client, review });
      return;
    } catch (error) {
      const waitMs = Math.max(attempt * EDIT_RETRY_MS, (error?.retryAfter ?? 0) * 1000);
      if (attempt === EDIT_ATTEMPTS || waitMs > MAX_EDIT_WAIT_MS) {
        strapi.log.warn(`Review ${review.id} message may show an older decision: ${failureText(error)}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
};

const runReviewCommand = async (
  strapi,
  message,
  { client, isAdmin, reply, refuse, now = () => new Date(), apply, applied = null, lastAttempt = true }
) => {
  const command = parseReviewCommand(message?.text);
  if (!command) return false;
  const review = await findReviewByMessage(strapi, message.chat?.id, message.reply_to_message?.message_id);
  if (!review) return false;
  const hidden = command === "hide";
  let outcome = applied;
  if (!outcome) {
    if (!(await isAdmin(message))) {
      await refuse(message, NOT_ADMIN);
      return true;
    }
    const change = { by: senderOf(message, [message.chat.id]).name, at: now() };
    try {
      outcome = await setReviewHidden(strapi, review, hidden, change, { apply });
    } catch (error) {
      if (!lastAttempt) throw error;
      strapi.log.error(`Review ${review.id} was not changed by message ${message.message_id}: ${failureText(error)}`);
      await reply(message, FAILED);
      return true;
    }
    if (!outcome) return true;
  }
  await refreshReviewedProduct(strapi, review.productOdId, {
    reviewId: review.id,
    reason: hidden ? "a hidden review" : "a restored review",
  });
  try {
    await client.call("setMessageReaction", { chat_id: message.chat.id, message_id: message.message_id, reaction: THUMBS_UP });
  } catch (error) {
    strapi.log.warn(`Review command ${message.message_id} got no reaction in Telegram: ${failureText(error)}`);
  }
  if (outcome.changed) await showReviewState(strapi, { client, review });
  return true;
};

/**
 * Resolves false when the message is not a hide or show reply to a review message. `applied` is the outcome of the
 * change when an earlier attempt saved it: then only the rating, the reaction and the message are left. A failed
 * change is answered on the last attempt and thrown before it. The poller logs what is thrown, so it is a SafeError.
 */
const handleReviewCommand = async (strapi, message, options) => {
  try {
    return await runReviewCommand(strapi, message, options);
  } catch (error) {
    throw toSafeError(error);
  }
};

module.exports = {
  findReviewByMessage,
  handleReviewCommand,
  parseReviewCommand,
  reviewMessageText,
  sendReviewMessage,
  setReviewHidden,
  updateReviewMessage,
  visibilityLine,
};
