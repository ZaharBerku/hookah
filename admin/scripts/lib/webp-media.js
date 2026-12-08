"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const sharp = require("sharp");
const { convertToWebp, encodeAvifTwin, orientedSize } = require("../../src/media/webp-conversion");
const { BREAKPOINTS, WEBP_QUALITY, avifKey } = require("../../src/media/image-sizes");
const { limitReason, pixelLimit } = require("../../src/media/image-limits");
const { CACHE_CONTROL, freshHash } = require("../../src/media/replace-key");
const { BACKFILL_MIMES, CONVERT_MIMES, UsageError, needsBackfill, parseFormats } = require("./webp-candidates");

const BACKUP_DIRECTORY = "webp-conversion-backup";
const MANIFEST_VERSION = 2;
const PROVIDER = "aws-s3";
const THUMBNAIL = { width: 245, height: 156 };
const ROW_FIELDS = ["url", "ext", "mime", "size", "hash", "name", "width", "height", "formats"];
const RUN_LOCK = [815200, 417];
const CHANGED = "changed during the run";

class ObjectExistsError extends Error {
  constructor(key) {
    super(`the object ${key} already exists`);
    this.name = "ObjectExistsError";
  }
}

class RunLockedError extends Error {
  constructor() {
    super("another conversion or restore is running against this database; try again when it has finished");
    this.name = "RunLockedError";
  }
}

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
      if (Number(value) < 1) throw new UsageError("--limit takes a number of files from 1 up");
      args.limit = Number(value);
      i += 1;
    } else if (flag === "--id" && /^\d+(,\d+)*$/.test(value ?? "")) {
      args.ids.push(...value.split(",").map(Number));
      i += 1;
    } else {
      throw new UsageError(`unknown or incomplete argument: ${flag}`);
    }
  }
  if (args.restore && args.backfill) throw new UsageError("--restore and --backfill exclude each other");
  return args;
};

const kb = (bytes) => Math.round((bytes / 1000) * 100) / 100;
const message = (error) => error?.message ?? String(error);

const rootOf = (rootPath) => String(rootPath ?? "").replace(/^\/+|\/+$/g, "");

const layoutOf = (rootPath) => {
  const root = rootOf(rootPath);
  const prefix = `${root ? `${root}/` : ""}${BACKUP_DIRECTORY}/`;
  return {
    root,
    prefix,
    manifest: `${prefix}manifest.json`,
    entries: `${prefix}entries/`,
    entry: (id) => `${prefix}entries/${id}.json`,
    backup: (key) => `${prefix}objects/${key}`,
  };
};

const cleanSegment = (value) =>
  value ? String(value).replace(/\.\./g, "").replace(/^\/+|\/+$/g, "").replace(/\/+/g, "/") : "";

// The aws-s3 provider's object key: Strapi deletes a file's objects by this key, not by its URL.
const providerKey = ({ hash, ext, path: folder }, rootPath) => {
  const directories = [rootOf(rootPath), cleanSegment(folder)].filter(Boolean).map((part) => `${part}/`);
  return `${directories.join("")}${cleanSegment(hash)}${ext ? String(ext).replace(/[^a-zA-Z0-9.]/g, "") : ""}`;
};

const isVirtualHosted = (parsed, bucket) => parsed.hostname.toLowerCase().startsWith(`${bucket.toLowerCase()}.`);

const bucketKeyOf = (url, bucket) => {
  let parsed;
  let key;
  try {
    parsed = new URL(url);
    key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  } catch {
    return null;
  }
  if (isVirtualHosted(parsed, bucket)) return key;
  return key.startsWith(`${bucket}/`) ? key.slice(bucket.length + 1) : null;
};

const urlFor = (rowUrl, key, bucket) => {
  const parsed = new URL(rowUrl);
  const encoded = key.split("/").map(encodeURIComponent).join("/");
  parsed.pathname = `/${isVirtualHosted(parsed, bucket) ? "" : `${encodeURIComponent(bucket)}/`}${encoded}`;
  return parsed.toString();
};

