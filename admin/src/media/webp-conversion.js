"use strict";

const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const { file: fileUtils } = require("@strapi/utils");

const CONVERTIBLE_FORMATS = new Set(["jpeg", "png", "gif", "tiff"]);
const MAX_DIMENSION = 2000;
const WEBP_QUALITY = 80;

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
  if (!resized && info.size >= originalSize) {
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
  };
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
});

const extendUploadPlugin = (plugin) => {
  const original = plugin.services["image-manipulation"];
  plugin.services["image-manipulation"] =
    typeof original === "function" ? (context) => withWebpConversion(original(context), () => context.strapi) : withWebpConversion(original);
  return plugin;
};

module.exports = {
  CONVERTIBLE_FORMATS,
  MAX_DIMENSION,
  WEBP_QUALITY,
  convertToWebp,
  extendUploadPlugin,
  withWebpConversion,
};
