"use strict";

const { describeMessage } = require("../order-telegram/comments");
const { findProductRoute } = require("../storefront/product-routes");
const { botTokenOf, timeoutMsOf } = require("../supplier-watch/bot-config");
const { SUPPLIER_WATCH_SETTINGS_UID } = require("../supplier-watch/content-types");
const { createTelegramClient, scrub } = require("../telegram/client");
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
      // Some database clients quote the bound values in the error message, and the message text holds the buyer's phone.
      strapi.log.error(
        `Review ${review.id} was posted to Telegram as message ${data.groupMessageId}, but the link to it was not saved ` +
          `(${error?.code ?? error?.name ?? "unknown error"}), so replies to it cannot hide it: hide it in the admin panel`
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
    strapi.log.error(`Review ${review.id} was not posted to Telegram: ${scrub(error?.message ?? error, token)}`);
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

// `commit` runs the change; it may refuse when another process already did, and then nothing else happens here.
const setReviewHidden = async (strapi, review, hidden, { by, at }, { commit = runDirectly } = {}) => {
  const { committed, value } = await commit(() =>
    strapi.db.query(REVIEW_UID).updateMany({
      where: {
        id: review.id,
        ...(hidden ? { $or: [{ hidden: false }, { hidden: { $null: true } }] } : { hidden: true }),
      },
      data: hidden
        ? { hidden: true, hiddenBy: by, hiddenAt: at }
        : { hidden: false, hiddenBy: null, hiddenAt: null },
    })
  );
  if (!committed) return "taken";
  await refreshReviewedProduct(strapi, review.productOdId, {
    reviewId: review.id,
    reason: hidden ? "a hidden review" : "a restored review",
  });
  return value.count === 0 ? "same" : "changed";
};

const editReviewMessage = async (strapi, { client, review, line, token }) => {
  if (!review.messageText) return;
  try {
    await client.call("editMessageText", {
      chat_id: review.groupChatId,
      message_id: Number(review.groupMessageId),
      text: `${review.messageText}\n\n${line}`,
      link_preview_options: NO_PREVIEW,
    });
  } catch (error) {
    strapi.log.warn(`Review ${review.id} message was not edited in Telegram: ${scrub(error?.message ?? error, token)}`);
  }
};

// Resolves false when the message is not a hide or show reply to a review message.
const handleReviewCommand = async (strapi, message, { client, isAdmin, reply, refuse, now = () => new Date(), commit }) => {
  const command = parseReviewCommand(message?.text);
  if (!command) return false;
  const review = await findReviewByMessage(strapi, message.chat?.id, message.reply_to_message?.message_id);
  if (!review) return false;
  const token = botTokenOf(strapi);
  if (!(await isAdmin(message))) {
    await refuse(message, NOT_ADMIN);
    return true;
  }
  const hidden = command === "hide";
  const change = { by: describeMessage(message, message.chat.id).authorName, at: now() };
  let outcome;
  try {
    outcome = await setReviewHidden(strapi, review, hidden, change, { commit });
  } catch (error) {
    strapi.log.error(`Review ${review.id} was not changed by message ${message.message_id}: ${scrub(error?.message ?? error, token)}`);
    await reply(message, FAILED);
    return true;
  }
  if (outcome === "taken") return true;
  try {
    await client.call("setMessageReaction", { chat_id: message.chat.id, message_id: message.message_id, reaction: THUMBS_UP });
  } catch (error) {
    strapi.log.warn(`Review command ${message.message_id} got no reaction in Telegram: ${scrub(error?.message ?? error, token)}`);
  }
  if (outcome === "changed") await editReviewMessage(strapi, { client, review, line: visibilityLine(hidden, change), token });
  return true;
};

module.exports = {
  findReviewByMessage,
  handleReviewCommand,
  parseReviewCommand,
  reviewMessageText,
  sendReviewMessage,
  setReviewHidden,
  visibilityLine,
};
