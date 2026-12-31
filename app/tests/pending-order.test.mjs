import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const {
  clearPendingOrderKey,
  prepareOrderAttempt,
  readPendingOrder,
  readPendingOrderKey,
  savePendingOrderKey
} = load(resolve(src, "utils/helpers/pendingOrder.ts"));

const memoryStorage = () => {
  const values = new Map();
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  };
};

let storage;
beforeEach(() => {
  storage = memoryStorage();
  globalThis.window = { sessionStorage: storage };
});
afterEach(() => {
  delete globalThis.window;
});

test("a pending key survives a reload and is cleared on demand", () => {
  savePendingOrderKey("key-1234567890");
  assert.equal(readPendingOrderKey(), "key-1234567890");
  clearPendingOrderKey();
  assert.equal(readPendingOrderKey(), null);
});

test("a pending key does not expire before the server gives a final answer", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  savePendingOrderKey("key-1234567890");
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.equal(readPendingOrderKey(), "key-1234567890");
  storage.setItem(
    "pendingOrderKey",
    JSON.stringify({ key: "saved-with-time", savedAt: 1 })
  );
  assert.equal(readPendingOrderKey(), "saved-with-time");
});

test("lookup-only recovery retains the start time across reloads and ignores invalid timestamps", () => {
  const saved = {
    key: "old-attempt",
    identity: { items: [{ compositeId: "10-bamboo", quantity: 2 }] },
    startedAt: 1000,
    replayOnly: true
  };
  storage.setItem("pendingOrderKey", JSON.stringify(saved));
  const pending = readPendingOrder();
  assert.equal(pending.startedAt, 1000);
  assert.equal(pending.replayOnly, true);
  for (const startedAt of [null, -1, "1000", 1.5, { phone: "private" }]) {
    storage.setItem("pendingOrderKey", JSON.stringify({ ...saved, startedAt }));
    assert.equal(readPendingOrder().startedAt, undefined);
    assert.equal(readPendingOrderKey(), saved.key);
  }
});

test("a corrupt entry is ignored", () => {
  storage.setItem("pendingOrderKey", "{broken");
  assert.equal(readPendingOrderKey(), null);
  storage.setItem("pendingOrderKey", JSON.stringify({ key: 5, savedAt: 1 }));
  assert.equal(readPendingOrderKey(), null);
});

test("everything keeps working when storage is unavailable", async () => {
  const broken = () => {
    throw new Error("blocked");
  };
  globalThis.window = {
    sessionStorage: { getItem: broken, setItem: broken, removeItem: broken }
  };
  assert.equal(readPendingOrderKey(), null);
  assert.doesNotThrow(() => savePendingOrderKey("key-1234567890"));
  assert.doesNotThrow(() => clearPendingOrderKey());
  const key = await prepareOrderAttempt({
    current: null,
    checkStock: async () => true,
    createKey: () => "fresh-key-123"
  });
  assert.equal(key, "fresh-key-123");

  delete globalThis.window;
  assert.equal(readPendingOrderKey(), null);
  assert.doesNotThrow(() => savePendingOrderKey("key-1234567890"));
});

test("a pending key is resent before the stock check", async () => {
  savePendingOrderKey("pending-key-123");
  let stockChecks = 0;
  const key = await prepareOrderAttempt({
    current: null,
    checkStock: async () => {
      stockChecks += 1;
      return false;
    },
    createKey: () => "never-used-key"
  });
  assert.equal(key, "pending-key-123");
  assert.equal(stockChecks, 0);
});

test("a key kept in memory is also resent without the stock check", async () => {
  const key = await prepareOrderAttempt({
    current: "in-memory-key-1",
    checkStock: async () => assert.fail("stock must not be checked"),
    createKey: () => "never-used-key"
  });
  assert.equal(key, "in-memory-key-1");
  assert.equal(readPendingOrderKey(), "in-memory-key-1");
});

test("a first attempt checks stock, then stores the new key", async () => {
  let stockChecks = 0;
  const key = await prepareOrderAttempt({
    current: null,
    checkStock: async () => {
      stockChecks += 1;
      return true;
    },
    createKey: () => "fresh-key-123"
  });
  assert.equal(key, "fresh-key-123");
  assert.equal(stockChecks, 1);
  assert.equal(readPendingOrderKey(), "fresh-key-123");
});

test("a blocked first attempt stores nothing", async () => {
  const key = await prepareOrderAttempt({
    current: null,
    checkStock: async () => false,
    createKey: () => "fresh-key-123"
  });
  assert.equal(key, null);
  assert.equal(readPendingOrderKey(), null);
});

test("private preflight stores only an opaque attempt after confirmation and never replaces an unresolved one", async () => {
  const key = "v2." + "a".repeat(43);
  const options = {
    current: null,
    checkStock: async () => true,
    createKey: async () => key
  };
  assert.equal(await prepareOrderAttempt(options), key);
  assert.equal(storage.getItem("pendingOrderKey"), JSON.stringify({ key }));
  assert.equal(
    await prepareOrderAttempt({
      ...options,
      createKey: () => assert.fail("duplicate")
    }),
    key
  );
  clearPendingOrderKey();
  assert.equal(
    await prepareOrderAttempt({ ...options, createKey: async () => null }),
    null
  );
  assert.equal(storage.values.size, 0);
});

test("pending retries preserve only the original items, code and opaque confirmation with the key", async () => {
  const key = "pending-order-123";
  const identity = {
    items: [{ compositeId: "101-blend", quantity: 2 }],
    promocode: "WINTER",
    promoQuoteId: "a".repeat(64)
  };
  savePendingOrderKey(key, {
    ...identity,
    items: [{ ...identity.items[0], quantity: 2, unitKop: 12345, price: 299 }],
    quote: { packingKop: 2000 },
    name: "private",
    purchasePrice: 123.45
  });
  assert.deepEqual(JSON.parse(storage.getItem("pendingOrderKey")), {
    key,
    identity
  });
  await prepareOrderAttempt({
    current: key,
    checkStock: () => assert.fail("no stock check on a retry")
  });
  assert.deepEqual(JSON.parse(storage.getItem("pendingOrderKey")), {
    key,
    identity
  });
});

test("private keys never persist or restore the previous customer's basket or quote", () => {
  const key = "v2." + "q".repeat(43);
  const identity = {
    items: [{ compositeId: "coal", quantity: 2 }],
    promocode: "WINTER",
    promoQuoteId: "a".repeat(64)
  };
  savePendingOrderKey(key, identity);
  assert.deepEqual(JSON.parse(storage.getItem("pendingOrderKey")), { key });
  storage.setItem(
    "pendingOrderKey",
    JSON.stringify({ key, identity, refused: true })
  );
  assert.deepEqual(readPendingOrder(), { key });
});
