import { createHash } from "node:crypto";

export const SHINGLE_SIZE = 5;
export const MAX_SIMILARITY = 0.3;
export const LONG_SENTENCE_WORDS = 12;

const stripLinks = (text) => text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");

export const words = (text) =>
  stripLinks(text)
    .toLowerCase()
    .replace(/['’ʼ]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

// Shingles never span two blocks, so block order does not matter.
export const shingles = (texts) => {
  const found = new Set();
  for (const text of texts) {
    const list = words(text);
    for (let i = 0; i + SHINGLE_SIZE <= list.length; i++) {
      found.add(list.slice(i, i + SHINGLE_SIZE).join(" "));
    }
  }
  return found;
};

export const longSentences = (texts) =>
  new Set(
    texts
      .flatMap((text) => stripLinks(text).split(/(?<=[.!?…])\s+|\n+/))
      .map(words)
      .filter((list) => list.length >= LONG_SENTENCE_WORDS)
      .map((list) => list.join(" "))
  );

const sentenceId = (sentence) =>
  createHash("sha256").update(sentence).digest("hex").slice(0, 8);

export const pairKey = (a, b) => (a < b ? `${a} | ${b}` : `${b} | ${a}`);

const ownersOf = (pages, itemsOf) => {
  const owners = new Map();
  pages.forEach((page, index) => {
    for (const item of itemsOf(page)) {
      if (!owners.has(item)) owners.set(item, []);
      owners.get(item).push(index);
    }
  });
  return owners;
};

const forEachSharedPair = (owners, visit) => {
  for (const [item, list] of owners) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) visit(list[i], list[j], item);
    }
  }
};

const similarPairs = (pages) => {
  const sets = pages.map(({ texts }) => shingles(texts));
  const shared = new Map();
  forEachSharedPair(
    ownersOf(sets, (set) => set),
    (a, b) => {
      const key = a * pages.length + b;
      shared.set(key, (shared.get(key) ?? 0) + 1);
    }
  );
  const result = {};
  for (const [key, count] of shared) {
    const a = Math.floor(key / pages.length);
    const b = key % pages.length;
    const score = count / (sets[a].size + sets[b].size - count);
    if (score > MAX_SIMILARITY) {
      result[pairKey(pages[a].path, pages[b].path)] = Number(score.toFixed(3));
    }
  }
  return result;
};

const repeated = (pages, itemsOf, idOf) => {
  const result = {};
  const text = new Map();
  forEachSharedPair(ownersOf(pages, itemsOf), (a, b, item) => {
    const id = idOf(item);
    text.set(id, item);
    (result[pairKey(pages[a].path, pages[b].path)] ??= []).push(id);
  });
  for (const ids of Object.values(result)) ids.sort();
  return { result, text };
};

export const duplicates = (pages) => {
  const sentences = repeated(
    pages,
    ({ texts }) => longSentences(texts),
    sentenceId
  );
  const normalised = (list) =>
    new Set(list.map((item) => words(item).join(" ")));
  const titles = repeated(pages, (page) => normalised(page.titles), sentenceId);
  const descriptions = repeated(
    pages,
    (page) => normalised(page.descriptions),
    sentenceId
  );
  return {
    violations: {
      similarity: similarPairs(pages),
      sentences: sentences.result,
      titles: titles.result,
      descriptions: descriptions.result
    },
    textOf: new Map([...sentences.text, ...titles.text, ...descriptions.text])
  };
};
