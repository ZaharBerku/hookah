"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");
const { convertToWebp } = require("../../src/media/webp-conversion");
const { CONVERTIBLE_MIMES, UsageError, parseFormats } = require("./webp-candidates");

const BACKUP_PREFIX = "webp-conversion-backup";
const MANIFEST_KEY = `${BACKUP_PREFIX}/manifest.json`;
const THUMBNAIL = { width: 245, height: 156 };
const BREAKPOINTS = { large: 1000, medium: 750, small: 500 };
const ROW_FIELDS = ["url", "ext", "mime", "size", "hash", "name", "width", "height", "formats"];

const parseArgs = (argv) => {
  const args = { apply: false, restore: false, refresh: false, limit: null, ids: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--apply") args.apply = true;
    else if (flag === "--restore") args.restore = true;
    else if (flag === "--refresh") args.refresh = true;
    else if (flag === "--limit" && /^\d+$/.test(value ?? "")) {
      args.limit = Number(value);
      i += 1;
    } else if (flag === "--id" && /^\d+(,\d+)*$/.test(value ?? "")) {
      args.ids.push(...value.split(",").map(Number));
      i += 1;
    } else {
      throw new UsageError(`unknown or incomplete argument: ${flag}`);
    }
  }
  if (args.apply && args.restore) throw new UsageError("--apply and --restore exclude each other");
  return args;
};

const kb = (bytes) => Math.round((bytes / 1000) * 100) / 100;

/** The object key behind a stored URL: its path without the leading slash. */
const keyOf = (url) => decodeURIComponent(new URL(url).pathname.replace(/^\/+/, ""));

const withKey = (url, key) => {
  const parsed = new URL(url);
  parsed.pathname = `/${key.split("/").map(encodeURIComponent).join("/")}`;
  return parsed.toString();
};

const siblingKey = (key, basename) => {
  const directory = path.posix.dirname(key);
  return directory === "." ? basename : `${directory}/${basename}`;
};

const oldKeysOf = (row) => {
  const keys = [keyOf(row.url)];
  for (const format of Object.values(parseFormats(row.formats))) {
    if (format?.url) keys.push(keyOf(format.url));
  }
  return keys;
};

const webpName = (name) =>
  typeof name === "string" ? `${name.replace(/\.(png|gif|jpe?g|tiff?)$/i, "")}.webp` : name;

const resizeVariant = async (filepath, animated, options, directory, label) => {
  const target = path.join(directory, label);
  const info = await sharp(filepath, { animated }).resize({ ...options, fit: "inside" }).webp({ quality: 80 }).toFile(target);
  return { target, info };
};

/**
 * Converts one media row to WebP in memory and on a temporary directory: the new original and the
 * thumbnail and breakpoints Strapi would make from it. Returns null fields and a reason when the
 * WebP would not be smaller than the source.
 */
const convertRow = async (row, source, directory) => {
  const original = path.join(directory, `source-${row.id}`);
  fs.writeFileSync(original, source);
  const metadata = await sharp(original, { animated: true }).metadata();
  const animated = (metadata.pages ?? 1) > 1;
  const converted = await convertToWebp({
    filepath: original,
    hash: `${row.hash}_webp`,
    tmpWorkingDirectory: directory,
    sizeInBytes: source.length,
    name: row.name,
    ext: row.ext,
  });
  if (!converted) return { skipped: "WebP is not smaller than the source" };
  if (converted.sizeInBytes >= source.length) return { skipped: "WebP is not smaller than the source" };

  const hash = `${row.hash}_webp`;
  const mainKey = siblingKey(keyOf(row.url), `${hash}.webp`);
  const name = webpName(row.name);
  const objects = [{ key: mainKey, file: converted.filepath }];
  const formats = {};
  const variants = [];
  const { width, height } = converted;
  if (width > THUMBNAIL.width || height > THUMBNAIL.height) variants.push(["thumbnail", THUMBNAIL]);
  for (const [key, breakpoint] of Object.entries(BREAKPOINTS)) {
    if (breakpoint < width || breakpoint < height) variants.push([key, { width: breakpoint, height: breakpoint }]);
  }
  for (const [key, options] of variants) {
    const { target, info } = await resizeVariant(converted.filepath, animated, options, directory, `${key}-${row.id}`);
    const variantHash = `${key}_${hash}`;
    const variantKey = siblingKey(mainKey, `${variantHash}.webp`);
    objects.push({ key: variantKey, file: target });
    formats[key] = {
      ext: ".webp",
      url: withKey(row.url, variantKey),
      hash: variantHash,
      mime: "image/webp",
      name: `${key}_${name}`,
      path: null,
      size: kb(info.size),
      width: info.width,
      height: info.pageHeight ?? info.height,
      sizeInBytes: info.size,
    };
  }
  return {
    animated,
    beforeBytes: source.length,
    afterBytes: converted.sizeInBytes,
    objects,
    fields: {
      url: withKey(row.url, mainKey),
      ext: ".webp",
      mime: "image/webp",
      size: kb(converted.sizeInBytes),
      hash,
      name,
      width,
      height,
      formats,
    },
  };
};

const pickRow = (row) => Object.fromEntries(ROW_FIELDS.map((field) => [field, field === "formats" ? parseFormats(row[field]) : row[field]]));

const rowValues = (fields, now) => ({
  ...fields,
  formats: JSON.stringify(fields.formats ?? null),
  updated_at: now(),
});

const loadManifest = async (storage) => {
  const body = await storage.read(MANIFEST_KEY);
  if (!body) return { version: 1, entries: {} };
  return JSON.parse(body.toString("utf8"));
};

