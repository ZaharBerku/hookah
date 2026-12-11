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

// Cuts a word list around every ignored phrase, longest phrase first.
const segments = (list, ignored) => {
  const found = [];
  let start = 0;
  for (let i = 0; i < list.length; ) {
    const hit = ignored.find((phrase) =>
      phrase.every((word, offset) => list[i + offset] === word)
    );
    if (!hit) {
      i++;
      continue;
    }
    found.push(list.slice(start, i));
    i += hit.length;
    start = i;
  }
  found.push(list.slice(start));
  return found;
};

// Shingles never span two blocks, so block order does not matter.
const shingles = (texts, ignored) => {
  const found = new Set();
  for (const list of texts.flatMap((text) => segments(words(text), ignored))) {
    for (let i = 0; i + SHINGLE_SIZE <= list.length; i++) {
      found.add(list.slice(i, i + SHINGLE_SIZE).join(" "));
    }
  }
  return found;
};

const longSentences = (texts, ignored) =>
  new Set(
    texts
      .flatMap((text) => stripLinks(text).split(/(?<=[.!?…])\s+|\n+/))
      .flatMap((sentence) => segments(words(sentence), ignored))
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

const similarPairs = (pages, ignored) => {
  const sets = pages.map(({ texts }) => shingles(texts, ignored));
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

// A similarity score is a number; the other rules list the ids of repeated texts.
export const unallowed = (value, allowed) => {
  if (Array.isArray(value)) {
    return value.filter((id) => !allowed?.includes(id));
  }
  return value <= allowed ? [] : [value];
};

export const shrink = (allowed, value) => {
  if (value === undefined) return;
  if (!Array.isArray(allowed)) return Math.min(allowed, value);
  const kept = allowed.filter((id) => value.includes(id));
  return kept.length ? kept : undefined;
};

export const isFixed = (allowed, value, slack) => {
  if (Array.isArray(allowed)) {
    return allowed.some((id) => !value?.includes(id));
  }
  return !(value >= allowed - slack);
};

export const duplicates = (pages, boilerplate = []) => {
  const ignored = boilerplate
    .map(words)
    .filter((phrase) => phrase.length)
    .sort((a, b) => b.length - a.length);
  const sentences = repeated(
    pages,
    ({ texts }) => longSentences(texts, ignored),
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
      similarity: similarPairs(pages, ignored),
      sentences: sentences.result,
      titles: titles.result,
      descriptions: descriptions.result
    },
    textOf: new Map([...sentences.text, ...titles.text, ...descriptions.text])
  };
};
