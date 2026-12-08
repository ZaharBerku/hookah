"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");
const { file: fileUtils } = require("@strapi/utils");
const { AVIF_OPTIONS, WEBP_QUALITY, avifKey } = require("./image-sizes");
const { withNewKeyOnReplace } = require("./replace-key");

const CONVERTIBLE_FORMATS = new Set(["jpeg", "png", "gif", "tiff"]);
const MAX_DIMENSION = 2000;
// AVIF encodes run one at a time; an upload that would queue behind this many keeps WebP only.
const MAX_AVIF_WAITING = 3;

const readMetadata = async (file, sharpOptions) => {
  try {
    return await sharp(file.filepath, sharpOptions).metadata();
  } catch {
    return null;
  }
};

const isConvertible = (metadata) => Boolean(metadata && CONVERTIBLE_FORMATS.has(metadata.format));

const webpName = (name, ext) => {
  if (typeof name !== "string" || !ext || !name.toLowerCase().endsWith(ext.toLowerCase())) return name;
  return `${name.slice(0, -ext.length)}.webp`;
};

/**
 * Re-encodes a JPEG/PNG/GIF/TIFF upload as WebP (animation and alpha kept, EXIF orientation
 * applied, longest side capped). Returns null when the file is not convertible or WebP
 * would be larger without any resize, so the caller keeps the original.
 */
const convertToWebp = async (file, { sharpOptions = {}, maxDimension = MAX_DIMENSION, quality = WEBP_QUALITY } = {}) => {
  if (!file?.filepath) return null;
  const metadata = await readMetadata(file, sharpOptions);
  if (!isConvertible(metadata)) return null;

  const animated = (metadata.pages ?? 1) > 1;
  const frameHeight = metadata.pageHeight ?? metadata.height;
  const resized = metadata.width > maxDimension || frameHeight > maxDimension;

  let pipeline = sharp(file.filepath, { ...sharpOptions, animated });
  // Animated GIFs carry no EXIF orientation, and rotate() would turn the frame strip.
  if (!animated) pipeline = pipeline.rotate();
  if (resized) {
    pipeline = pipeline.resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true });
  }

  const directory = file.tmpWorkingDirectory ?? path.dirname(file.filepath);
  const filepath = path.join(directory, `webp-${file.hash}`);
  const info = await pipeline.webp({ quality, effort: 4 }).toFile(filepath);

  const originalSize = file.sizeInBytes ?? fs.statSync(file.filepath).size;
  if (info.size >= originalSize) {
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

let avifQueue = Promise.resolve();
let avifWaiting = 0;

// Uploads that found the encoder busy, keyed by file hash: their source copy and WebP widths,
// encoded once the file row exists.
const deferredAvif = new Map();

const inAvifSlot = (task) => {
  if (avifWaiting >= MAX_AVIF_WAITING) return Promise.resolve(null);
  avifWaiting += 1;
  const run = avifQueue.then(() => {
    avifWaiting -= 1;
    return task();
  });
  avifQueue = run.catch(() => {});
  return run;
};

const avifName = (name) => (typeof name === "string" ? `${name.replace(/\.[^.]+$/, "")}.avif` : name);

/** An AVIF twin of a WebP variant, made from the upload's source; null when it would not be smaller. */
const avifVariant = async ({ key, file: variant }, source, sharpOptions) => {
  if (!variant?.filepath || !variant.width || !variant.height) return null;
  const hash = `avif_${variant.hash}`;
  const filepath = path.join(path.dirname(variant.filepath), hash);
  const info = await sharp(source, sharpOptions)
    .rotate()
    .resize({ width: variant.width, height: variant.height, fit: "inside" })
    .avif(AVIF_OPTIONS)
    .toFile(filepath);
  const webpBytes = variant.sizeInBytes ?? fs.statSync(variant.filepath).size;
  if (info.size >= webpBytes) {
    fs.rmSync(filepath, { force: true });
    return null;
  }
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

const deferAvif = (file, formats) => {
  const source = file.sourceFilepath ?? file.filepath;
  if (!source || !file.hash) return false;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "avif-deferred-"));
  const copy = path.join(directory, "source");
  fs.copyFileSync(source, copy);
  deferredAvif.set(file.hash, {
    directory,
    source: copy,
    formats: formats.map(({ key, file: variant }) => ({
      key,
      file: { ...variant, filepath: path.join(directory, path.basename(variant.filepath)) },
    })),
  });
  for (const { file: variant } of formats) {
    fs.copyFileSync(variant.filepath, path.join(directory, path.basename(variant.filepath)));
  }
  return true;
};

