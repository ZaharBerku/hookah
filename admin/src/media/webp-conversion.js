"use strict";

const fs = require("node:fs");
const os = require("node:os");
const { AsyncLocalStorage } = require("node:async_hooks");
const path = require("node:path");
const sharp = require("sharp");
const { errors, file: fileUtils } = require("@strapi/utils");
const { AVIF_OPTIONS, WEBP_QUALITY, avifKey } = require("./image-sizes");
const { ImageLimitError, limitReason, megapixels, pixelLimit } = require("./image-limits");
const { isPostgres, tableOf, withMimeExtensionOnReplace, withNewKeyOnReplace } = require("./replace-key");

const FILE = "plugin::upload.file";
const CONVERTIBLE_FORMATS = new Set(["jpeg", "png", "gif", "tiff"]);
const MAX_DIMENSION = 2000;
// In-request AVIF encodes, running or waiting; one more upload answers with WebP and gets AVIF later.
const MAX_AVIF_WAITING = 3;
const MAX_DEFERRED = 20;
const DEFERRED_TTL_MS = 15 * 60_000;

const readMetadata = async (filepath, sharpOptions) => {
  try {
    return await sharp(filepath, sharpOptions).metadata();
  } catch {
    return null;
  }
};

const isConvertible = (metadata) => Boolean(metadata && CONVERTIBLE_FORMATS.has(metadata.format));

const webpName = (name, ext) => {
  if (typeof name !== "string" || !ext || !name.toLowerCase().endsWith(ext.toLowerCase())) return name;
  return `${name.slice(0, -ext.length)}.webp`;
};

const orientedSize = (metadata) => {
  if ((metadata.pages ?? 1) > 1) return { width: metadata.width, height: metadata.pageHeight ?? metadata.height };
  return { width: metadata.autoOrient?.width ?? metadata.width, height: metadata.autoOrient?.height ?? metadata.height };
};

// Null for other formats, and when the WebP is not smaller and no EXIF orientation had to be applied.
const convertToWebp = async (file, { sharpOptions = {}, maxDimension = MAX_DIMENSION, quality = WEBP_QUALITY } = {}) => {
  if (!file?.filepath) return null;
  const metadata = await readMetadata(file.filepath, sharpOptions);
  if (!isConvertible(metadata)) return null;
  const tooLarge = limitReason(metadata);
  if (tooLarge) throw new ImageLimitError(tooLarge);

  const animated = (metadata.pages ?? 1) > 1;
  const frameHeight = metadata.pageHeight ?? metadata.height;
  const resized = metadata.width > maxDimension || frameHeight > maxDimension;
  // Keeping the original would leave every size made from it sideways.
  const reoriented = !animated && (metadata.orientation ?? 1) > 1;

  let pipeline = sharp(file.filepath, { ...sharpOptions, animated, limitInputPixels: pixelLimit(animated, sharpOptions.limitInputPixels) });
  // Animated GIFs carry no EXIF orientation, and rotate() would turn the frame strip.
  if (!animated) pipeline = pipeline.rotate();
  if (resized) {
    pipeline = pipeline.resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true });
  }

  const directory = file.tmpWorkingDirectory ?? path.dirname(file.filepath);
  const filepath = path.join(directory, `webp-${file.hash}`);
  const info = await pipeline.webp({ quality, effort: 4 }).toFile(filepath);

  const originalSize = file.sizeInBytes ?? fs.statSync(file.filepath).size;
  if (info.size >= originalSize && !reoriented) {
    fs.rmSync(filepath, { force: true });
    return null;
  }

  return {
    ...file,
    name: webpName(file.name, file.ext),
    ext: ".webp",
    mime: "image/webp",
    filepath,
    getStream: () => fs.createReadStream(filepath),
    width: info.width,
    height: info.pageHeight ?? info.height,
    size: fileUtils.bytesToKbytes(info.size),
    sizeInBytes: info.size,
    sourceFilepath: file.sourceFilepath ?? file.filepath,
  };
};

// A WebP made without the source's orientation would get a twin that shows something else.
const sameShape = (source, webp) =>
  Math.abs((source.height * webp.width) / source.width - webp.height) <= 1.5 ||
  Math.abs((source.width * webp.height) / source.height - webp.width) <= 1.5;

const encodeAvifTwin = async ({ source, sourceSize, webp, filepath, sharpOptions = {} }) => {
  if (!webp.width || !webp.height || !sameShape(sourceSize, webp)) return null;
  const info = await sharp(source, { ...sharpOptions, limitInputPixels: pixelLimit(false, sharpOptions.limitInputPixels) })
    .rotate()
    .resize({ width: webp.width, height: webp.height, fit: "fill" })
    .avif(AVIF_OPTIONS)
    .toFile(filepath);
  if (info.size >= webp.size) {
    fs.rmSync(filepath, { force: true });
    return null;
  }
  return info;
};

