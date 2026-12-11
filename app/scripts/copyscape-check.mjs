import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const API = "https://www.copyscape.com/api/";
const OWN_DOMAIN = "hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
// Shorter changed texts are labels and titles, not worth a paid search.
const MIN_CHANGED_WORDS = 20;
const APP = fileURLToPath(new URL("..", import.meta.url));

const HELP = `Checks message texts for copies elsewhere on the web with Copyscape Premium.

Usage:
  node scripts/copyscape-check.mjs [options] <key path>...
  node scripts/copyscape-check.mjs [options] --changed

A key path points at a text or a whole branch of messages/{uk,ru}.json, for
example Coal.Brands.yahya (both locales) or uk:Hookah.Main (one locale). Each
path is one search. --changed sends the texts that are new or edited since the
branch left the base, one search per page; groups under ${MIN_CHANGED_WORDS} words are skipped.
Links keep their anchor text and placeholders such as {name} are dropped.

Options:
  --dry-run        print what would be sent and the estimated cost; no network
  --changed        check the changed texts instead of key paths
  --base <ref>     base for --changed (default origin/main)
  --full <0-10>    full comparisons per search, for exact percentages (default 3)
  --max-cost <$>   refuse to send when the estimate is higher (default 1)
  --include-own    do not ignore matches on ${OWN_DOMAIN}
  --example        Copyscape's free test mode: checks credentials, not your text
  --help

Credentials come from COPYSCAPE_USER and COPYSCAPE_KEY (API key). Copyscape
charges $0.03 per search for the first 200 words plus $0.01 per further 100.
The estimate and --max-cost also add $0.01 for every full comparison asked for
(--full), as an upper bound: the public price list names no fee for them.
`;