const webpName = (name) =>
  typeof name === "string" ? `${name.replace(/\.(png|gif|jpe?g|tiff?)$/i, "")}.webp` : name;

const avifName = (name) => (typeof name === "string" ? `${name.replace(/\.[^.]+$/, "")}.avif` : name);

const formatEntry = ({ rowUrl, bucket, root, hash, name, mime, ext, info, folder = null }) => {
  const key = providerKey({ hash, ext, path: folder }, root);
  return {
    key,
    format: {
      ext,
      url: urlFor(rowUrl, key, bucket),
      hash,
      mime,
      name,
      path: folder,
      size: kb(info.size),
      width: info.width,
      height: info.pageHeight ?? info.height,
      sizeInBytes: info.size,
    },
  };
};

const buildVariants = async ({ base, source, sourceSize, animated, hash, name, rowUrl, bucket, root, directory, keep = new Set() }) => {
  const sizes = [];
  if (!keep.has("thumbnail") && (base.width > THUMBNAIL.width || base.height > THUMBNAIL.height)) sizes.push(["thumbnail", THUMBNAIL]);
  for (const [key, breakpoint] of Object.entries(BREAKPOINTS)) {
    if (!keep.has(key) && (breakpoint < base.width || breakpoint < base.height)) sizes.push([key, { width: breakpoint, height: breakpoint }]);
  }
  const objects = [];
  const formats = {};
  for (const [key, box] of sizes) {
    const webpPath = path.join(directory, `${key}.webp`);
    let pipeline = sharp(base.filepath, { animated, limitInputPixels: pixelLimit(animated) });
    if (!animated) pipeline = pipeline.rotate();
    const webp = await pipeline.resize({ ...box, fit: "inside" }).webp({ quality: WEBP_QUALITY }).toFile(webpPath);
    const webpEntry = formatEntry({ rowUrl, bucket, root, hash: `${key}_${hash}`, name: `${key}_${name}`, mime: "image/webp", ext: ".webp", info: webp });
    objects.push({ key: webpEntry.key, file: webpPath, mime: "image/webp" });
    formats[key] = webpEntry.format;
    if (animated || key === "thumbnail") continue;
    const avifPath = path.join(directory, `${key}.avif`);
    const avif = await encodeAvifTwin({ source, sourceSize, webp: { width: webpEntry.format.width, height: webpEntry.format.height, size: webp.size }, filepath: avifPath });
    if (!avif) continue;
    const avifEntry = formatEntry({ rowUrl, bucket, root, hash: `avif_${key}_${hash}`, name: `${key}_${avifName(name)}`, mime: "image/avif", ext: ".avif", info: avif });
    objects.push({ key: avifEntry.key, file: avifPath, mime: "image/avif" });
    formats[avifKey(key)] = avifEntry.format;
  }
  return { objects, formats };
};

const objectBytes = (objects) => objects.reduce((sum, object) => sum + fs.statSync(object.file).size, 0);

const formatsBytes = (formats) =>
  Object.values(parseFormats(formats)).reduce((sum, format) => sum + (Number(format?.size) || 0) * 1000, 0);

