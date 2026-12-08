"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");
const { convertToWebp } = require("../../src/media/webp-conversion");
const { AVIF_OPTIONS, BREAKPOINTS, WEBP_QUALITY, avifKey } = require("../../src/media/image-sizes");
const { UsageError, parseFormats } = require("./webp-candidates");
const { CACHE_CONTROL } = require("../../src/media/replace-key");

const BACKUP_PREFIX = "webp-conversion-backup";
const MANIFEST_KEY = `${BACKUP_PREFIX}/manifest.json`;
const THUMBNAIL = { width: 245, height: 156 };
const CONVERT_MIMES = ["image/png", "image/gif", "image/tiff"];
const BACKFILL_MIMES = ["image/jpeg", "image/webp"];
const ROW_FIELDS = ["url", "ext", "mime", "size", "hash", "name", "width", "height", "formats"];

const parseArgs = (argv) => {
  const args = { apply: false, restore: false, refresh: false, backfill: false, limit: null, ids: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--apply") args.apply = true;
    else if (flag === "--restore") args.restore = true;
    else if (flag === "--refresh") args.refresh = true;
    else if (flag === "--backfill") args.backfill = true;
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

const formatEntry = (rowUrl, key, hash, name, mime, ext, info) => ({
  ext,
  url: withKey(rowUrl, key),
  hash,
  mime,
  name,
  path: null,
  size: kb(info.size),
  width: info.width,
  height: info.pageHeight ?? info.height,
  sizeInBytes: info.size,
});

/**
 * The thumbnail and every storefront width as WebP, each with a smaller AVIF twin made from the
 * source, the same set an upload gets. Widths are never wider than the base image.
 */
const buildVariants = async ({ base, source, animated, hash, name, mainKey, rowUrl, directory, id }) => {
  const { width, height } = base;
  const sizes = [];
  if (width > THUMBNAIL.width || height > THUMBNAIL.height) sizes.push(["thumbnail", THUMBNAIL]);
  for (const [key, breakpoint] of Object.entries(BREAKPOINTS)) {
    if (breakpoint < width || breakpoint < height) sizes.push([key, { width: breakpoint, height: breakpoint }]);
  }
  const objects = [];
  const formats = {};
  for (const [key, box] of sizes) {
    const webpPath = path.join(directory, `${key}-${id}.webp`);
    const webp = await sharp(base.filepath, { animated })
      .resize({ ...box, fit: "inside" })
      .webp({ quality: WEBP_QUALITY })
      .toFile(webpPath);
    const webpHash = `${key}_${hash}`;
    const webpKey = siblingKey(mainKey, `${webpHash}.webp`);
    objects.push({ key: webpKey, file: webpPath, mime: "image/webp" });
    formats[key] = formatEntry(rowUrl, webpKey, webpHash, `${key}_${name}`, "image/webp", ".webp", webp);
    if (animated || key === "thumbnail") continue;
    const avifPath = path.join(directory, `${key}-${id}.avif`);
    const avif = await sharp(source)
      .rotate()
      .resize({ width: webp.width, height: webp.pageHeight ?? webp.height, fit: "inside" })
      .avif(AVIF_OPTIONS)
      .toFile(avifPath);
    if (avif.size >= webp.size) continue;
    const avifHash = `avif_${webpHash}`;
    const avifObjectKey = siblingKey(mainKey, `${avifHash}.avif`);
    objects.push({ key: avifObjectKey, file: avifPath, mime: "image/avif" });
    formats[avifKey(key)] = formatEntry(rowUrl, avifObjectKey, avifHash, `${key}_${name.replace(/\.[^.]+$/, "")}.avif`, "image/avif", ".avif", avif);
  }
  return { objects, formats };
};

/**
 * Plans one media row in a temporary directory. PNG, GIF and TIFF get a WebP original; with
 * `backfill`, JPEG and WebP keep theirs. Both get the storefront widths and AVIF twins.
 */
const convertRow = async (row, source, directory, { backfill = false } = {}) => {
  const original = path.join(directory, `source-${row.id}`);
  fs.writeFileSync(original, source);
  const metadata = await sharp(original, { animated: true }).metadata();
  const animated = (metadata.pages ?? 1) > 1;
  const oldFormatsBytes = Object.values(parseFormats(row.formats)).reduce((sum, f) => sum + (Number(f?.size) || 0) * 1000, 0);

  if (backfill && hasStorefrontWidths(row)) {
    // An upload that stored WebP widths without AVIF only gets the twins, under keys not used yet.
    const formats = { ...parseFormats(row.formats) };
    const objects = [];
    for (const [key, format] of Object.entries(parseFormats(row.formats))) {
      if (!(key in BREAKPOINTS) || formats[avifKey(key)] || animated || !format?.url) continue;
      const avifPath = path.join(directory, `${key}-${row.id}.avif`);
      const avif = await sharp(original).rotate().resize({ width: format.width, height: format.height, fit: "inside" }).avif(AVIF_OPTIONS).toFile(avifPath);
      if (!format.size || avif.size >= format.size * 1000) continue;
      const avifHash = `avif_${format.hash}`;
      const objectKey = siblingKey(keyOf(format.url), `${avifHash}.avif`);
      objects.push({ key: objectKey, file: avifPath, mime: "image/avif" });
      formats[avifKey(key)] = formatEntry(row.url, objectKey, avifHash, `${key}_${row.name.replace(/\.[^.]+$/, "")}.avif`, "image/avif", ".avif", avif);
    }
    const addedBytes = objects.reduce((sum, object) => sum + fs.statSync(object.file).size, 0);
    return { animated, beforeBytes: source.length, afterBytes: source.length, addedBytes, objects, fields: { formats } };
  }

  if (backfill) {
    const base = { filepath: original, width: metadata.width, height: metadata.pageHeight ?? metadata.height };
    const mainKey = keyOf(row.url);
    const { objects, formats } = await buildVariants({ base, source: original, animated, hash: row.hash, name: row.name, mainKey, rowUrl: row.url, directory, id: row.id });
    const addedBytes = objects.reduce((sum, object) => sum + fs.statSync(object.file).size, 0);
    return { animated, beforeBytes: source.length, afterBytes: source.length, addedBytes, objects, fields: { formats } };
  }

  const converted = await convertToWebp({
    filepath: original,
    hash: `${row.hash}_webp`,
    tmpWorkingDirectory: directory,
    sizeInBytes: source.length,
    name: row.name,
    ext: row.ext,
  });
  if (!converted || converted.sizeInBytes >= source.length) return { skipped: "WebP is not smaller than the source" };

  const hash = `${row.hash}_webp`;
  const mainKey = siblingKey(keyOf(row.url), `${hash}.webp`);
  const name = webpName(row.name);
  const variants = await buildVariants({ base: converted, source: original, animated, hash, name, mainKey, rowUrl: row.url, directory, id: row.id });
  const objects = [{ key: mainKey, file: converted.filepath, mime: "image/webp" }, ...variants.objects];
  const addedBytes = objects.reduce((sum, object) => sum + fs.statSync(object.file).size, 0);
  return {
    animated,
    beforeBytes: source.length + oldFormatsBytes,
    afterBytes: addedBytes,
    addedBytes,
    objects,
    fields: {
      url: withKey(row.url, mainKey),
      ext: ".webp",
      mime: "image/webp",
      size: kb(converted.sizeInBytes),
      hash,
      name,
      width: converted.width,
      height: converted.height,
      formats: variants.formats,
    },
  };
};

const pickRow = (row) =>
  Object.fromEntries(
    ROW_FIELDS.map((field) => [field, field === "formats" && row.formats != null ? parseFormats(row.formats) : row[field]])
  );

const rowValues = (fields, now) => ({
  ...fields,
  formats: fields.formats == null ? null : JSON.stringify(fields.formats),
  updated_at: now(),
});

const loadManifest = async (storage) => {
  const body = await storage.read(MANIFEST_KEY);
  if (!body) return { version: 1, entries: {} };
  return JSON.parse(body.toString("utf8"));
};

const saveManifest = (storage, manifest) =>
  storage.write(MANIFEST_KEY, Buffer.from(JSON.stringify(manifest, null, 2)), "application/json");

const hasStorefrontWidths = (row) => Object.keys(parseFormats(row.formats)).some((key) => key in BREAKPOINTS);
const hasAvif = (row) => Object.keys(parseFormats(row.formats)).some((key) => key.endsWith("_avif"));

const candidateRows = async (db, table, { ids = [], limit = null, backfill = false } = {}) => {
  let query = db(table)
    .select("id", ...ROW_FIELDS)
    .whereIn("mime", backfill ? BACKFILL_MIMES : CONVERT_MIMES)
    .orderBy("id");
  if (ids.length) query = query.whereIn("id", ids);
  const rows = (await query).filter((row) => !backfill || !hasStorefrontWidths(row) || !hasAvif(row));
  return limit ? rows.slice(0, limit) : rows;
};

/**
 * Converts PNG, GIF and TIFF media to WebP. A dry run only reads; an applied run copies every old
 * object to the backup prefix and records it in the manifest before it writes anything new, then
 * points the same file row at the WebP files. Old objects stay where they are.
 */
const convertMedia = async ({ db, table = "files", storage, apply = false, backfill = false, ids, limit, now = () => new Date(), log = () => {} }) => {
  const rows = await candidateRows(db, table, { ids, limit, backfill });
  const manifest = apply ? await loadManifest(storage) : null;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "webp-media-"));
  const report = { mode: backfill ? "backfill" : "convert", scanned: rows.length, converted: [], skipped: [], failed: [], beforeKB: 0, afterKB: 0, addedKB: 0, avifFiles: 0 };
  try {
    for (const row of rows) {
      try {
        const source = await storage.read(keyOf(row.url), row.url);
        if (!source) throw new Error("the original object is missing");
        const result = await convertRow(row, source, directory, { backfill });
        if (result.skipped) {
          report.skipped.push({ id: row.id, name: row.name, mime: row.mime, reason: result.skipped });
          continue;
        }
        report.beforeKB += kb(result.beforeBytes);
        report.addedKB += kb(result.addedBytes);
        report.avifFiles += result.objects.filter((object) => object.mime === "image/avif").length;
        report.afterKB += kb(result.afterBytes);
        const line = { id: row.id, name: row.name, mime: row.mime, animated: result.animated, beforeKB: kb(result.beforeBytes), afterKB: kb(result.afterBytes), addedKB: kb(result.addedBytes), files: result.objects.length };
        if (!apply) {
          report.converted.push(line);
          continue;
        }

        // A backfill adds new objects next to the old ones and overwrites nothing, so it needs no copies.
        const backup = backfill ? [] : oldKeysOf(row).map((key) => ({ key, backup: `${BACKUP_PREFIX}/${key}` }));
        for (const { key, backup: target } of backup) await storage.copy(key, target);
        manifest.entries[row.id] ??= { id: row.id, before: pickRow(row), backup };
        manifest.entries[row.id].after = null;
        await saveManifest(storage, manifest);

        for (const object of result.objects) {
          await storage.write(object.key, fs.readFileSync(object.file), object.mime);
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
  report.addedKB = Math.round(report.addedKB * 100) / 100;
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
    if (!row || row.url !== (entry.after.url ?? entry.before.url)) {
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
const s3Storage = ({ client, bucket, acl, commands, cacheControl = CACHE_CONTROL }) => {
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
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl, ...(acl && { ACL: acl }) })
      );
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
