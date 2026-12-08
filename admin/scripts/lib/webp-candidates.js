"use strict";

const { UsageError } = require("./tobacco-weights");
const { BREAKPOINTS, avifKey } = require("../../src/media/image-sizes");

// The conversion turns these into WebP; JPEG and WebP keep their originals and only get a backfill.
const CONVERT_MIMES = ["image/png", "image/gif", "image/tiff"];
const BACKFILL_MIMES = ["image/jpeg", "image/webp"];
const CONVERTIBLE_MIMES = new Set(CONVERT_MIMES);

const parseArgs = (argv) => {
  const args = { out: null, estimate: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--out" && value) {
      args.out = value;
      i += 1;
    } else if (flag === "--estimate" && /^\d+$/.test(value ?? "")) {
      args.estimate = Number(value);
      i += 1;
    } else {
      throw new UsageError(`unknown or incomplete argument: ${flag}`);
    }
  }
  if (args.out && !/\.(csv|md)$/i.test(args.out)) throw new UsageError("--out must end with .csv or .md");
  return args;
};

const parseFormats = (formats) => {
  if (!formats) return {};
  if (typeof formats === "string") {
    try {
      return JSON.parse(formats) ?? {};
    } catch {
      return {};
    }
  }
  return formats;
};

/** A JPEG or WebP row without the storefront widths, or with widths and no AVIF twin at all. */
const needsBackfill = (row) => {
  if (!BACKFILL_MIMES.includes(row.mime)) return false;
  const keys = Object.keys(parseFormats(row.formats));
  const widths = keys.filter((key) => key in BREAKPOINTS);
  return widths.length === 0 || !widths.some((key) => keys.includes(avifKey(key)));
};

const kb = (value) => Math.round(Number(value ?? 0) * 100) / 100;

// Older uploads nest one variant per file type under each breakpoint.
const formatSize = (format) => {
  if (!format || typeof format !== "object") return 0;
  if (format.size != null) return Number(format.size) || 0;
  return Object.values(format).reduce((sum, nested) => sum + (Number(nested?.size) || 0), 0);
};

const toCandidate = (row) => {
  const formats = parseFormats(row.formats);
  const formatsKB = kb(Object.values(formats).reduce((sum, format) => sum + formatSize(format), 0));
  const originalKB = kb(row.size);
  return {
    id: row.id,
    name: row.name,
    mime: row.mime,
    width: row.width ?? null,
    height: row.height ?? null,
    originalKB,
    formatsKB,
    totalKB: kb(originalKB + formatsKB),
    url: row.url,
  };
};

const candidatesOf = (rows) =>
  rows
    .filter((row) => CONVERTIBLE_MIMES.has(row.mime))
    .map(toCandidate)
    .sort((a, b) => b.totalKB - a.totalKB);

const summarize = (candidates, scanned, backfill = 0) => {
  const byMime = {};
  for (const candidate of candidates) {
    const entry = (byMime[candidate.mime] ??= { files: 0, originalKB: 0, formatsKB: 0 });
    entry.files += 1;
    entry.originalKB = kb(entry.originalKB + candidate.originalKB);
    entry.formatsKB = kb(entry.formatsKB + candidate.formatsKB);
  }
  return {
    scanned,
    files: candidates.length,
    originalKB: kb(candidates.reduce((sum, c) => sum + c.originalKB, 0)),
    formatsKB: kb(candidates.reduce((sum, c) => sum + c.formatsKB, 0)),
    oversized: candidates.filter((c) => Math.max(c.width ?? 0, c.height ?? 0) > 2000).length,
    byMime,
    backfill,
  };
};

const csvCell = (value) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const COLUMNS = ["id", "name", "mime", "width", "height", "originalKB", "formatsKB", "totalKB", "url"];

const formatReport = (candidates, summary, estimate, format) => {
  if (format === "csv") {
    return [COLUMNS.join(","), ...candidates.map((c) => COLUMNS.map((key) => csvCell(c[key])).join(","))].join("\n") + "\n";
  }
  const lines = [
    "# WebP conversion candidates (dry run)",
    "",
    `Scanned ${summary.scanned} media files; ${summary.files} are PNG/GIF/TIFF and would become WebP.`,
    `JPEG and WebP files a --backfill would add storefront widths or AVIF to: ${summary.backfill ?? 0}.`,
    `Originals: ${summary.originalKB} KB; responsive formats: ${summary.formatsKB} KB; longer side over 2000px: ${summary.oversized}.`,
    "",
    "| MIME | Files | Originals KB | Formats KB |",
    "| --- | ---: | ---: | ---: |",
    ...Object.entries(summary.byMime).map(([mime, e]) => `| ${mime} | ${e.files} | ${e.originalKB} | ${e.formatsKB} |`),
  ];
  if (estimate) {
    lines.push(
      "",
      `Sample of ${estimate.files} largest originals: ${estimate.beforeKB} KB as stored, ${estimate.afterKB} KB as WebP (${estimate.ratio}).`,
      ...(estimate.failed?.length ? [`Not read: ${estimate.failed.map((f) => `${f.id} (${f.error})`).join(", ")}.`] : [])
    );
  }
  lines.push(
    "",
    "| id | name | MIME | size | original KB | formats KB |",
    "| ---: | --- | --- | --- | ---: | ---: |",
    ...candidates.map(
      (c) =>
        `| ${c.id} | ${String(c.name).replace(/\|/g, "\\|")} | ${c.mime} | ${c.width ?? "?"}x${c.height ?? "?"} | ${c.originalKB} | ${c.formatsKB} |`
    )
  );
  return `${lines.join("\n")}\n`;
};

module.exports = {
  BACKFILL_MIMES,
  CONVERTIBLE_MIMES,
  CONVERT_MIMES,
  UsageError,
  candidatesOf,
  formatReport,
  formatSize,
  needsBackfill,
  parseArgs,
  parseFormats,
  summarize,
};