const avifName = (name) => (typeof name === "string" ? `${name.replace(/\.[^.]+$/, "")}.avif` : name);

const avifVariant = async ({ key, file: variant }, { source, sourceSize, directory, sharpOptions }) => {
  if (!variant?.hash) return null;
  const hash = `avif_${variant.hash}`;
  const filepath = path.join(directory ?? path.dirname(variant.filepath), hash);
  const size = variant.sizeInBytes ?? fs.statSync(variant.filepath).size;
  const info = await encodeAvifTwin({ source, sourceSize, webp: { width: variant.width, height: variant.height, size }, filepath, sharpOptions });
  if (!info) return null;
  return {
    key: avifKey(key),
    file: {
      name: avifName(variant.name),
      hash,
      ext: ".avif",
      mime: "image/avif",
      filepath,
      path: variant.path ?? null,
      getStream: () => fs.createReadStream(filepath),
      width: info.width,
      height: info.height,
      size: fileUtils.bytesToKbytes(info.size),
      sizeInBytes: info.size,
    },
  };
};

const avifSource = async (source, sharpOptions) => {
  const metadata = await sharp(source, { ...sharpOptions, animated: true, limitInputPixels: false }).metadata();
  if ((metadata.pages ?? 1) > 1) return null;
  const tooLarge = limitReason(metadata);
  if (tooLarge) throw new ImageLimitError(tooLarge);
  return orientedSize(metadata);
};

const avifVariants = async (source, formats, sharpOptions) => {
  const sourceSize = await avifSource(source, sharpOptions);
  if (!sourceSize) return [];
  const result = [];
  for (const format of formats) {
    const avif = await avifVariant(format, { source, sourceSize, sharpOptions });
    if (avif) result.push(avif);
  }
  return result;
};

// One AVIF encode at a time. Uploads waiting for their response go first; deferred twins fill the gaps.
const encoder = { busy: false, requests: 0, urgent: [], background: [] };

const pump = () => {
  if (encoder.busy) return;
  const next = encoder.urgent.shift() ?? encoder.background.shift();
  if (!next) return;
  encoder.busy = true;
  Promise.resolve()
    .then(next.task)
    .then(next.resolve, next.reject)
    .finally(() => {
      encoder.busy = false;
      pump();
    });
};

const enqueue = (queue, task) =>
  new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    pump();
  });

const inAvifSlot = (task) => {
  if (encoder.requests >= MAX_AVIF_WAITING) return Promise.resolve(null);
  encoder.requests += 1;
  return enqueue(encoder.urgent, task).finally(() => {
    encoder.requests -= 1;
  });
};

const inBackground = (task) => enqueue(encoder.background, task);

// Uploads that found the encoder busy, by file hash: a copy of their source and their WebP sizes.
// A job stays here, and counts against MAX_DEFERRED, until its encodes have finished.
const deferredAvif = new Map();
// The hashes deferred by the upload or replace call in progress, dropped if that call fails.
const deferredInCall = new AsyncLocalStorage();

const expired = (job, now = Date.now()) => now - job.createdAt > DEFERRED_TTL_MS;

const discardDeferred = (hash) => {
  const job = deferredAvif.get(hash);
  if (!job || job.started) return;
  deferredAvif.delete(hash);
  fs.rmSync(job.directory, { recursive: true, force: true });
};

const sweepDeferred = () => {
  for (const [hash, job] of deferredAvif) {
    if (expired(job)) discardDeferred(hash);
  }
};

const deferAvif = async (file, source, formats) => {
  sweepDeferred();
  if (!file?.hash || deferredAvif.has(file.hash) || deferredAvif.size >= MAX_DEFERRED) return false;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "avif-deferred-"));
  const job = { directory, source: path.join(directory, "source"), createdAt: Date.now(), started: false, formats: [] };
  deferredAvif.set(file.hash, job);
  try {
    job.formats = formats.map(({ key, file: variant }) => ({
      key,
      file: {
        name: variant.name,
        hash: variant.hash,
        path: variant.path ?? null,
        width: variant.width,
        height: variant.height,
        sizeInBytes: variant.sizeInBytes ?? fs.statSync(variant.filepath).size,
      },
    }));
    await fs.promises.copyFile(source, job.source);
    deferredInCall.getStore()?.add(file.hash);
    return true;
  } catch (error) {
    deferredAvif.delete(file.hash);
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
};

