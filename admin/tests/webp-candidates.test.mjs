import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { candidatesOf, formatReport, needsBackfill, parseArgs, summarize } = require("../scripts/lib/webp-candidates.js");

const rows = [
  { id: 1, name: "hookah.png", mime: "image/png", width: 2400, height: 1800, size: 812.5, formats: { small: { size: 40 }, thumbnail: { size: 5.25 } }, url: "https://cdn/a.png" },
  { id: 2, name: "still.gif", mime: "image/gif", width: 1000, height: 1000, size: 482.63, formats: JSON.stringify({ large: { size: 300 } }), url: "https://cdn/b.gif" },
  { id: 3, name: "photo.jpg", mime: "image/jpeg", width: 800, height: 600, size: 90, formats: null, url: "https://cdn/c.jpg" },
  { id: 4, name: "logo.svg", mime: "image/svg+xml", width: 10, height: 10, size: 2, formats: null, url: "https://cdn/d.svg" },
  { id: 5, name: "ready.webp", mime: "image/webp", width: 500, height: 500, size: 20, formats: {}, url: "https://cdn/e.webp" },
];

describe("webp candidates report", () => {
  test("keeps the PNG/GIF/TIFF files the conversion turns into WebP, largest first, with format sizes summed", () => {
    const candidates = candidatesOf(rows);

    assert.deepEqual(candidates.map((c) => c.id), [1, 2]);
    assert.equal(candidates[0].formatsKB, 45.25);
    assert.equal(candidates[0].totalKB, 857.75);
    assert.equal(candidates[1].formatsKB, 300);
  });

  test("counts the JPEG and WebP files a backfill would touch, as the tool selects them", () => {
    const width = { url: "https://cdn/w.webp", width: 400 };
    assert.equal(needsBackfill(rows[2]), true);
    assert.equal(needsBackfill(rows[4]), true);
    assert.equal(needsBackfill({ ...rows[4], formats: { w400: width } }), true);
    assert.equal(needsBackfill({ ...rows[4], formats: { w400: width, w400_avif: width } }), false);
    assert.equal(needsBackfill({ ...rows[4], formats: { w200: width, w400: width, w400_avif: width } }), false);
    assert.equal(needsBackfill(rows[0]), false);
    assert.equal(summarize(candidatesOf(rows), rows.length, rows.filter(needsBackfill).length).backfill, 2);
  });

  test("counts the sizes of older uploads that nest variants by file type", () => {
    const [candidate] = candidatesOf([
      {
        ...rows[0],
        formats: { small: { webp: { size: 12 }, origin: { size: 30 } }, thumbnail: { size: 4 } },
      },
    ]);

    assert.equal(candidate.formatsKB, 46);
  });

  test("summarizes totals by MIME and counts oversized originals", () => {
    const summary = summarize(candidatesOf(rows), rows.length);

    assert.equal(summary.scanned, 5);
    assert.equal(summary.files, 2);
    assert.equal(summary.originalKB, 1295.13);
    assert.equal(summary.formatsKB, 345.25);
    assert.equal(summary.oversized, 1);
    assert.deepEqual(summary.byMime["image/gif"], { files: 1, originalKB: 482.63, formatsKB: 300 });
  });

  test("writes CSV and Markdown", () => {
    const candidates = candidatesOf([{ ...rows[0], name: 'a "b", c' }]);
    const summary = summarize(candidates, 1);

    const csv = formatReport(candidates, summary, null, "csv");
    assert.match(csv, /^id,name,mime,width,height,originalKB,formatsKB,totalKB,url\n/);
    assert.match(csv, /"a ""b"", c"/);

    const md = formatReport(candidates, summary, { files: 1, beforeKB: 10, afterKB: 2, ratio: "80% smaller" }, "md");
    assert.match(md, /Scanned 1 media files; 1 are PNG\/GIF\/TIFF and would become WebP/);
    assert.match(md, /80% smaller/);
  });

  test("validates arguments", () => {
    assert.deepEqual(parseArgs([]), { out: null, estimate: 0 });
    assert.deepEqual(parseArgs(["--out", "r.md", "--estimate", "5"]), { out: "r.md", estimate: 5 });
    assert.throws(() => parseArgs(["--out", "r.txt"]), /csv or \.md/);
    assert.throws(() => parseArgs(["--estimate", "x"]), /incomplete/);
    assert.throws(() => parseArgs(["--apply"]), /unknown/);
  });
});
