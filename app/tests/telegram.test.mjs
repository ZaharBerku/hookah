import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const sent = [];
const connects = [];
const clients = [];
let hangOn = null;
let slowOn = null;
let connectGate = null;
class FakeClient {
  connected = false;
  destroyed = false;
  constructor() {
    clients.push(this);
  }
  async connect() {
    connects.push(true);
    if (connectGate) await connectGate;
    this.connected = true;
  }
  async sendMessage(dialog, options) {
    if (options.message === hangOn) return new Promise(() => {});
    if (options.message === slowOn) {
      await new Promise((done) => setTimeout(done, 60));
    }
    if (this.destroyed) throw new Error("disconnected");
    sent.push({ dialog, options });
  }
  async destroy() {
    this.destroyed = true;
    this.connected = false;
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
  await assert.rejects(
    telegram.sendTelegramMessages(["stuck", "after"], 20),
    /timed out/
  );
  hangOn = null;
  const timedOut = clients.at(-1);
  assert.equal(timedOut.destroyed, true);
  assert.ok(!sent.some(({ options }) => options.message === "after"));

  const before = clients.length;
  await telegram.sendTelegramMessages(["fresh"]);
  assert.equal(clients.length, before + 1);
  assert.notEqual(clients.at(-1), timedOut);
  assert.equal(sent.at(-1).options.message, "fresh");
});

test("a timeout does not disconnect a delivery still running on the same client", async () => {
  await telegram.sendTelegramMessages(["warm up"]);
  const shared = clients.at(-1);
  hangOn = "stuck";
  slowOn = "slow";
  try {
    const slow = telegram.sendTelegramMessages(["slow"], 1000);
    await assert.rejects(
      telegram.sendTelegramMessages(["stuck"], 20),
      /timed out/
    );
    assert.equal(shared.destroyed, false);
    await slow;
  } finally {
    hangOn = null;
    slowOn = null;
  }
  assert.equal(sent.at(-1).options.message, "slow");
  assert.equal(shared.destroyed, true);
  await telegram.sendTelegramMessages(["next"]);
  assert.notEqual(clients.at(-1), shared);
});

test("a connection that completes after its timeout is closed again", async () => {
  for (const client of clients) client.connected = false;
  let openConnection;
  connectGate = new Promise((done) => (openConnection = done));
  try {
    await assert.rejects(
      telegram.sendTelegramMessages(["late"], 20),
      /timed out/
    );
    const late = clients.at(-1);
    openConnection();
    await new Promise((done) => setImmediate(done));
    assert.equal(late.destroyed, true);
    assert.equal(late.connected, false);
  } finally {
    connectGate = null;
  }
  assert.ok(!sent.some(({ options }) => options.message === "late"));
});
