"use strict";

const { readPricing } = require("../customer-account/pricing-snapshot");
const { agreedMoney, readPayments } = require("../order-portal/settlement");
const { ORDER_UID } = require("../api/order/utils/order-stock");
const { AUTO_CONFIRMED } = require("../api/order/utils/order-domain");
const { orderViewOf } = require("../api/order/utils/order-item-changes");
const { staffProposalStates } = require("../order-portal/changes");
const { TelegramError } = require("../telegram/client");
const {
  claimRefresh, finishRefresh, prepareRequest, recordOrderRefresh, saveEdit, Superseded, workers,
} = require("./refresh-queue");
const { patchPostTexts } = require("./post-body");
const { readPostedOrder } = require("./post-reads");
const { claimContinuation, displayMatchesOrder, finishContinuation, releaseContinuation } = require("./posts");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { formatHeader, replaceHeader } = require("./status");
const { EMOJI_BY_STATUS, TEXT_MAX, continuationTitle, STATUS } = require("./texts");

class PostBodyError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "PostBodyError";
  }
}

const chains = new WeakMap();

const serializePerOrder = (strapi, orderId, work) => {
  let byOrder = chains.get(strapi);
  if (!byOrder) chains.set(strapi, (byOrder = new Map()));
  const key = String(orderId);
  const run = (byOrder.get(key) ?? Promise.resolve()).then(work);
  const tail = run.catch(() => {});
  byOrder.set(key, tail);
  tail.then(() => {
    if (byOrder.get(key) === tail) byOrder.delete(key);
  });
  return run;
};

const isNotModified = (error) => /message is not modified/i.test(String(error?.message ?? ""));

const isRejection = (error) => error instanceof TelegramError && error.status >= 400 && error.status < 500;

const isPermanent = (error) => isRejection(error) && ![408, 425, 429].includes(error.status);

const deliveryError = (error) => error instanceof PostBodyError ? error.cause : error;

const withHeader = (post, text, header) => (post.part === 1 ? replaceHeader(text, header) : text);

const partAt = (posts, index) => posts[index]?.part ?? posts.at(-1).part + index - posts.length + 1;

const planTexts = async (strapi, { posts, display, reference }, header, order, db) => {
  const view = await orderViewOf(strapi, order, db);
  if (order.orderStatus === STATUS.cancelled && view?.positions.some((line) => line.salePricing)) {
    view.cancelled = true;
    view.changed = true;
  }
  const bases = posts.map((post) => post.baseText ?? post.text ?? "");
  if (reference === null ||
      (reference && view?.changed && !(await displayMatchesOrder(strapi, reference, order, { view, db })))) {
    return { failure: "the displayed positions do not line up with the order items" };
  }
  let overflow = false;
  const patched = view ? patchPostTexts(bases, view, {
    display,
    continuation: (index) => continuationTitle(order.id, partAt(posts, index)),
    fits: (text, index, reserve = 0) => {
      const length = posts[index] ? withHeader(posts[index], text, header).length : text.length;
      if (length + reserve <= TEXT_MAX) return true;
      overflow = true;
      return false;
    },
  }) : bases;
  const targets = patched?.map((text, index) => posts[index] ? withHeader(posts[index], text, header) : text);
  if ((!patched && overflow) || targets?.some((text) => text.length > TEXT_MAX)) {
    return { failure: `a post text would be too long (over ${TEXT_MAX} characters)` };
  }
  if (!patched) return { failure: "the post texts do not line up with the order items" };
  return { bases, patched, targets };
};

