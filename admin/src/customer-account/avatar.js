"use strict";

const { randomBytes } = require("node:crypto");
const sharp = require("sharp");
const { AccountError, AVATAR } = require("./types");

const SIDE = 256;
const MAX_UPLOAD = 160 * 1024;
const MAX_STORED = 96 * 1024;
const MAX_PIXELS = 4_000_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

const isVersion = (value) => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);

// Checked before Sharp opens the file, so that SVG and other formats never reach their loaders.
function imageFormat(data) {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpeg";
  if (data.subarray(0, 8).equals(PNG)) return "png";
  return data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP" ? "webp" : null;
}

// Sharp reads an animated PNG as its first frame and does not report the rest.
function animatedPng(data) {
  for (let at = PNG.length; at + 8 <= data.length; at += 12 + data.readUInt32BE(at)) {
    const type = data.toString("latin1", at + 4, at + 8);
    if (type === "acTL" || type === "IDAT") return type === "acTL";
  }
  return false;
}

async function prepareAvatar(image) {
  const invalid = () => new AccountError(400, "INVALID_IMAGE");
  if (typeof image !== "string" || image.length > Math.ceil(MAX_UPLOAD / 3) * 4 || !BASE64.test(image)) throw invalid();
  const data = Buffer.from(image, "base64");
  const format = data.length <= MAX_UPLOAD && imageFormat(data);
  if (!format || (format === "png" && animatedPng(data))) throw invalid();
  try {
    const source = sharp(data, { limitInputPixels: MAX_PIXELS });
    const { format: actual, pages = 1 } = await source.metadata();
    if (actual !== format || pages > 1) throw invalid();
    const square = await source.rotate().resize(SIDE, SIDE, { fit: "cover" })
      .flatten({ background: "#ffffff" }).webp({ quality: 80 }).toBuffer();
    if (square.length > MAX_STORED) throw invalid();
    return square.toString("base64");
  } catch {
    throw invalid();
  }
}

async function checkVersion({ strapi, customerId }, expectedRevision) {
  if (expectedRevision !== null && !isVersion(expectedRevision)) throw new AccountError(400, "INVALID_INPUT");
  const current = await strapi.db.query(AVATAR).findOne({ select: ["version"], where: { customerId } });
  if ((current?.version ?? null) !== expectedRevision) throw new AccountError(409, "STALE_AVATAR");
}

async function putAvatar(actor, expectedRevision, image) {
  await checkVersion(actor, expectedRevision);
  const { strapi, customerId } = actor;
  const version = randomBytes(16).toString("hex");
  const avatars = strapi.db.query(AVATAR);
  await avatars.deleteMany({ where: { customerId } });
  await avatars.create({ data: { customerId, version, image } });
  return { avatarVersion: version };
}

async function removeAvatar(actor, expectedRevision) {
  await checkVersion(actor, expectedRevision);
  const { strapi, customerId } = actor;
  await strapi.db.query(AVATAR).deleteMany({ where: { customerId } });
  return { avatarVersion: null };
}

async function readAvatar({ strapi, customerId }, version) {
  if (!isVersion(version)) throw new AccountError(400, "INVALID_INPUT");
  const avatar = await strapi.db.query(AVATAR).findOne({ select: ["image"], where: { customerId, version } });
  if (!avatar) throw new AccountError(404, "NO_AVATAR");
  return { image: avatar.image };
}

module.exports = { prepareAvatar, putAvatar, readAvatar, removeAvatar };