const planRow = async ({ row, source, directory, backfill, bucket, root, newHash }) => {
  const original = path.join(directory, "source");
  fs.writeFileSync(original, source);
  const metadata = await sharp(original, { animated: true, limitInputPixels: false }).metadata();
  const tooLarge = limitReason(metadata);
  if (tooLarge) return { skipped: tooLarge };
  const animated = (metadata.pages ?? 1) > 1;
  const sourceSize = orientedSize(metadata);
  const turned = !animated && (metadata.orientation ?? 1) > 1;
  const hash = newHash(row.hash);

  if (backfill) {
    const existing = parseFormats(row.formats);
    const hasWidths = Object.keys(existing).some((key) => key in BREAKPOINTS);
    const { objects, formats } = hasWidths ? { objects: [], formats: {} } : await buildVariants({
      base: { filepath: original, ...sourceSize },
      source: original,
      sourceSize,
      animated,
      hash,
      name: row.name,
      rowUrl: row.url,
      bucket,
      root,
      directory,
      keep: new Set(Object.keys(existing)),
    });
    for (const [key, format] of Object.entries(existing)) {
      if (animated || !(key in BREAKPOINTS) || existing[avifKey(key)] || !format?.url || !format.width || !format.height) continue;
      const avifPath = path.join(directory, `${key}-twin.avif`);
      const webpBytes = format.sizeInBytes ?? (Number(format.size) || 0) * 1000;
      const avif = await encodeAvifTwin({ source: original, sourceSize, webp: { width: format.width, height: format.height, size: webpBytes }, filepath: avifPath });
      if (!avif) continue;
      const entry = formatEntry({ rowUrl: row.url, bucket, root, hash: `avif_${key}_${hash}`, name: `${key}_${avifName(row.name)}`, mime: "image/avif", ext: ".avif", info: avif, folder: format.path ?? null });
      objects.push({ key: entry.key, file: avifPath, mime: "image/avif" });
      formats[avifKey(key)] = entry.format;
    }
    if (objects.length === 0) return { skipped: "nothing to add" };
    const addedBytes = objectBytes(objects);
    const fields = { formats: { ...existing, ...formats }, ...(turned && { width: sourceSize.width, height: sourceSize.height }) };
    return { animated, objects, beforeBytes: 0, afterBytes: addedBytes, addedBytes, fields };
  }

  const converted = await convertToWebp({ filepath: original, hash, tmpWorkingDirectory: directory, sizeInBytes: source.length, name: row.name, ext: row.ext });
  if (!converted || converted.sizeInBytes >= source.length) return { skipped: "WebP is not smaller than the source" };
  const name = webpName(row.name);
  const main = formatEntry({ rowUrl: row.url, bucket, root, hash, name, mime: "image/webp", ext: ".webp", info: { size: converted.sizeInBytes, width: converted.width, height: converted.height } });
  const variants = await buildVariants({
    base: { filepath: converted.filepath, width: converted.width, height: converted.height },
    source: original,
    sourceSize,
    animated,
    hash,
    name,
    rowUrl: row.url,
    bucket,
    root,
    directory,
  });
  const objects = [{ key: main.key, file: converted.filepath, mime: "image/webp" }, ...variants.objects];
  const addedBytes = objectBytes(objects);
  return {
    animated,
    objects,
    beforeBytes: source.length + formatsBytes(row.formats),
    afterBytes: addedBytes,
    addedBytes,
    fields: {
      url: main.format.url,
      ext: ".webp",
      mime: "image/webp",
      size: main.format.size,
      hash,
      name,
      width: converted.width,
      height: converted.height,
      formats: variants.formats,
    },
  };
};

const pickRow = (row) =>
  Object.fromEntries(ROW_FIELDS.map((field) => [field, field === "formats" ? (row.formats == null ? null : parseFormats(row.formats)) : row[field] ?? null]));

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
};

const sameJson = (a, b) => JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));

const sameFile = (row, state) =>
  Boolean(state) && row.url === state.url && row.hash === state.hash && sameJson(pickRow(row).formats, state.formats);

const rowValues = (fields, now) => ({
  ...fields,
  ...("formats" in fields && { formats: fields.formats == null ? null : JSON.stringify(fields.formats) }),
  updated_at: now(),
});

// Matches the row as it was read; an update that finds no such row changed nothing.
const unchanged = (query, row) => {
  query.where({ id: row.id, url: row.url, hash: row.hash });
  return row.name == null ? query.whereNull("name") : query.where({ name: row.name });
};