const sendContinuation = async (strapi, client, job, part, text, retryMissing) => {
  const { channelId, orderId } = job;
  // A timeout can mean Telegram accepted the message. Its automatic forward can finish the claim.
  const claimedAt = await claimContinuation(strapi, orderId, part, text, { retryMissing });
  if (!claimedAt) {
    throw new PostBodyError(`Order ${orderId} continuation ${part} already has a delivery claim`);
  }
  let sent;
  try {
    sent = await client.call("sendMessage", {
      chat_id: channelId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  } catch (error) {
    if (isRejection(error)) {
      await releaseContinuation(strapi, orderId, part, claimedAt);
    }
    throw error;
  }
  const messageId = sent?.message_id;
  if (!Number.isSafeInteger(messageId) || messageId < 1 ||
    !(await finishContinuation(strapi, orderId, part, messageId, { claimedAt }))) {
    throw new PostBodyError(`Order ${orderId} continuation ${part} could not be recorded`);
  }
  job.continued = true;
};

const readProjection = async (strapi, orderId, trx) => {
  if (strapi.db.dialect.client === "postgres") await trx.raw("set transaction isolation level repeatable read");
  const order = await strapi.db.query(ORDER_UID).findOne({
    where: { id: orderId },
    select: ["id", "documentId", "checkoutVersion", "revision", "contentRevision", "checkedRevision", "order", "originalItems", "orderStatus",
      "statusChangedBy", "statusChangedAt", "statusCommentId", "contactMode", "cancelReason", "paid", "refund", "refundAmount", "deliveryLoss"],
  });
  if (!order) return "gone";
  if (!Object.hasOwn(EMOJI_BY_STATUS, order.orderStatus ?? "")) return "unchanged";
  const posted = await readPostedOrder(strapi, order.id);
  const { posts } = posted;
  if (posts.length === 0) return "no-post";
  const sale = order.checkoutVersion === 2 && await readPricing(strapi, order.documentId, order.contentRevision);
  const payment = sale ? agreedMoney(order, sale.quote, (await readPayments(strapi, [order])).get(order.documentId)) : order;
  if (sale && sale.quote.requiresCheck && !sale.quote.packingPending &&
      order.contentRevision !== order.checkedRevision && order.orderStatus === STATUS.confirmed) {
    payment.needsCheck = true;
  }
  const header = formatHeader({
    status: order.orderStatus,
    proposalState: (await staffProposalStates(strapi, [order])).get(order.documentId),
    noCall: Object.entries(AUTO_CONFIRMED).every(([field, value]) => order[field] === value),
    by: sale && order.statusChangedBy === "system" ? null : order.statusChangedBy,
    at: order.statusChangedAt ? new Date(order.statusChangedAt) : null,
    reason: order.cancelReason,
    payment: sale ? { ...payment, deliveryLoss: order.deliveryLoss } : payment,
  });
  const plan = await planTexts(strapi, posted, header, order, trx);
  return { posts, header, plan };
};

const refreshNow = async (strapi, client, job, { retryMissing, signal }) => {
  const { orderId, channelId } = job;
  const projection = await strapi.db.transaction(({ trx }) => readProjection(strapi, orderId, trx));
  if (typeof projection === "string") {
    job.recheck = {};
    return projection;
  }
  const { posts, header, plan } = projection;
  for (const id of Object.keys(job.recheck)) {
    if (!posts.some((post) => post.id === Number(id))) delete job.recheck[id];
  }
  let updated = false;
  let bodyFailure = plan.failure && new PostBodyError(`Order ${orderId} post bodies were not refreshed: ${plan.failure}`);
  const targets = plan.targets ?? [];
  for (let index = posts.length; index < targets.length; index++) {
    if (signal?.aborted) throw new Superseded();
    await prepareRequest(strapi, job);
    try {
      await sendContinuation(strapi, client, job, partAt(posts, index), targets[index], retryMissing);
    } catch (error) {
      bodyFailure = error instanceof PostBodyError ? error : new PostBodyError(error.message, { cause: error });
      break;
    }
    updated = true;
  }
  let editFailure;
  for (const [index, post] of posts.entries()) {
    if (bodyFailure && !post.text) {
      delete job.recheck[post.id];
      continue;
    }
    const text = bodyFailure ? withHeader(post, post.text, header) : targets[index];
    const uncertain = job.pending.has(post.id) || job.recheck[post.id] <= Date.now();
    if (!uncertain && (editFailure || text === (post.text ?? ""))) continue;
    if (bodyFailure?.cause?.retryAfter) throw bodyFailure.cause;
    if (signal?.aborted) throw new Superseded();
    await prepareRequest(strapi, job, post.id);
    try {
      await client.call("editMessageText", {
        chat_id: channelId,
        message_id: post.channelMessageId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
    } catch (error) {
      if (!isNotModified(error)) {
        if (isPermanent(error)) {
          // A rejected part must not strand another part's late correction.
          editFailure ??= error;
          continue;
        }
        job.uncertain = error instanceof TelegramError && !isRejection(error);
        throw error;
      }
    }
    const data = { text };
    if (post.part === 1) data.header = header;
    if (!bodyFailure && post.baseText === null && plan.patched[index] !== plan.bases[index]) {
      data.baseText = plan.bases[index];
    }
    await saveEdit(strapi, job, post, data);
    updated = true;
  }
  if (editFailure) throw editFailure;
  if (bodyFailure) throw bodyFailure;
  return updated ? "updated" : "unchanged";
};

const refreshFailure = (strapi, orderId, error) => {
  const body = error instanceof PostBodyError;
  if (body && !error.cause) return strapi.log.error(error.message);
  const cause = deliveryError(error);
  const reason = /message to edit not found/i.test(cause?.message) ? "message to edit not found"
    : cause instanceof TelegramError && Number.isInteger(cause.status) ? `HTTP ${cause.status}` : "delivery deferred";
  const subject = body ? "post bodies were" : "header was";
  strapi.log.error(`Order ${orderId} ${subject} not refreshed in Telegram: ${reason}`);
};

const drain = async (strapi, orderId, options) => {
  if (strapi.db.inTransaction()) throw new Error("Order posts require a committed transaction");
  const { channelId } = readOrderTelegramConfig(strapi);
  const client = orderTelegramClient(strapi);
  if (!client || channelId === null) return "off";
  for (let pass = 0; pass < 4 && !options.signal?.aborted; pass++) {
    const job = await claimRefresh(strapi, orderId, channelId, pass === 0 && options.direct);
    if (!job) return "pending";
    let outcome, failure;
    try {
      outcome = await refreshNow(strapi, client, job, options);
    } catch (error) {
      failure = error;
    }
    const cause = deliveryError(failure);
    if (await finishRefresh(strapi, job, outcome, isPermanent(cause) ? null : cause)) continue;
    if (cause instanceof Superseded) return "pending";
    if (failure) throw failure;
    return outcome === "gone" ? "no-post" : outcome;
  }
  return "pending";
};

const trackRefresh = async (strapi, run) => {
  const worker = workers.get(strapi);
  if (worker?.signal.aborted) return "pending";
  const work = run(worker?.signal);
  worker?.active.add(work);
  try {
    return await work;
  } finally {
    worker?.active.delete(work);
  }
};

const refreshOrderHeader = (strapi, orderId, { retryMissing } = {}) =>
  trackRefresh(strapi, (signal) =>
    serializePerOrder(strapi, orderId, () => drain(strapi, orderId, { direct: true, retryMissing, signal })));

const wakeOrderRefresh = async (strapi, orderId, signal) => {
  if (strapi.db.inTransaction()) throw new Error("Order posts require a committed registration");
  try {
    return await trackRefresh(strapi, (stop) => drain(strapi, orderId, {
      signal: signal && stop && signal !== stop ? AbortSignal.any([signal, stop]) : signal ?? stop,
    }));
  } catch (error) {
    refreshFailure(strapi, orderId, error);
    return "failed";
  }
};

module.exports = {
  PostBodyError, recordOrderRefresh, refreshFailure, refreshOrderHeader, wakeOrderRefresh,
};
