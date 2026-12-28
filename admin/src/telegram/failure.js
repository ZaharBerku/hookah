"use strict";

const { TIMED_OUT, TelegramError, UNREACHABLE } = require("./client");

const NO_ANSWER = new Set([TIMED_OUT, UNREACHABLE]);
const ERROR_CODE = /^(?:[0-9A-Z]{5}|E[A-Z]{3,20}|SQLITE_[A-Z_]{2,40})$/;
const ERROR_NAME = /^[A-Za-z]{0,40}Error$/;

/** An error whose message holds no text from outside, so it may be logged as it is. */
class SafeError extends Error {
  constructor(message, { status = null, retryAfter } = {}) {
    super(message);
    this.name = "SafeError";
    this.status = status;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}

const statusOf = (error) => (Number.isInteger(error?.status) && error.status >= 100 && error.status < 600 ? error.status : null);

const retryAfterOf = (error) => (Number.isSafeInteger(error?.retryAfter) && error.retryAfter > 0 ? error.retryAfter : undefined);

const telegramFailure = (error) => {
  const status = statusOf(error);
  const retryAfter = retryAfterOf(error);
  if (status === null) return NO_ANSWER.has(error.message) ? error.message : "Telegram did not answer";
  return `Telegram answered HTTP ${status}${retryAfter ? `, retry after ${retryAfter} s` : ""}`;
};

/** Names a failure for the log. Telegram and the database may quote what they were sent, so their text is left out. */
const failureText = (error) => {
  if (error instanceof SafeError) return error.message;
  if (error instanceof TelegramError) return telegramFailure(error);
  const detail = ERROR_CODE.test(error?.code) ? error.code : ERROR_NAME.test(error?.name) ? error.name : null;
  return detail ? `server error (${detail})` : "server error";
};

/** The same failure for a caller that logs the message and decides by the status whether to try again. */
const toSafeError = (error) =>
  error instanceof SafeError ? error : new SafeError(failureText(error), { status: statusOf(error), retryAfter: retryAfterOf(error) });

module.exports = { SafeError, failureText, toSafeError };
