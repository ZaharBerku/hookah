"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { staffProposalStates } = require("../order-portal/changes");
const { PROBLEM_PRIORITY, readTrackingProgress } = require("../order-tracking/progress");
const { ACTIVE_LIST, EMOJI_BY_STATUS, STATUS, TEXT_MAX, proposalLabel } = require("./texts");
const { readOrderTelegramConfig } = require("./settings");

const PAGE_SIZE = 25;
const NAVIGATION_RESERVE = 640;

const loadActiveOrders = async (strapi, now) => {
  const { channelId } = readOrderTelegramConfig(strapi);
  const orders = [];
  let last = 0;
  for (;;) {
    const batch = await strapi.db.query(ORDER_UID).findMany({
      where: {
        id: { $gt: last },
        $or: [
          { orderStatus: { $notIn: [STATUS.done, STATUS.cancelled] } },
          { orderStatus: { $null: true } },
        ],
      },
      select: ["id", "documentId", "checkoutVersion", "revision", "orderStatus"],
      populate: {
        posts: {
          select: ["channelId", "channelMessageId"],
          where: { part: 1, channelMessageId: { $notNull: true } },
          orderBy: { channelMessageId: "asc" },
        },
      },
      orderBy: { id: "asc" },
      limit: 200,
    });
    if (!batch.length) return orders;
    const progress = await readTrackingProgress(strapi, batch.map(({ id }) => id), now);
    const states = await staffProposalStates(strapi, batch);
    for (const { id, documentId, orderStatus, posts } of batch) {
      if (!progress.has(id) || posts.some((post) => post.channelId != null && Number(post.channelId) !== channelId)) continue;
      const proposalState = states.get(documentId);
      orders.push({ id, orderStatus, messageId: Number(posts[0]?.channelMessageId), ...progress.get(id), ...(proposalState && { proposalState }) });
    }
    last = batch.at(-1).id;
  }
};

const priority = ({ problem }) => problem ? PROBLEM_PRIORITY.indexOf(problem) : PROBLEM_PRIORITY.length;

const navigationTargets = (page, count) => {
  const targets = page === 0 ? [0, 1, count - 1] : [0, page - 1, page, page + 1];
  return [...new Set(targets)].filter((index) => index < count);
};

const buildActivePages = (channelId, orders) => {
  const base = "https://t.me/c/" + String(channelId).slice(4) + "/";
  const link = (id, label) => `<a href="${base}${id}">${label}</a>`;
  const bodies = [""];
  let size = 0;
  for (const order of orders.toSorted((a, b) => priority(a) - priority(b) || a.id - b.id)) {
    const { id, messageId, orderStatus, delivered, total, problem, registered } = order;
    const number = "№" + id;
    const post = Number.isSafeInteger(messageId) && messageId > 0 ? link(messageId, number) : number + " · " + ACTIVE_LIST.noPost;
    const status = Object.hasOwn(EMOJI_BY_STATUS, orderStatus) ? orderStatus : null;
    const progress = total ? ACTIVE_LIST.delivered(delivered, total) : ACTIVE_LIST.noTracking;
    const warnings = [];
    const registeredCount = ` ${registered}/${total}`;
    const explained = (problem === "slots" && order.replacement) ||
      (problem === "mismatch" && !order.identity && (order.address || order.checking || order.mismatchSlots));
    if (problem && !explained) warnings.push(ACTIVE_LIST.problems[problem] + (problem === "slots" ? registeredCount : ""));
    if (order.identity && problem !== "mismatch") warnings.push(ACTIVE_LIST.problems.mismatch);
    if (order.mismatchSlots) warnings.push(ACTIVE_LIST.mismatch(order.mismatchSlots));
    if (order.address) warnings.push(ACTIVE_LIST.address(order.address));
    if (order.checking) warnings.push(ACTIVE_LIST.checking(order.checking));
    if (order.replacement) warnings.push(ACTIVE_LIST.replacement(order.replacement) + registeredCount);
    const warning = warnings.length ? "⚠️ " + warnings.join(" · ") : null;
    const line = "\n" + [post, status, proposalLabel(order.proposalState), progress, warning].filter(Boolean).join(" · ");
    if (size === PAGE_SIZE || bodies.at(-1).length + line.length > TEXT_MAX - NAVIGATION_RESERVE) {
      bodies.push("");
      size = 0;
    }
    bodies[bodies.length - 1] += line;
    size++;
  }
  const count = bodies.length;
  return bodies.map((body, page) => (ids) => {
    if (count === 1) return ACTIVE_LIST.title(orders.length) + body;
    const title = page === 0 ? `${ACTIVE_LIST.title(orders.length)} · 1/${count}` : ACTIVE_LIST.pageTitle(page + 1);
    const navigation = [];
    for (const index of navigationTargets(page, count)) {
      navigation.push(index === page ? `[${index + 1}]` : link(ids[index], index + 1));
    }
    return `${title}\n${body}\n\n${navigation.join("   ")}`;
  });
};

module.exports = { buildActivePages, loadActiveOrders, navigationTargets };
