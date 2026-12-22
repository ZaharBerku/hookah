import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { advise, adviseUnless } from "./support/advisories.mjs";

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
  const file = join(dir, "out.jsonl");
  try {
    withEnv(undefined, () => advise("links", "Hookah.Main", "x"));
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unwritable target never throws", () => {
  withEnv(join(tmpdir(), "no-such-dir-advisories", "out.jsonl"), () => {
    assert.doesNotThrow(() => advise("links", "a", "b"));
  });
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
    assert.ok(out.indexOf("city") < out.indexOf("links"));
    assert.match(out, /2 advisories/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summary for a missing file says there are no advisories", () => {
  assert.equal(summarize(join(tmpdir(), "missing-advisories.jsonl")), "No SEO advisories.\n");
});
