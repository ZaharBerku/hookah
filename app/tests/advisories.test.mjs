import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  advise,
  DELIVERY_FACT_PATTERNS,
  adviseDetails,
  adviseFacts,
  adviseUnless
} from "./support/advisories.mjs";

const HELPER = new URL("./support/advisories.mjs", import.meta.url).href;
const SUMMARY_SCRIPT = new URL("../scripts/advisory-summary.mjs", import.meta.url).pathname;

function withEnv(file, run) {
  const previous = process.env.SEO_ADVISORIES_FILE;
  if (file === undefined) delete process.env.SEO_ADVISORIES_FILE;
  else process.env.SEO_ADVISORIES_FILE = file;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.SEO_ADVISORIES_FILE;
    else process.env.SEO_ADVISORIES_FILE = previous;
  }
}

function summarize(file) {
  return execFileSync("node", [SUMMARY_SCRIPT, file], { encoding: "utf8" });
}

test("advise appends one JSON line and adviseUnless(true) adds nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  const file = join(dir, "out.jsonl");
  try {
    withEnv(file, () => {
      advise("links", "Hookah.Main", "2.1 per 100 words");
      adviseUnless(true, "links", "Hookah.Main", "ignored");
    });
    const lines = readFileSync(file, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), {
      rule: "links",
      where: "Hookah.Main",
      detail: "2.1 per 100 words",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("adviseUnless(false) records an advisory", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  const file = join(dir, "out.jsonl");
  try {
    withEnv(file, () => adviseUnless(false, "city", "Kyiv", "no facts"));
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without the env nothing is written and nothing throws", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  const env = { ...process.env };
  delete env.SEO_ADVISORIES_FILE;
  try {
    execFileSync(
      "node",
      [
        "--input-type=module",
        "-e",
        `import { advise } from ${JSON.stringify(HELPER)}; advise("links", "Hookah.Main", "x");`,
      ],
      { cwd: dir, env },
    );
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shared delivery checks cover case forms and order-day wording", () => {
  for (const [locale, text] of [
    ["uk", "Безкоштовної доставки немає. У день замовлення. В день замовлення."],
    ["ru", "Бесплатной доставки нет. В день заказа. Бесплатную доставку."]
  ]) {
    const hits = DELIVERY_FACT_PATTERNS[locale].flatMap((pattern) => [...text.matchAll(pattern)]);
    assert.equal(hits.length, 3);
  }
});

test("an unwritable target never throws", () => {
  const result = spawnSync("node", [
    "--input-type=module",
    "-e",
    `import { advise } from ${JSON.stringify(HELPER)}; advise("links", "a", "b");`
  ], { encoding: "utf8", env: { ...process.env, SEO_ADVISORIES_FILE: tmpdir() } });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /Cannot write SEO advisories/);
});

test("summary groups rows by rule, sorted by rule name", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  const file = join(dir, "out.jsonl");
  try {
    withEnv(file, () => {
      advise("links", "Hookah.Main", "2.1 per 100 words");
      advise("city", "Kyiv", "no facts");
    });
    const out = summarize(file);
    assert.match(out, /\| Hookah\.Main \| 2\.1 per 100 words \|/);
    assert.deepEqual(
      out.split("\n").filter((line) => line.startsWith("### ")),
      ["### city", "### links"],
    );
    assert.match(out, /2 advisories/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summary puts small groups first and folds only groups over twenty", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  const file = join(dir, "out.jsonl");
  try {
    withEnv(file, () => {
      for (let i = 0; i < 21; i++) advise("a", "page", String(i));
      for (let i = 0; i < 20; i++) advise("b", "page", String(i));
      advise("c", "page", "one");
    });
    const out = summarize(file);
    assert.ok(out.indexOf("### c") < out.indexOf("### b"));
    assert.ok(out.indexOf("### b") < out.indexOf("<details>"));
    assert.equal(out.match(/<details>/g)?.length, 1);
    assert.match(out, /<summary>a \(21\)<\/summary>[\s\S]*\| page \| 20 \|\s*<\/details>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summary for a missing file says there are no advisories", () => {
  assert.equal(summarize(join(tmpdir(), "missing-advisories.jsonl")), "No SEO advisories.\n");
});

test("summary exits 0 with no advisories when the path is a directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  try {
    const result = spawnSync("node", [SUMMARY_SCRIPT, dir], { encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "No SEO advisories.\n");
    assert.match(result.stderr, /Cannot read SEO advisories/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summary ignores non-object JSON lines and keeps the valid records", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  const file = join(dir, "out.jsonl");
  try {
    const record = (rule) => JSON.stringify({ rule, where: "W", detail: "D" });
    writeFileSync(file, [record("links"), "null", "42", '"x"', "[]", "{bad", record("city")].join("\n"));
    const out = summarize(file);
    assert.match(out, /2 advisories in 2 rules/);
    assert.match(out, /### city/);
    assert.match(out, /### links/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summary skips records whose fields are not strings and exits 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  const file = join(dir, "out.jsonl");
  try {
    const record = (rule) => JSON.stringify({ rule, where: "W", detail: "D" });
    writeFileSync(
      file,
      [
        record("links"),
        '{"rule":"links","where":"X","detail":{"toString":null}}',
        '{"rule":{"toString":null},"where":"X","detail":"D"}',
        '{"rule":"links","where":{"toString":null},"detail":"D"}',
        '{"rule":"links","where":"X"}',
        record("city"),
      ].join("\n"),
    );
    const out = summarize(file);
    assert.match(out, /2 advisories in 2 rules/);
    assert.match(out, /### city/);
    assert.match(out, /### links/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each occurrence is shown in context and page guidance is grouped", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  const file = join(dir, "out.jsonl");
  try {
    const where = "uk Hookah.Main";
    withEnv(file, () => {
      adviseFacts(where, "Pickup today. Pickup tomorrow!", [/pickup/gi, /!/g]);
      adviseDetails("link-density", where, null);
      adviseDetails("link-density", where, "page", null, "paragraph 2");
    });
    const rows = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
    assert.deepEqual(
      rows.map(({ detail }) => detail),
      [
        "**Pickup** today. Pickup tomorrow!",
        "Pickup today. **Pickup** tomorrow!",
        "Pickup today. Pickup tomorrow**!**",
        "page; paragraph 2"
      ]
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
