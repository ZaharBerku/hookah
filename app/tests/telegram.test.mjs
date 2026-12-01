import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const sent = [];
const connects = [];
const clients = [];
let hangOn = null;
class FakeClient {
  connected = false;
  destroyed = false;
  constructor() {
    clients.push(this);
  }
  async connect() {
    connects.push(true);
    this.connected = true;
  }
  async sendMessage(dialog, options) {
    if (options.message === hangOn) return new Promise(() => {});
    sent.push({ dialog, options });
  }
  async destroy() {
    this.destroyed = true;
  }
}
const env = {
  SESSION_TOKEN: "",
  API_ID: "1",
  API_HASH: "hash",
  CHANNEL_ID: "n-1001"
};
mocks.set("telegram", { TelegramClient: FakeClient });
mocks.set("telegram/sessions", { StringSession: class {} });
mocks.set("@/utils/config", { env });

const telegram = load(resolve(src, "lib/telegram.ts"));

test("the send allowance leaves room for a cold connection", () => {
  assert.equal(telegram.NOTIFY_TIMEOUT_MS, 8000);
});

test("every part is delivered in order over one connection", async () => {
  await telegram.sendTelegramMessages(["one", "two", "three"]);
  assert.deepEqual(
    sent.map(({ options }) => options.message),
    ["one", "two", "three"]
  );
  assert.ok(sent.every(({ options }) => options.parseMode === "md2"));
  assert.equal(connects.length, 1);
});

test("a missing channel is a configuration error, not a silent success", async () => {
  const channel = env.CHANNEL_ID;
  env.CHANNEL_ID = "";
  try {
    await assert.rejects(
      telegram.sendTelegramMessages(["lost"]),
      /CHANNEL_ID is not configured/
    );
  } finally {
    env.CHANNEL_ID = channel;
  }
  assert.ok(!sent.some(({ options }) => options.message === "lost"));
});

test("a delivery that times out sends nothing more and its client is discarded", async () => {
  hangOn = "stuck";
  const before = clients.length;
  await assert.rejects(
    telegram.sendTelegramMessages(["stuck", "after"], 20),
    /timed out/
  );
  hangOn = null;
  const timedOut = clients.at(-1);
  assert.equal(timedOut.destroyed, true);
  assert.ok(!sent.some(({ options }) => options.message === "after"));

  await telegram.sendTelegramMessages(["fresh"]);
  assert.equal(clients.length, before + 1);
  assert.notEqual(clients.at(-1), timedOut);
  assert.equal(sent.at(-1).options.message, "fresh");
});