const isPostgres = (db) => ["pg", "postgres", "postgresql"].includes(db.client?.config?.client) || db.client?.dialect === "postgresql";

const databaseIdentity = async (db) => {
  const settings = db.client?.connectionSettings ?? {};
  if (!isPostgres(db)) return { name: String(settings.filename ?? "sqlite"), host: "local" };
  const { rows } = await db.raw("select current_database() as name");
  let host = settings.host ?? null;
  if (settings.connectionString) {
    try {
      const parsed = new URL(settings.connectionString);
      host = parsed.hostname || parsed.searchParams.get("host") || host;
    } catch {}
  }
  return { name: rows[0].name, host: host || "localhost" };
};

const localLocks = new WeakSet();

/** Holds a lock only one run per database can have; a crashed run's lock ends with its session. */
const acquireRunLock = async (db) => {
  if (!isPostgres(db)) {
    if (localLocks.has(db)) throw new RunLockedError();
    localLocks.add(db);
    return async () => {
      localLocks.delete(db);
    };
  }
  const connection = await db.client.acquireConnection();
  let locked = false;
  try {
    const { rows } = await connection.query("select pg_try_advisory_lock($1, $2) as locked", RUN_LOCK);
    locked = rows[0].locked === true;
  } finally {
    if (!locked) await db.client.releaseConnection(connection);
  }
  if (!locked) throw new RunLockedError();
  return async () => {
    try {
      await connection.query("select pg_advisory_unlock($1, $2)", RUN_LOCK);
    } finally {
      await db.client.releaseConnection(connection);
    }
  };
};

const readJson = async (storage, key) => {
  const body = await storage.read(key);
  return body ? JSON.parse(body.toString("utf8")) : null;
};

const putJson = (storage, key, value, extra = {}) =>
  storage.put(key, Buffer.from(JSON.stringify(value, null, 2)), { contentType: "application/json", visibility: "private", ...extra });

/** The manifest names the database and bucket its entries belong to; another target is refused. */
const checkManifest = async ({ storage, layout, target }) => {
  const manifest = await readJson(storage, layout.manifest);
  if (!manifest) return null;
  if (manifest.version !== MANIFEST_VERSION) {
    throw new Error(`${layout.manifest} was written by an older version of this tool (possibly from another environment); move it aside before running`);
  }
  const same =
    manifest.database?.name === target.database.name &&
    manifest.database?.host === target.database.host &&
    manifest.bucket === target.bucket &&
    rootOf(manifest.rootPath) === target.rootPath;
  if (!same) {
    throw new Error(
      `the backup at ${layout.prefix} belongs to database ${manifest.database?.name} on ${manifest.database?.host} (bucket ${manifest.bucket}), ` +
        `but this run is connected to ${target.database.name} on ${target.database.host} (bucket ${target.bucket}); refusing to run`
    );
  }
  return manifest;
};

const prepare = async ({ db, storage, bucket, rootPath, apply }) => {
  const layout = layoutOf(rootPath);
  const target = { database: await databaseIdentity(db), bucket, rootPath: layout.root };
  const release = apply ? await acquireRunLock(db) : async () => {};
  let found;
  try {
    if (apply || storage.list) found = await checkManifest({ storage, layout, target });
  } catch (error) {
    await release();
    throw error;
  }
  let created = Boolean(found);
  // Written before the first entry, so a run that changes nothing leaves no trace.
  const ensureManifest = async () => {
    if (created) return;
    await putJson(storage, layout.manifest, { version: MANIFEST_VERSION, ...target, createdAt: new Date().toISOString() }, { ifAbsent: true });
    created = true;
  };
  return { layout, release, ensureManifest };
};

const readRow = (db, table, id) => db(table).where({ id }).first("id", "provider", ...ROW_FIELDS);

