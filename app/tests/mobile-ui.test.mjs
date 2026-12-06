import assert from "node:assert/strict";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = () => createLoader({})(`${src}lib/mobileUi.ts`);

const withStorage = (storage, run) => {
  const previous = globalThis.window;
  globalThis.window = { localStorage: storage };
  try {
    return run();
  } finally {
    globalThis.window = previous;
  }
};

const memoryStorage = () => {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key)
  };
};

test("recent searches keep the newest five without duplicates", () => {
  const { pushRecentSearch } = load();
  let list = [];
  for (const term of [
    "karma",
    "swipe",
    "Karma ",
    "kolba",
    "coal",
    "bowl",
    "tongs"
  ])
    list = pushRecentSearch(list, term);
  assert.deepEqual(list, ["tongs", "bowl", "coal", "kolba", "Karma"]);
  assert.deepEqual(pushRecentSearch(list, "   "), list);
});

test("recent searches survive storage round trips and ignore broken storage", () => {
  const { readRecentSearches, writeRecentSearches, RECENT_SEARCHES_KEY } =
    load();
  const storage = memoryStorage();
  withStorage(storage, () => {
    writeRecentSearches(["karma", "swipe"]);
    assert.deepEqual(readRecentSearches(), ["karma", "swipe"]);
    writeRecentSearches([]);
    assert.equal(storage.getItem(RECENT_SEARCHES_KEY), null);
    storage.setItem(RECENT_SEARCHES_KEY, "{not json");
    assert.deepEqual(readRecentSearches(), []);
    storage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(["a", 3, null, "b"]));
    assert.deepEqual(readRecentSearches(), ["a", "b"]);
  });
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    }
  };
  withStorage(broken, () => {
    assert.deepEqual(readRecentSearches(), []);
    assert.doesNotThrow(() => writeRecentSearches(["karma"]));
  });
});

test("the bottom navigation hides on product pages only", () => {
  const { showsBottomNav } = load();
  for (const path of [
    "/uk",
    "/ru",
    "/uk/hookah",
    "/uk/accessory/kolbi",
    "/uk/cart",
    "/ru/search",
    "/uk/hookah/karma"
  ])
    assert.equal(showsBottomNav(path), true, path);
  for (const path of [
    "/uk/hookah/karma/649-shahta-kalyanu-karma-3-0-brown",
    "/ru/accessory/kolbi/yahya/343-kolba",
    "/uk/tobacco/swipe/706-x",
    "/uk/coal/kokosove/gorilla/265-vugillya"
  ])
    assert.equal(showsBottomNav(path), false, path);
});

test("open helpers dispatch the shared events", () => {
  const {
    openSearchSheet,
    openCatalogMenu,
    OPEN_SEARCH_EVENT,
    OPEN_MENU_EVENT
  } = load();
  const seen = [];
  const previous = globalThis.window;
  globalThis.window = { dispatchEvent: (event) => seen.push(event.type) };
  try {
    openSearchSheet();
    openCatalogMenu();
  } finally {
    globalThis.window = previous;
  }
  assert.deepEqual(seen, [OPEN_SEARCH_EVENT, OPEN_MENU_EVENT]);
});