/** Encodes the AVIF twins of an upload that was deferred and adds them to its file row. */
const completeDeferredAvif = async (strapi, row) => {
  const job = row?.hash && deferredAvif.get(row.hash);
  if (!job) return false;
  deferredAvif.delete(row.hash);
  try {
    const encode = () => avifVariants({ filepath: job.source }, job.formats, sharpOptionsFrom(strapi));
    const queued = avifQueue.then(encode, encode);
    avifQueue = queued.catch(() => {});
    const twins = await queued;
    if (!twins.length) return true;
    const provider = strapi.plugin("upload").service("provider");
    for (const { file } of twins) await provider.upload(file);
    const files = strapi.db.query("plugin::upload.file");
    const current = await files.findOne({ where: { id: row.id }, select: ["id", "hash", "formats"] });
    if (!current || current.hash !== row.hash) return true;
    const formats = { ...(current.formats ?? {}) };
    for (const { key, file } of twins) {
      if (!formats[key.replace(/_avif$/, "")]) continue;
      const { getStream, filepath, ...stored } = file;
      formats[key] = stored;
    }
    await files.update({ where: { id: row.id }, data: { formats } });
    return true;
  } catch (error) {
    warn(strapi, `Deferred AVIF for ${row.name ?? row.hash} failed, kept WebP only: ${error?.message ?? error}`);
    return true;
  } finally {
    fs.rmSync(job.directory, { recursive: true, force: true });
  }
};

/** Starts deferred AVIF work after an upload or replace wrote its file row, without delaying it. */
const registerDeferredAvif = (strapi) => {
  const start = ({ result }) => {
    if (result?.hash && deferredAvif.has(result.hash)) {
      completeDeferredAvif(strapi, result).catch(() => {});
    }
  };
  strapi.db.lifecycles.subscribe({ models: ["plugin::upload.file"], afterCreate: start, afterUpdate: start });
};

const avifVariants = async (file, formats, sharpOptions) => {
  const source = file.sourceFilepath ?? file.filepath;
  if (!source) return [];
  const metadata = await sharp(source, { ...sharpOptions, animated: true }).metadata();
  if ((metadata.pages ?? 1) > 1) return [];
  const result = [];
  for (const format of formats) {
    const avif = await avifVariant(format, source, sharpOptions);
    if (avif) result.push(avif);
  }
  return result;
};

const sharpOptionsFrom = (strapi) => {
  const { limitInputPixels } = strapi?.config?.get?.("plugin::upload.sharp", {}) ?? {};
  return limitInputPixels == null ? {} : { limitInputPixels };
};

/**
 * Wraps the upload plugin's image-manipulation service so the stored original is WebP;
 * thumbnails and breakpoints are generated from it afterwards and inherit its format.
 */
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

const withWebpConversion = (service, getStrapi = () => global.strapi) => ({
  ...service,
  async isOptimizableImage(file) {
    if (await service.isOptimizableImage(file)) return true;
    if (!(await conversionEnabled(getStrapi()))) return false;
    return isConvertible(await readMetadata(file, sharpOptionsFrom(getStrapi())));
  },
  async optimize(file) {
    const strapi = getStrapi();
    if (!(await conversionEnabled(strapi))) return service.optimize(file);
    let converted = null;
    try {
      converted = await convertToWebp(file, { sharpOptions: sharpOptionsFrom(strapi) });
    } catch (error) {
      warn(strapi, `WebP conversion of ${file?.name ?? "an upload"} failed, kept the original: ${error?.message ?? error}`);
    }
    return converted ?? service.optimize(file);
  },
  async generateResponsiveFormats(file) {
    const formats = await service.generateResponsiveFormats(file);
    const strapi = getStrapi();
    if (!Array.isArray(formats) || formats.length === 0) return formats;
    if (!(await conversionEnabled(strapi))) return formats;
    try {
      const avif = await inAvifSlot(() => avifVariants(file, formats, sharpOptionsFrom(strapi)));
      if (avif === null && !deferAvif(file, formats)) {
        warn(strapi, `AVIF for ${file?.name ?? "an upload"} was skipped while other uploads were encoding`);
      }
      return [...formats, ...(avif ?? [])];
    } catch (error) {
      warn(strapi, `AVIF for ${file?.name ?? "an upload"} failed, kept WebP only: ${error?.message ?? error}`);
      return formats;
    }
  },
});

const extendUploadPlugin = (plugin) => {
  const original = plugin.services["image-manipulation"];
  plugin.services["image-manipulation"] =
    typeof original === "function" ? (context) => withWebpConversion(original(context), () => context.strapi) : withWebpConversion(original);
  const upload = plugin.services.upload;
  if (upload) {
    plugin.services.upload =
      typeof upload === "function" ? (context) => withNewKeyOnReplace(upload(context), () => context.strapi) : withNewKeyOnReplace(upload);
  }
  return plugin;
};

module.exports = {
  CONVERTIBLE_FORMATS,
  MAX_AVIF_WAITING,
  MAX_DIMENSION,
  WEBP_QUALITY,
  avifVariants,
  completeDeferredAvif,
  registerDeferredAvif,
  convertToWebp,
  extendUploadPlugin,
  withWebpConversion,
};
