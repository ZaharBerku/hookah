import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createTelegramClient, isTransient } = require("../src/telegram/client.js");
const { SafeError, failureText, toSafeError } = require("../src/telegram/failure.js");

const TOKEN = "777000:bot-token";
const QUOTED = `Іван Петренко 380960001385 bot${TOKEN}`;

const failureOf = async (fetchImpl) => {
  try {
    await createTelegramClient({ token: TOKEN, fetchImpl }).call("editMessageText");
  } catch (error) {
    return error;
  }
  throw new Error("the call did not fail");
};

const answered = (status, parameters) => async () => ({
  ok: false,
  status,
  json: async () => ({ ok: false, description: QUOTED, parameters }),
});

const failed = (properties) => Object.assign(new Error(QUOTED), properties);

for (const [label, make, text, transient] of [
  ["a refusal", () => failureOf(answered(400)), "Telegram answered HTTP 400", false],
  ["an outage", () => failureOf(answered(502)), "Telegram answered HTTP 502", true],
  ["a limit", () => failureOf(answered(429, { retry_after: 77 })), "Telegram answered HTTP 429, retry after 77 s", true],
  ["a wait that is not a number", () => failureOf(answered(429, { retry_after: QUOTED })), "Telegram answered HTTP 429", true],
  ["a status that is not a number", () => failureOf(answered(QUOTED)), "Telegram did not answer", true],
  ["a timeout", () => failureOf(async () => Promise.reject(failed({ name: "TimeoutError" }))), "Telegram request timed out", true],
  ["a lost connection", () => failureOf(async () => Promise.reject(failed())), "Telegram is unreachable", true],
  ["a PostgreSQL error", () => failed({ code: "23505" }), "server error (23505)", true],
  ["an SQLite error", () => failed({ code: "SQLITE_BUSY" }), "server error (SQLITE_BUSY)", true],
  ["a database that is down", () => failed({ code: "ECONNREFUSED" }), "server error (ECONNREFUSED)", true],
  ["a full connection pool", () => failed({ name: "KnexTimeoutError" }), "server error (KnexTimeoutError)", true],
  ["a code with a phone", () => failed({ code: "380960001385" }), "server error (Error)", true],
  ["a code and a name with free text", () => failed({ code: QUOTED, name: QUOTED }), "server error", true],
  ["a thrown text", () => QUOTED, "server error", true],
  ["nothing", () => undefined, "server error", true],
]) {
  test(`${label} is named without what it quotes`, async () => {
    const error = await make();
    assert.equal(failureText(error), text);
    const safe = toSafeError(error);
    assert.ok(safe instanceof SafeError);
    assert.equal(safe.message, text);
    assert.equal(failureText(safe), text);
    assert.ok(!String(safe.stack).includes("Петренко"));
    assert.equal(safe.cause, undefined);
    assert.equal(isTransient(safe), transient);
    assert.equal(isTransient(error), transient);
    assert.equal(safe.retryAfter, error?.retryAfter);
  });
}