const skipReason = ({ row, backfill, bucket, root }) => {
  const mimes = backfill ? BACKFILL_MIMES : CONVERT_MIMES;
  if (!mimes.includes(row.mime) || (backfill && !needsBackfill(row))) return CHANGED;
  if (row.provider && row.provider !== PROVIDER) return `stored by the ${row.provider} provider`;
  const key = bucketKeyOf(row.url, bucket);
  if (key === null) return `not stored in the bucket ${bucket}`;
  if (key !== providerKey(row, root)) return "its object key does not follow the upload provider's layout";
  return null;
};

const oldObjectsOf = (row, bucket) => {
  const objects = [{ key: bucketKeyOf(row.url, bucket), mime: row.mime }];
  for (const format of Object.values(parseFormats(row.formats))) {
    const variants = format?.url ? [format] : Object.values(format ?? {}).filter((nested) => nested?.url);
    for (const variant of variants) objects.push({ key: bucketKeyOf(variant.url, bucket), mime: variant.mime });
  }
  return objects.filter(({ key }) => key);
};

const summarize = (report) => {
  const skipped = {};
  for (const { reason } of report.skipped) skipped[reason] = (skipped[reason] ?? 0) + 1;
  return {
    converted: report.converted.length,
    skipped,
    failed: report.failed.length,
    bytesBefore: Math.round(report.beforeKB * 1000),
    bytesAfter: Math.round(report.afterKB * 1000),
  };
};