const isCurrent = async (strapi, row) => {
  const current = await strapi.db.query(FILE).findOne({ where: { id: row.id }, select: ["id", "hash"] });
  return current?.hash === row.hash;
};

// Adds the twins under a row lock, and only while the row still has the hash they were made for.
const saveTwins = (strapi, row, twins) =>
  strapi.db.transaction(async ({ trx }) => {
    const meta = strapi.db.metadata.get(FILE);
    const hash = meta.attributes.hash.columnName;
    const formats = meta.attributes.formats.columnName;
    const query = tableOf(strapi, trx, meta.tableName).where({ id: row.id, [hash]: row.hash }).first(formats);
    const current = await (isPostgres(strapi) ? query.forUpdate() : query);
    if (!current) return false;
    const stored = typeof current[formats] === "string" ? JSON.parse(current[formats]) : { ...(current[formats] ?? {}) };
    for (const { key, file } of twins) {
      if (!stored[key.replace(/_avif$/, "")]) continue;
      const { getStream, filepath, ...kept } = file;
      stored[key] = kept;
    }
    await strapi.db.query(FILE).update({ where: { id: row.id }, data: { formats: stored } });
    return true;
  });

const completeDeferredAvif = async (strapi, row) => {
  const job = row?.hash ? deferredAvif.get(row.hash) : null;
  if (!job || job.started) return false;
  job.started = true;
  const label = row.name ?? row.hash;
  try {
    if (expired(job) || !(await isCurrent(strapi, row))) return true;
    const sharpOptions = sharpOptionsFrom(strapi);
    const sourceSize = await avifSource(job.source, sharpOptions);
    if (!sourceSize) return true;
    const encode = (format) => (expired(job) ? null : avifVariant(format, { source: job.source, sourceSize, directory: job.directory, sharpOptions }));
    const settled = await Promise.allSettled(job.formats.map((format) => inBackground(() => encode(format))));
    if (expired(job)) {
      warn(strapi, `Deferred AVIF for ${label} was dropped after waiting too long, kept WebP only`);
      return true;
    }
    const failure = settled.find(({ status }) => status === "rejected");
    if (failure) warn(strapi, `Deferred AVIF for ${label} failed for some sizes: ${failure.reason?.message ?? failure.reason}`);
    const twins = settled.filter(({ status, value }) => status === "fulfilled" && value).map(({ value }) => value);
    if (!twins.length || !(await isCurrent(strapi, row))) return true;
    const provider = strapi.plugin("upload").service("provider");
    for (const { file } of twins) await provider.upload(file);
    await saveTwins(strapi, row, twins);
    return true;
  } catch (error) {
    warn(strapi, `Deferred AVIF for ${label} failed, kept WebP only: ${error?.message ?? error}`);
    return true;
  } finally {
    if (deferredAvif.get(row.hash) === job) deferredAvif.delete(row.hash);
    fs.rmSync(job.directory, { recursive: true, force: true });
  }
};

/** Starts deferred AVIF work once the row of an upload or replace is committed; a rollback drops it. */
const registerDeferredAvif = (strapi) => {
  const start = async ({ result }) => {
    if (!result?.hash || !deferredAvif.has(result.hash)) return;
    const row = { id: result.id, hash: result.hash, name: result.name };
    await strapi.db.transaction(({ onCommit, onRollback }) => {
      onCommit(() => {
        completeDeferredAvif(strapi, row).catch(() => {});
      });
      onRollback(() => discardDeferred(row.hash));
    });
  };
  strapi.db.lifecycles.subscribe({ models: [FILE], afterCreate: start, afterUpdate: start });
};

const sharpOptionsFrom = (strapi) => {
  const { limitInputPixels } = strapi?.config?.get?.("plugin::upload.sharp", {}) ?? {};
  return limitInputPixels == null ? {} : { limitInputPixels };
};

// The media library's "Size optimization" setting switches the conversion off too.
const conversionEnabled = async (strapi) => {
  const settings = await strapi?.plugin?.("upload")?.service?.("upload")?.getSettings?.();
  return settings?.sizeOptimization !== false;
};

const warn = (strapi, message) => {
  try {
    strapi?.log?.warn?.(message);
  } catch {}
};

const nameOf = (file) => file?.name ?? "an upload";