const saveManifest = (storage, manifest) =>
  storage.write(MANIFEST_KEY, Buffer.from(JSON.stringify(manifest, null, 2)), "application/json");

const candidateRows = async (db, table, { ids = [], limit = null } = {}) => {
  let query = db(table)
    .select("id", ...ROW_FIELDS)
    .whereIn("mime", [...CONVERTIBLE_MIMES])
    .whereNot("mime", "image/jpeg")
    .orderBy("id");
  if (ids.length) query = query.whereIn("id", ids);
  if (limit) query = query.limit(limit);
  return query;
};

/**
 * Converts PNG, GIF and TIFF media to WebP. A dry run only reads; an applied run copies every old
 * object to the backup prefix and records it in the manifest before it writes anything new, then
 * points the same file row at the WebP files. Old objects stay where they are.
 */
const convertMedia = async ({ db, table = "files", storage, apply = false, ids, limit, now = () => new Date(), log = () => {} }) => {
  const rows = await candidateRows(db, table, { ids, limit });
  const manifest = apply ? await loadManifest(storage) : null;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "webp-media-"));
  const report = { scanned: rows.length, converted: [], skipped: [], failed: [], beforeKB: 0, afterKB: 0 };
  try {
    for (const row of rows) {
      try {
        const source = await storage.read(keyOf(row.url), row.url);
        if (!source) throw new Error("the original object is missing");
        const result = await convertRow(row, source, directory);
        if (result.skipped) {
          report.skipped.push({ id: row.id, name: row.name, mime: row.mime, reason: result.skipped });
          continue;
        }
        report.beforeKB += kb(result.beforeBytes);
        report.afterKB += kb(result.afterBytes);
        const line = { id: row.id, name: row.name, mime: row.mime, animated: result.animated, beforeKB: kb(result.beforeBytes), afterKB: kb(result.afterBytes) };
        if (!apply) {
          report.converted.push(line);
          continue;
        }

        const backup = oldKeysOf(row).map((key) => ({ key, backup: `${BACKUP_PREFIX}/${key}` }));
        for (const { key, backup: target } of backup) await storage.copy(key, target);
        manifest.entries[row.id] ??= { id: row.id, before: pickRow(row), backup };
        manifest.entries[row.id].after = null;
        await saveManifest(storage, manifest);

        for (const object of result.objects) {
          await storage.write(object.key, fs.readFileSync(object.file), "image/webp");
        }
        await db(table).where({ id: row.id }).update(rowValues(result.fields, now));
        manifest.entries[row.id].after = result.fields;
        await saveManifest(storage, manifest);
        report.converted.push(line);
        log(`converted ${row.id} ${row.name}: ${line.beforeKB} KB -> ${line.afterKB} KB`);
      } catch (error) {
        report.failed.push({ id: row.id, name: row.name, error: error?.message ?? String(error) });
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  report.beforeKB = Math.round(report.beforeKB * 100) / 100;
  report.afterKB = Math.round(report.afterKB * 100) / 100;
  return report;
};

/** Points every converted row back at its original files, restoring any original object from the backup. */
const restoreMedia = async ({ db, table = "files", storage, ids = [], now = () => new Date() }) => {
  const manifest = await loadManifest(storage);
  const report = { restored: [], skipped: [] };
  for (const entry of Object.values(manifest.entries)) {
    if (ids.length && !ids.includes(entry.id)) continue;
    if (!entry.after) {
      report.skipped.push({ id: entry.id, reason: "never pointed at WebP files" });
      continue;
    }
    const row = await db(table).where({ id: entry.id }).first("id", "url");
    if (!row || row.url !== entry.after.url) {
      report.skipped.push({ id: entry.id, reason: "the file was changed after the conversion" });
      continue;
    }
    for (const { key, backup } of entry.backup) {
      if (!(await storage.exists(key))) await storage.copy(backup, key);
    }
    await db(table).where({ id: entry.id }).update(rowValues(entry.before, now));
    entry.restoredAt = now().toISOString();
    entry.after = null;
    report.restored.push(entry.id);
  }
  await saveManifest(storage, manifest);
  return report;
};

const streamToBuffer = async (body) => {
  if (!body) return null;
  if (typeof body.transformToByteArray === "function") return Buffer.from(await body.transformToByteArray());
  const chunks = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
};

/** The bucket the upload provider writes to, with the same credentials and ACL. */
const s3Storage = ({ client, bucket, acl, commands }) => {
  const { GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand } = commands;
  const missing = (error) => error?.name === "NoSuchKey" || error?.name === "NotFound" || error?.$metadata?.httpStatusCode === 404;
  return {
    async read(key) {
      try {
        return await streamToBuffer((await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body);
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async write(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, ...(acl && { ACL: acl }) }));
    },
    async copy(from, to) {
      const source = `${bucket}/${from.split("/").map(encodeURIComponent).join("/")}`;
      await client.send(new CopyObjectCommand({ Bucket: bucket, Key: to, CopySource: source, ...(acl && { ACL: acl }) }));
    },
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
      } catch (error) {
        if (missing(error)) return false;
        throw error;
      }
    },
  };
};

/** Reads objects through their public URLs, for a dry run without bucket credentials. */
const publicStorage = (fetchImpl = fetch) => ({
  async read(_key, url) {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  },
});

module.exports = {
  BACKUP_PREFIX,
  MANIFEST_KEY,
  convertMedia,
  convertRow,
  keyOf,
  loadManifest,
  parseArgs,
  publicStorage,
  restoreMedia,
  s3Storage,
};