// An applied run records the planned row before writing, only creates objects (never overwrites or
// deletes one) and changes a row only while it is still as it was read.
const convertMedia = async ({
  db,
  table = "files",
  storage,
  bucket = storage.bucket,
  rootPath = "",
  apply = false,
  backfill = false,
  ids = [],
  limit = null,
  now = () => new Date(),
  log = () => {},
  shouldStop = () => false,
  newHash = freshHash,
}) => {
  const mode = backfill ? "backfill" : "convert";
  const { layout, release, ensureManifest } = await prepare({ db, storage, bucket, rootPath, apply });
  const run = randomBytes(4).toString("hex");
  const report = { mode, dryRun: !apply, scanned: 0, converted: [], skipped: [], failed: [], stopped: false, beforeKB: 0, afterKB: 0, addedKB: 0, avifFiles: 0 };
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "webp-media-"));
  try {
    let query = db(table).select("id", "mime", "formats").whereIn("mime", backfill ? BACKFILL_MIMES : CONVERT_MIMES).orderBy("id");
    if (ids.length) query = query.whereIn("id", ids);
    const candidates = (await query).filter((row) => !backfill || needsBackfill(row));
    report.scanned = candidates.length;
    const entryIds = !ids.length && storage.list ? new Set(await listEntryIds(storage, layout)) : new Set();

    for (const candidate of candidates) {
      if (limit && report.converted.length >= limit) break;
      if (shouldStop()) {
        report.stopped = true;
        break;
      }
      const directory = fs.mkdtempSync(path.join(workspace, `${candidate.id}-`));
      let row = candidate;
      try {
        row = (await readRow(db, table, candidate.id)) ?? candidate;
        const reason = row === candidate ? CHANGED : skipReason({ row, backfill, bucket, root: layout.root });
        if (reason) {
          report.skipped.push({ id: row.id, name: row.name, mime: row.mime, reason });
          continue;
        }
        const earlier = entryIds.has(row.id) ? (await readJson(storage, layout.entry(row.id)))?.skipped?.[mode] : null;
        if (earlier?.hash === row.hash) {
          report.skipped.push({ id: row.id, name: row.name, mime: row.mime, reason: `skipped in an earlier run: ${earlier.reason}` });
          continue;
        }
        const source = await storage.read(bucketKeyOf(row.url, bucket), row.url);
        if (!source) throw new Error("the original object is missing");
        const plan = await planRow({ row, source, directory, backfill, bucket, root: layout.root, newHash });
        if (plan.skipped) {
          const line = { id: row.id, name: row.name, mime: row.mime, reason: plan.skipped };
          if (apply) {
            await ensureManifest();
            await recordSkip({ storage, layout, row, mode, reason: plan.skipped, now }).catch((error) => {
              line.warning = `the skip was not recorded, so a later run looks at this file again (${message(error)})`;
            });
          }
          report.skipped.push(line);
          continue;
        }
        const line = {
          id: row.id,
          name: row.name,
          mime: row.mime,
          animated: plan.animated,
          beforeKB: kb(plan.beforeBytes),
          afterKB: kb(plan.afterBytes),
          addedKB: kb(plan.addedBytes),
          files: plan.objects.length,
        };
        if (apply) {
          await ensureManifest();
          const outcome = await applyPlan({ db, table, storage, layout, bucket, row, plan, mode, run, now });
          if (outcome.changed) {
            report.skipped.push({ id: row.id, name: row.name, mime: row.mime, reason: CHANGED });
            continue;
          }
          if (outcome.warning) line.warning = outcome.warning;
          log(`${mode} ${row.id} ${row.name}: ${line.beforeKB} KB -> ${line.afterKB} KB`);
        }
        report.converted.push(line);
        report.beforeKB += line.beforeKB;
        report.afterKB += line.afterKB;
        report.addedKB += line.addedKB;
        report.avifFiles += plan.objects.filter((object) => object.mime === "image/avif").length;
      } catch (error) {
        report.failed.push({ id: row.id, name: row.name, error: message(error) });
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    await release();
  }
  for (const field of ["beforeKB", "afterKB", "addedKB"]) report[field] = Math.round(report[field] * 100) / 100;
  report.summary = summarize(report);
  return report;
};

// Skips that encoding decided are kept per row and mode, so later batches pass over the same file
// without encoding it again; --id looks at it anew.
const recordSkip = async ({ storage, layout, row, mode, reason, now }) => {
  const entry = (await readJson(storage, layout.entry(row.id))) ?? { id: row.id, backup: [], steps: [] };
  entry.skipped = { ...entry.skipped, [mode]: { hash: row.hash, reason, at: now().toISOString() } };
  await putJson(storage, layout.entry(row.id), entry);
};

const applyPlan = async ({ db, table, storage, layout, bucket, row, plan, mode, run, now }) => {
  const entry = (await readJson(storage, layout.entry(row.id))) ?? { id: row.id, backup: [], steps: [] };
  entry.original ??= pickRow(row);
  if (mode === "convert") {
    const saved = new Set(entry.backup.map(({ key }) => key));
    for (const { key, mime } of oldObjectsOf(row, bucket)) {
      if (saved.has(key)) continue;
      saved.add(key);
      if (!(await storage.exists(key))) {
        entry.backup.push({ key, backup: null, missing: true });
        continue;
      }
      await storage.copy(key, layout.backup(key), { contentType: mime, visibility: "private" });
      entry.backup.push({ key, backup: layout.backup(key), mime: mime ?? null });
    }
  }
  const step = {
    mode,
    run,
    startedAt: now().toISOString(),
    before: pickRow(row),
    after: { ...pickRow(row), ...plan.fields },
    objects: plan.objects.map(({ key }) => key),
    status: "planned",
  };
  entry.steps.push(step);
  await putJson(storage, layout.entry(row.id), entry);

  try {
    for (const object of plan.objects) {
      await storage.put(object.key, fs.readFileSync(object.file), { contentType: object.mime, visibility: "public", ifAbsent: true });
    }
  } catch (error) {
    step.status = "failed";
    step.after = null;
    step.error = message(error);
    await putJson(storage, layout.entry(row.id), entry).catch(() => {});
    throw error;
  }
  let count;
  try {
    count = await unchanged(db(table), row).update(rowValues(plan.fields, now));
  } catch (error) {
    step.status = "unknown";
    step.error = message(error);
    await putJson(storage, layout.entry(row.id), entry).catch(() => {});
    throw error;
  }
  if (count !== 1) {
    step.status = CHANGED;
    step.after = null;
    await putJson(storage, layout.entry(row.id), entry);
    return { changed: true };
  }
  step.status = "applied";
  step.appliedAt = now().toISOString();
  try {
    await putJson(storage, layout.entry(row.id), entry);
  } catch (error) {
    return { warning: `the row was changed but its entry still reads "planned" (${message(error)}); --restore accepts it` };
  }
  return {};
};

const listEntryIds = async (storage, layout) =>
  (await storage.list(layout.entries))
    .map((key) => /\/(\d+)\.json$/.exec(key)?.[1])
    .filter(Boolean)
    .map(Number)
    .sort((a, b) => a - b);

// The state the tool left the row in: the last step that may have reached the database.
const expectedStates = (entry) => {
  const last = entry.steps.filter((step) => step.after).at(-1);
  if (!last) return [];
  return last.status === "applied" ? [last.after] : [last.after, last.before];
};

const restoreEntry = async ({ db, table, storage, layout, entry, apply, now, run }) => {
  const row = await readRow(db, table, entry.id);
  if (!row) return { skipped: "the file was deleted" };
  const changed = entry.original && entry.steps.some((step) => step.after);
  if (!changed) return { skipped: "the file was never changed" };
  // Checked first: a restore that stopped between the row update and the entry save left the row as the original.
  if (sameFile(row, entry.original)) return { skipped: "already restored" };
  const expected = expectedStates(entry).find((state) => sameFile(row, state));
  if (!expected) return { skipped: "the file was changed after the conversion" };
  if (!apply) return { restored: true };

  for (const { key, backup, missing, mime } of entry.backup) {
    if (missing || (await storage.exists(key))) continue;
    try {
      await storage.copy(backup, key, { contentType: mime ?? undefined, visibility: "public", ifAbsent: true });
    } catch (error) {
      if (!(error instanceof ObjectExistsError)) throw error;
    }
  }
  const target = { ...entry.original, name: row.name === expected.name ? entry.original.name : row.name };
  const count = await unchanged(db(table), row).update(rowValues(target, now));
  if (count !== 1) return { skipped: CHANGED };
  entry.steps.push({ mode: "restore", run, startedAt: now().toISOString(), before: pickRow(row), after: target, objects: [], status: "applied" });
  await putJson(storage, layout.entry(entry.id), entry);
  return { restored: true };
};

// A row an editor replaced since is left alone, and a name an editor gave it is kept.
const restoreMedia = async ({ db, table = "files", storage, bucket = storage.bucket, rootPath = "", apply = false, ids = [], limit = null, now = () => new Date(), log = () => {}, shouldStop = () => false }) => {
  const { layout, release } = await prepare({ db, storage, bucket, rootPath, apply });
  const run = randomBytes(4).toString("hex");
  const report = { mode: "restore", dryRun: !apply, restored: [], skipped: [], failed: [], stopped: false };
  try {
    for (const id of await listEntryIds(storage, layout)) {
      if (ids.length && !ids.includes(id)) continue;
      if (limit && report.restored.length >= limit) break;
      if (shouldStop()) {
        report.stopped = true;
        break;
      }
      try {
        const entry = await readJson(storage, layout.entry(id));
        const outcome = await restoreEntry({ db, table, storage, layout, entry, apply, now, run });
        if (outcome.restored) {
          report.restored.push(id);
          if (apply) log(`restored ${id}`);
        } else report.skipped.push({ id, reason: outcome.skipped });
      } catch (error) {
        report.failed.push({ id, error: message(error) });
      }
    }
  } finally {
    await release();
  }
  return report;
};

const streamToBuffer = async (body) => {
  if (!body) return null;
  if (typeof body.transformToByteArray === "function") return Buffer.from(await body.transformToByteArray());
  const chunks = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
};

const s3ClientConfig = ({ region, credentials, endpoint, forcePathStyle, timeouts = {} }) => ({
  region,
  credentials,
  ...(endpoint && { endpoint, forcePathStyle }),
  maxAttempts: timeouts.maxAttempts ?? 4,
  requestHandler: {
    connectionTimeout: timeouts.connection ?? 5_000,
    socketTimeout: timeouts.socket ?? 30_000,
    requestTimeout: timeouts.request ?? 120_000,
    throwOnRequestTimeout: true,
  },
});

// Public objects get the provider's ACL and the year-long cache header; backups and entries stay private.
const s3Storage = ({ client, bucket, acl, commands, pageSize }) => {
  const { GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand, ListObjectsV2Command } = commands;
  const missing = (error) => error?.name === "NoSuchKey" || error?.name === "NotFound" || error?.$metadata?.httpStatusCode === 404;
  const preconditionFailed = (error) => error?.name === "PreconditionFailed" || error?.$metadata?.httpStatusCode === 412;
  const access = (visibility) =>
    visibility === "public" ? { ...(acl && { ACL: acl }), CacheControl: CACHE_CONTROL } : { ...(acl && { ACL: "private" }) };
  return {
    bucket,
    async read(key) {
      try {
        return await streamToBuffer((await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body);
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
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
    async list(prefix) {
      const keys = [];
      let token;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token, ...(pageSize && { MaxKeys: pageSize }) }));
        keys.push(...(page.Contents ?? []).map(({ Key }) => Key));
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return keys;
    },
    async put(key, body, { contentType, visibility = "private", ifAbsent = false } = {}) {
      try {
        await client.send(
          new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, ...access(visibility), ...(ifAbsent && { IfNoneMatch: "*" }) })
        );
      } catch (error) {
        if (ifAbsent && preconditionFailed(error)) throw new ObjectExistsError(key);
        throw error;
      }
    },
    async copy(from, to, { contentType, visibility = "private", ifAbsent = false } = {}) {
      const source = `${bucket}/${from.split("/").map(encodeURIComponent).join("/")}`;
      try {
        await client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            Key: to,
            CopySource: source,
            MetadataDirective: "REPLACE",
            ...(contentType && { ContentType: contentType }),
            ...access(visibility),
            ...(ifAbsent && { IfNoneMatch: "*" }),
          })
        );
      } catch (error) {
        if (ifAbsent && preconditionFailed(error)) throw new ObjectExistsError(to);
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

const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

// The first signal stops after the current file; a second one exits at once, and the database
// releases the run lock with the session. A closed terminal (SIGHUP) must not crash later writes.
const stopOnSignals = ({ processRef = process, exit = (code) => process.exit(code), log = (line) => console.error(line) } = {}) => {
  let requested = false;
  const ignore = () => {};
  const onSignal = (signal) => {
    if (signal === "SIGHUP") for (const stream of [processRef.stdout, processRef.stderr]) stream?.on?.("error", ignore);
    if (requested) return exit(SIGNAL_EXIT_CODES[signal]);
    requested = true;
    log(`${signal}: finishing the current file, then stopping`);
  };
  for (const signal of Object.keys(SIGNAL_EXIT_CODES)) processRef.on(signal, onSignal);
  return {
    shouldStop: () => requested,
    dispose: () => {
      for (const signal of Object.keys(SIGNAL_EXIT_CODES)) processRef.off(signal, onSignal);
    },
  };
};

const configureSharp = (env = process.env) => {
  sharp.cache(false);
  sharp.concurrency(Number.parseInt(env.VIPS_CONCURRENCY, 10) || 1);
};

module.exports = {
  ObjectExistsError,
  RUN_LOCK,
  RunLockedError,
  acquireRunLock,
  bucketKeyOf,
  configureSharp,
  convertMedia,
  layoutOf,
  parseArgs,
  providerKey,
  publicStorage,
  restoreMedia,
  s3ClientConfig,
  s3Storage,
  stopOnSignals,
};
