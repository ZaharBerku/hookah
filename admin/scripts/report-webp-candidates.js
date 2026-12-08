"use strict";

// Read-only: media files the conversion tool would turn into WebP, with sizes.
// Usage: node scripts/report-webp-candidates.js [--out <file.csv|file.md>] [--estimate <count>]

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { candidatesOf, formatReport, needsBackfill, parseArgs, summarize } = require("./lib/webp-candidates");
const { connect, runCli } = require("./lib/catalog-db");
const { convertToWebp } = require("../src/media/webp-conversion");
const { configureSharp } = require("./lib/webp-media");

const USAGE = "node scripts/report-webp-candidates.js [--out <file.csv|file.md>] [--estimate <count>]";

const loadFiles = async (db, schema) =>
  db(schema ? `${schema}.files` : "files").select("id", "name", "mime", "width", "height", "size", "formats", "url", "provider");

const estimateSample = async (candidates, count) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "webp-estimate-"));
  let beforeBytes = 0;
  let afterBytes = 0;
  let files = 0;
  const failed = [];
  try {
    for (const candidate of candidates.slice(0, count)) {
      try {
        const response = await fetch(candidate.url, { signal: AbortSignal.timeout(20_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = Buffer.from(await response.arrayBuffer());
        const filepath = path.join(directory, `sample-${candidate.id}`);
        fs.writeFileSync(filepath, buffer);
        const converted = await convertToWebp({
          filepath,
          hash: `sample-${candidate.id}`,
          tmpWorkingDirectory: directory,
          sizeInBytes: buffer.length,
        });
        beforeBytes += buffer.length;
        afterBytes += converted?.sizeInBytes ?? buffer.length;
        files += 1;
      } catch (error) {
        failed.push({ id: candidate.id, url: candidate.url, error: error?.message ?? String(error) });
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  const toKB = (bytes) => Math.round(bytes / 10) / 100;
  const ratio = beforeBytes ? `${Math.round((1 - afterBytes / beforeBytes) * 100)}% smaller` : "n/a";
  return { files, failed, beforeKB: toKB(beforeBytes), afterKB: toKB(afterBytes), ratio };
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  configureSharp();
  const { db, schema } = connect();
  try {
    const rows = await loadFiles(db, schema);
    const candidates = candidatesOf(rows);
    const summary = summarize(candidates, rows.length, rows.filter(needsBackfill).length);
    const estimate = args.estimate > 0 ? await estimateSample(candidates, args.estimate) : null;
    if (args.out) {
      const format = args.out.toLowerCase().endsWith(".csv") ? "csv" : "md";
      fs.writeFileSync(args.out, formatReport(candidates, summary, estimate, format));
    }
    console.log(JSON.stringify({ ...summary, estimate }, null, 2));
  } finally {
    await db.destroy();
  }
};

runCli(main, USAGE);
