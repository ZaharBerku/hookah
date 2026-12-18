"use strict";

const { orderTelegramClient, readOrderTelegramConfig } = require("../order-telegram/settings");
const { notifyStorefront } = require("../storefront/refresh");
const { findProductRoute } = require("../storefront/product-routes");
const { scrub } = require("../supplier-watch/telegram");
const { REVIEW_UID } = require("./content-types");
const { recalculateProductRating } = require("./rating");

const PRODUCT_UID = "api::product.product";
const NO_TEXT = "(без тексту)";
const FOOTER = "Приховати: 🙈 у відповідь на це повідомлення. Повернути: 👁";
const NO_PREVIEW = { is_disabled: true };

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

// Never rejects: a review is kept whether or not the group hears about it.
const sendReviewMessage = async (strapi, review, product) => {
  const config = readOrderTelegramConfig(strapi);
  try {
    if (!config.ready) return;
    const client = orderTelegramClient(strapi);
    if (!client) return;
    const link = await productLink(strapi, product.compositeId);
    const text = reviewMessageText({ review, product, link });
    const sent = await client.call("sendMessage", {
      chat_id: config.groupId,
      text,
      link_preview_options: NO_PREVIEW,
    });
    await strapi.db.query(REVIEW_UID).update({
      where: { id: review.id },
      data: { groupMessageId: sent?.message_id ?? null, messageText: text },
    });
  } catch (error) {
    strapi.log.error(
      `Review ${review.id} was not posted to Telegram: ${scrub(error?.message ?? error, config.botToken)}`
    );
  }
};

const parseReviewCommand = (text) => {
  const command = typeof text === "string" ? text.trim() : "";
  if (command.startsWith("🙈")) return "hide";
  if (command.startsWith("👁")) return "show";
  return null;
};

const findReviewByMessage = async (strapi, messageId) => {
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return null;
  return (
    (await strapi.db.query(REVIEW_UID).findOne({
      where: { groupMessageId: messageId },
      select: ["id", "productOdId", "hidden", "groupMessageId", "messageText"],
    })) ?? null
  );
};

const visibilityLine = (hidden, { by, at }) =>
  `${hidden ? "🙈 Приховано" : "👁 Повернуто"}: ${by ?? ""}, ${formatKyivTime(at)}`;

const setReviewHidden = async (strapi, review, hidden, { by, at }) => {
  const { count } = await strapi.db.query(REVIEW_UID).updateMany({
    where: {
      id: review.id,
      ...(hidden ? { $or: [{ hidden: false }, { hidden: { $null: true } }] } : { hidden: true }),
    },
    data: hidden
      ? { hidden: true, hiddenBy: by, hiddenAt: at }
      : { hidden: false, hiddenBy: null, hiddenAt: null },
  });
  if (count === 0) return "same";

  const { productOdId } = review;
  try {
    await recalculateProductRating(strapi, productOdId);
  } catch (error) {
    strapi.log.error(`Review ${review.id}: the rating recalculation failed: ${error?.message ?? error}`);
  }
  try {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      where: { odId: productOdId },
      select: ["odId", "compositeId"],
    });
    const products = new Map(rows.map(({ odId, compositeId }) => [compositeId, { odId, compositeId }]));
    notifyStorefront(strapi, {
      products: [...products.values()],
      reason: hidden ? "a hidden review" : "a restored review",
    });
  } catch (error) {
    strapi.log.error(`Review ${review.id}: the storefront refresh failed: ${error?.message ?? error}`);
  }
  return "changed";
};

module.exports = {
  findReviewByMessage,
  parseReviewCommand,
  reviewMessageText,
  sendReviewMessage,
  setReviewHidden,
  visibilityLine,
};
