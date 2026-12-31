"use strict";

const { errors } = require("@strapi/utils");
const {
  BUSY_ERROR_CODES,
  ERROR_CODES,
  ORDER_UID,
  createLockWaitLimit,
} = require("./order-stock");

const { submission } = require("../../../order-portal/types");

const LOCK_KEY = 815_200_518;
const PHONE_LOCK_WAIT_MS = 2000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SUBSCRIBER_DIGITS = 9;

const LIMITS = [
  { variable: "ORDER_LIMIT_PER_HOUR", fallback: 5, windowMs: HOUR_MS },
  { variable: "ORDER_LIMIT_PER_DAY", fallback: 10, windowMs: DAY_MS },
];

const readLimits = (strapi) =>
  LIMITS.flatMap(({ variable, fallback, windowMs }) => {
    const value = process.env[variable]?.trim() || String(fallback);
    const valid = /^\d{1,6}$/.test(value);
    if (!valid) {
      strapi.log.warn(`${variable} is not a whole number, using ${fallback}`);
    }
    const max = valid ? Number(value) : fallback;
    return max > 0 ? [{ max, windowMs }] : [];
  });

const phoneKey = (phone) =>
  String(phone ?? "")
    .replace(/\D/g, "")
    .slice(-SUBSCRIBER_DIGITS);

const isStorefrontOrder = (strapi, data) =>
  Boolean(data.idempotencyKey) &&
  (submission.getStore() || strapi.requestContext.get()?.state?.route?.info?.type === "content-api");

const lockPhone = async (trx, phone) => {
  if (trx.client?.dialect !== "postgresql") return;
  const { limitLockWait, restoreTimeouts } = await createLockWaitLimit(trx);
  await limitLockWait(PHONE_LOCK_WAIT_MS);
  await trx.raw("select pg_advisory_xact_lock(?, hashtext(?))", [
    LOCK_KEY,
    phone,
  ]);
  await restoreTimeouts();
};

const findOrderTimes = async (strapi, phone, since) => {
  const recent = await strapi.db.query(ORDER_UID).findMany({
    select: ["phoneNumber", "createdAt"],
    where: {
      idempotencyKey: { $notNull: true },
      createdAt: { $gt: new Date(since) },
    },
  });
  return recent
    .filter(({ phoneNumber }) => phoneKey(phoneNumber) === phone)
    .map(({ createdAt }) => new Date(createdAt).getTime())
    .sort((a, b) => b - a);
};

/** Milliseconds until one more order fits every limit. `times` are newest first. */
const waitForSlot = (times, limits, now) =>
  Math.max(
    0,
    ...limits.map(({ max, windowMs }) =>
      times.length < max ? 0 : times[max - 1] + windowMs - now
    )
  );

/**
 * Refuses a storefront order above the limits of its phone number. Must run inside the transaction
 * that inserts the order: the phone lock is held until the commit, so parallel orders are counted.
 */
const enforceOrderLimit = async (strapi, data) => {
  if (!isStorefrontOrder(strapi, data)) return;
  const phone = phoneKey(data.phoneNumber);
  const limits = readLimits(strapi);
  if (!phone || limits.length === 0) return;

  try {
    await strapi.db.transaction(({ trx }) => lockPhone(trx, phone));
  } catch (error) {
    if (!BUSY_ERROR_CODES.has(error?.code)) throw error;
    throw new errors.ApplicationError(
      "Another order with this phone number is being saved. Try again in a moment.",
      { code: ERROR_CODES.stockBusy }
    );
  }

  // A repeat of a saved order must fail on its unique key, which the storefront answers with the same order.
  const repeated = await strapi.db
    .query(ORDER_UID)
    .count({ where: { idempotencyKey: data.idempotencyKey } });
  if (repeated > 0) return;

  const now = Date.now();
  const longest = Math.max(...limits.map(({ windowMs }) => windowMs));
  const times = await findOrderTimes(strapi, phone, now - longest);
  const waitMs = waitForSlot(times, limits, now);
  if (waitMs <= 0) {
    // Strapi stamped the order before the wait for the lock, which could put it outside the counted window.
    data.createdAt = new Date(now);
    return;
  }
  strapi.log.warn("An order was refused: its phone number is above the order limit");
  throw new errors.ApplicationError("Too many orders for this phone number", {
    code: ERROR_CODES.orderLimit,
    retryAfterSeconds: Math.ceil(waitMs / 1000),
  });
};

module.exports = { enforceOrderLimit, phoneKey, waitForSlot };