// Over sharp's pixel limit Strapi cannot read the image's metadata, takes it for a plain file and
// stores it unprocessed.
const overPixelLimit = async (file, strapi) => {
  const { limitInputPixels: limit } = sharpOptionsFrom(strapi);
  if (!Number.isInteger(limit) || limit <= 0) return null;
  const metadata = await readMetadata(file?.filepath, { animated: true, limitInputPixels: false });
  const pixels = (metadata?.width ?? 0) * (metadata?.height ?? 0);
  return pixels > limit ? `${megapixels(pixels)} MP, over the ${megapixels(limit)} MP limit` : null;
};

// The stored original becomes WebP, so the thumbnail and widths Strapi makes from it are WebP too.
const withWebpConversion = (service, getStrapi = () => global.strapi) => ({
  ...service,
  async isImage(file) {
    const tooLarge = await overPixelLimit(file, getStrapi());
    if (tooLarge) throw new errors.ApplicationError(`The image is too large to process (${tooLarge}); upload a smaller copy`);
    return service.isImage(file);
  },
  async isOptimizableImage(file) {
    if (await service.isOptimizableImage(file)) return true;
    if (!(await conversionEnabled(getStrapi()))) return false;
    return isConvertible(await readMetadata(file?.filepath, sharpOptionsFrom(getStrapi())));
  },
  async optimize(file) {
    const strapi = getStrapi();
    // Strapi drops `filepath` once the original is stored, before the sizes are made.
    if (file?.filepath && !file.sourceFilepath) file.sourceFilepath = file.filepath;
    if (!(await conversionEnabled(strapi))) return service.optimize(file);
    let converted = null;
    try {
      converted = await convertToWebp(file, { sharpOptions: sharpOptionsFrom(strapi) });
    } catch (error) {
      const outcome = error instanceof ImageLimitError ? "was skipped" : "failed";
      warn(strapi, `WebP conversion of ${nameOf(file)} ${outcome}, kept the original: ${error?.message ?? error}`);
    }
    return converted ?? service.optimize(file);
  },
  async generateResponsiveFormats(file) {
    const source = file?.sourceFilepath ?? file?.filepath;
    const formats = await service.generateResponsiveFormats(file);
    const strapi = getStrapi();
    if (!Array.isArray(formats) || formats.length === 0) return formats;
    if (!(await conversionEnabled(strapi))) return formats;
    if (!source || !fs.existsSync(source)) {
      warn(strapi, `AVIF for ${nameOf(file)} was skipped: its source file is no longer on disk`);
      return formats;
    }
    try {
      const avif = await inAvifSlot(() => avifVariants(source, formats, sharpOptionsFrom(strapi)));
      if (avif === null && !(await deferAvif(file, source, formats))) {
        warn(strapi, `AVIF for ${nameOf(file)} was skipped while other uploads were encoding`);
      }
      return [...formats, ...(avif ?? [])];
    } catch (error) {
      const outcome = error instanceof ImageLimitError ? "was skipped" : "failed";
      warn(strapi, `AVIF for ${nameOf(file)} ${outcome}, kept WebP only: ${error?.message ?? error}`);
      return formats;
    }
  },
});

const withDeferredCleanup = (service) => {
  const guarded = (method) => async (...args) => {
    const hashes = new Set();
    try {
      return await deferredInCall.run(hashes, () => service[method](...args));
    } catch (error) {
      for (const hash of hashes) discardDeferred(hash);
      throw error;
    }
  };
  return {
    ...service,
    ...(typeof service.upload === "function" && { upload: guarded("upload") }),
    ...(typeof service.replace === "function" && { replace: guarded("replace") }),
  };
};

const wrapService = (plugin, name, wrap) => {
  const original = plugin.services[name];
  if (!original) return;
  plugin.services[name] =
    typeof original === "function" ? (context) => wrap(original(context), () => context.strapi) : wrap(original);
};

const extendUploadPlugin = (plugin) => {
  wrapService(plugin, "image-manipulation", withWebpConversion);
  wrapService(plugin, "upload", (service, getStrapi) => withDeferredCleanup(withNewKeyOnReplace(service, getStrapi)));
  wrapService(plugin, "provider", withMimeExtensionOnReplace);
  return plugin;
};

module.exports = {
  CONVERTIBLE_FORMATS,
  DEFERRED_TTL_MS,
  MAX_AVIF_WAITING,
  MAX_DEFERRED,
  MAX_DIMENSION,
  WEBP_QUALITY,
  avifVariants,
  completeDeferredAvif,
  convertToWebp,
  encodeAvifTwin,
  extendUploadPlugin,
  inAvifSlot,
  inBackground,
  orientedSize,
  registerDeferredAvif,
  withDeferredCleanup,
  withWebpConversion,
};