export const plainText = (text) => {
  let plain = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?\w+>/g, "")
    .replace(/\{\w+\}/g, "");
  if (/\{\s*\w+\s*,\s*(select|plural|selectordinal)\s*,/.test(plain)) {
    plain = plain
      .replace(/\{\s*\w+\s*,\s*(select|plural|selectordinal)\s*,/g, "")
      .replace(/(^|[\s}])[\w=-]+\s*\{/g, "$1 ")
      .replace(/[{}]/g, " ");
  }
  return plain.replace(/[^\S\n]+/g, " ").trim();
};

export const countWords = (text) => text.split(/\s+/).filter(Boolean).length;

// In dollars, counting each full comparison as one more cent.
export const searchCost = (words, full = 0) =>
  (3 + Math.ceil(Math.max(0, words - 200) / 100) + full) / 100;

const stringLeaves = (node, path = []) =>
  typeof node === "string"
    ? [{ path, value: node }]
    : Object.entries(node ?? {}).flatMap(([key, value]) =>
        stringLeaves(value, [...path, key])
      );

const join = (values) =>
  [...new Set(values.map(plainText).filter(Boolean))].join("\n\n");

export const textsAt = (messages, keyPath) => {
  const node = keyPath.split(".").reduce((item, key) => item?.[key], messages);
  if (node === undefined) throw new Error(`No messages at ${keyPath}`);
  return join(stringLeaves(node).map(({ value }) => value));
};

const BLOCK_KEYS = new Set([
  "Metadata",
  "courierFaq",
  "delivery",
  "description",
  "faq",
  "faqTitle",
  "heading",
  "intro",
  "links",
  "metaDescription",
  "metaTitle",
  "prices",
  "sections",
  "shafts",
  "title"
]);

const pageOf = (path) => {
  const end = path.findIndex((key) => BLOCK_KEYS.has(key));
  return path.slice(0, end > 0 ? end : -1).join(".");
};

// Values are compared, so an item added to a list does not mark the later ones.
export const changedTexts = (before, after) => {
  const old = new Set(stringLeaves(before).map(({ value }) => value));
  const pages = new Map();
  for (const { path, value } of stringLeaves(after)) {
    if (old.has(value)) continue;
    const page = pageOf(path);
    pages.set(page, [...(pages.get(page) ?? []), value]);
  }
  return [...pages].map(([key, values]) => ({ key, text: join(values) }));
};

const readMessages = (locale) =>
  JSON.parse(readFileSync(`${APP}messages/${locale}.json`, "utf8"));

const git = (...args) =>
  execFileSync("git", ["-C", APP, ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024
  });

const collect = (keys, { changed, base }) => {
  if (changed) {
    const from = git("merge-base", base, "HEAD").trim();
    return LOCALES.flatMap((locale) => {
      const before = JSON.parse(
        git("show", `${from}:./messages/${locale}.json`)
      );
      return changedTexts(before, readMessages(locale)).map(
        ({ key, text }) => ({ label: `${locale}:${key}`, text })
      );
    });
  }
  return keys.flatMap((argument) => {
    const [, only, key] = argument.match(/^(?:(uk|ru):)?(.+)$/);
    return (only ? [only] : LOCALES).map((locale) => ({
      label: `${locale}:${key}`,
      text: textsAt(readMessages(locale), key)
    }));
  });
};

const search = async (text, { user, key, full, ignore, example }) => {
  const response = await fetch(API, {
    method: "POST",
    body: new URLSearchParams({
      u: user,
      k: key,
      o: "csearch",
      e: "UTF-8",
      t: text,
      c: full,
      f: "json",
      ...(ignore && { i: ignore }),
      ...(example && { x: "1" })
    }),
    signal: AbortSignal.timeout(120_000)
  });
  if (!response.ok) throw new Error(`Copyscape answered ${response.status}`);
  const result = await response.json();
  if (result.error) throw new Error(`Copyscape: ${result.error}`);
  return result;
};

const matchLine = ({ url, percentmatched, minwordsmatched }) =>
  `  ${percentmatched === undefined ? `at least ${minwordsmatched} words` : `${percentmatched}%`}  ${url}`;

const main = async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean" },
      changed: { type: "boolean" },
      base: { type: "string", default: "origin/main" },
      full: { type: "string", default: "3" },
      "max-cost": { type: "string", default: "1" },
      "include-own": { type: "boolean" },
      example: { type: "boolean" },
      help: { type: "boolean" }
    }
  });
  if (values.help || (!values.changed && !positionals.length)) {
    process.stdout.write(HELP);
    return;
  }
  const maxCost = Number(values["max-cost"]);
  if (!(maxCost >= 0)) throw new Error("--max-cost must be a number");
  const full = Number(values.full);
  if (!Number.isInteger(full) || full < 0 || full > 10) {
    throw new Error("--full must be a whole number from 0 to 10");
  }

  const texts = collect(positionals, values).filter(({ label, text }) => {
    const words = countWords(text);
    if (!values.changed || words >= MIN_CHANGED_WORDS) return words > 0;
    console.log(`skipped ${label}: ${words} words`);
    return false;
  });
  let total = 0;
  for (const { label, text } of texts) {
    const words = countWords(text);
    const cost = searchCost(words, full);
    total += cost;
    console.log(`${label}: ${words} words, $${cost.toFixed(2)}`);
    if (values["dry-run"]) console.log(`${text}\n`);
  }
  console.log(
    `Searches: ${texts.length}, estimated $${total.toFixed(2)}${values["dry-run"] ? " (dry run, nothing sent)" : ""}`
  );
  if (values["dry-run"] || !texts.length) return;

  if (!values.example && total > maxCost + 1e-9) {
    throw new Error(
      `Estimate $${total.toFixed(2)} is over --max-cost ${maxCost}`
    );
  }
  const { COPYSCAPE_USER: user, COPYSCAPE_KEY: key } = process.env;
  if (!user || !key) {
    throw new Error("Set COPYSCAPE_USER and COPYSCAPE_KEY");
  }
  for (const { label, text } of texts) {
    const found = await search(text, {
      user,
      key,
      full,
      ignore: values["include-own"] ? undefined : OWN_DOMAIN,
      example: values.example
    });
    const share =
      found.allpercentmatched === undefined
        ? ""
        : `, ${found.allpercentmatched}% of the words matched`;
    console.log(`\n${label}: ${found.count} matches${share}`);
    for (const match of [found.result ?? []].flat()) {
      console.log(matchLine(match));
    }
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
