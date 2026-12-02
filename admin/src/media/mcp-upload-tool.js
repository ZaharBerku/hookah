"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const dns = require("node:dns");
const https = require("node:https");
const { randomUUID } = require("node:crypto");
const { registerMcpTool } = require("../storefront/mcp-tool");

const TOOL_NAME = "media_upload_image";
const CREATE = "plugin::upload.assets.create";
const FILE_MODEL = "plugin::upload.file";
const MAX_BYTES = 10 * 1024 * 1024;
// The MCP request body goes through strapi::body, whose JSON limit is 1 MB.
const MAX_BASE64_BYTES = 700 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
// Supplier sites answer 403 to clients without a browser user agent.
const REQUEST_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
  Accept: "image/*",
};

const SIGNATURES = [
  { mime: "image/jpeg", ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: "image/png",
    ext: "png",
    test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  { mime: "image/gif", ext: "gif", test: (b) => b.subarray(0, 4).toString("latin1") === "GIF8" },
  {
    mime: "image/webp",
    ext: "webp",
    test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
  },
  { mime: "image/avif", ext: "avif", test: (b) => b.subarray(4, 12).toString("latin1").startsWith("ftypavi") },
];

const sniffImage = (buffer) => SIGNATURES.find((s) => buffer.length > 12 && s.test(buffer)) ?? null;

const blocked = new net.BlockList();
for (const [prefix, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) {
  blocked.addSubnet(prefix, bits, "ipv4");
}
for (const [prefix, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  blocked.addSubnet(prefix, bits, "ipv6");
}
const globalUnicastV6 = new net.BlockList();
globalUnicastV6.addSubnet("2000::", 3, "ipv6");

const isPrivateAddress = (address) => {
  if (net.isIPv4(address)) return blocked.check(address, "ipv4");
  if (net.isIPv6(address)) return !globalUnicastV6.check(address, "ipv6") || blocked.check(address, "ipv6");
  return true;
};

// Runs at connect time, so the checked address is the one the socket uses (no DNS rebinding gap).
const publicLookup = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const unsafe = addresses.find(({ address }) => isPrivateAddress(address));
    if (unsafe || addresses.length === 0) {
      return callback(new Error("the URL host resolves to a private or local address"));
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
};

const parseHttpsUrl = (raw, base) => {
  let url;
  try {
    url = new URL(raw, base);
  } catch {
    throw new Error("url is not a valid URL");
  }
  if (url.protocol !== "https:") throw new Error("only https:// URLs are accepted");
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, "")) && isPrivateAddress(url.hostname.replace(/^\[|\]$/g, ""))) {
    throw new Error("the URL host resolves to a private or local address");
  }
  return url;
};

const tooLarge = (limit) => new Error(`file is larger than ${Math.round(limit / 1024)} KB`);

const getOnce = (url, signal) =>
  new Promise((resolve, reject) => {
    const request = https.get(url, { agent: false, headers: REQUEST_HEADERS, lookup: publicLookup, signal }, (response) => {
      const { statusCode = 0, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        response.resume();
        resolve({ redirect: headers.location });
        return;
      }
      if (statusCode < 200 || statusCode >= 300) {
        response.resume();
        reject(new Error(`download failed with HTTP ${statusCode}`));
        return;
      }
      if (Number(headers["content-length"]) > MAX_BYTES) {
        response.destroy();
        reject(tooLarge(MAX_BYTES));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          response.destroy();
          reject(tooLarge(MAX_BYTES));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ buffer: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    request.on("error", reject);
  });

const safeBasename = (pathname) => {
  try {
    return decodeURIComponent(path.posix.basename(pathname));
  } catch {
    return path.posix.basename(pathname);
  }
};

const downloadImage = async (raw) => {
  let url = parseHttpsUrl(raw);
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const result = await getOnce(url, signal);
    if (result.buffer) return { buffer: result.buffer, sourceName: safeBasename(url.pathname) };
    url = parseHttpsUrl(result.redirect, url);
  }
  throw new Error("too many redirects");
};

const decodeBase64 = (raw) => {
  const data = raw.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (data.length > Math.ceil((MAX_BASE64_BYTES * 4) / 3) + 4) throw tooLarge(MAX_BASE64_BYTES);
  const buffer = Buffer.from(data, "base64");
  if (buffer.length > MAX_BASE64_BYTES) throw tooLarge(MAX_BASE64_BYTES);
  return buffer;
};

const cleanName = (name, ext) => {
  const base =
    (name || "image")
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, "-")
      .trim()
      .slice(0, 120) || "image";
  return `${base}.${ext}`;
};

const toAsset = (file, folder) => ({
  id: file.id,
  documentId: file.documentId,
  name: file.name,
  url: file.url,
  mime: file.mime,
  width: file.width ?? null,
  height: file.height ?? null,
  size: file.size,
  folder,
  alternativeText: file.alternativeText ?? null,
});

const assertCanUpload = (strapi, context) => {
  const manager = strapi.service("admin::permission").createPermissionsManager({
    ability: context?.userAbility,
    action: CREATE,
    model: FILE_MODEL,
  });
  if (!manager.isAllowed) throw new Error("this token may not upload to the Media Library");
};

const uploadImage = async (strapi, args, context) => {
  if (Boolean(args.url) === Boolean(args.base64)) throw new Error("pass exactly one of url or base64");
  assertCanUpload(strapi, context);

  const { buffer, sourceName } = args.url
    ? await downloadImage(args.url)
    : { buffer: decodeBase64(args.base64), sourceName: null };
  if (buffer.length === 0) throw new Error("the file is empty");
  const kind = sniffImage(buffer);
  if (!kind) throw new Error("the file is not a JPEG, PNG, WebP, GIF or AVIF image");

  const folder = args.folder ?? null;
  if (folder !== null) {
    const found = await strapi.db.query("plugin::upload.folder").findOne({ where: { id: folder } });
    if (!found) throw new Error(`folder ${folder} does not exist (take ids from media_list_folders)`);
  }

  const filename = cleanName(args.name || sourceName, kind.ext);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-upload-"));
  const filepath = path.join(dir, `${randomUUID()}.${kind.ext}`);
  try {
    await fs.writeFile(filepath, buffer);
    const images = strapi.plugin("upload").service("image-manipulation");
    if (!(await images.isImage({ filepath })) || (await images.isFaultyImage({ filepath }))) {
      throw new Error("the file could not be decoded as an image");
    }
    const [file] = await strapi
      .plugin("upload")
      .service("upload")
      .upload(
        {
          data: {
            fileInfo: {
              name: filename,
              alternativeText: args.alternativeText ?? null,
              caption: args.caption ?? null,
              ...(folder !== null ? { folder } : {}),
            },
          },
          files: { filepath, originalFilename: filename, mimetype: kind.mime, size: buffer.length },
        },
        { user: context?.user }
      );
    return toAsset(file, folder);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

const buildTool = (z) => ({
  name: TOOL_NAME,
  title: "Media: upload image",
  description:
    "Uploads one image into the Media Library and returns the new asset with its numeric id. Pass exactly one source: `url` (a public https link the server downloads, up to 10 MB) or `base64` (the file bytes, up to 700 KB because of the request size limit; a data: URL prefix is allowed). Only JPEG, PNG, WebP, GIF and AVIF that decode as images. Optional: `name`, `alternativeText`, `caption`, and `folder` (numeric folder id from media_list_folders; omit for the root). To show the image on a product, put the returned asset id into the product's media field with update_product.",
  auth: { policies: [{ action: CREATE }] },
  resolveInputSchema: () =>
    z
      .object({
        url: z.string().url().optional(),
        base64: z.string().min(16).optional(),
        name: z.string().min(1).max(120).optional(),
        alternativeText: z.string().max(500).optional(),
        caption: z.string().max(500).optional(),
        folder: z.number().int().positive().nullable().optional(),
      })
      .strict(),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      asset: z
        .object({
          id: z.number(),
          documentId: z.string().optional(),
          name: z.string(),
          url: z.string(),
          mime: z.string(),
          width: z.number().nullable(),
          height: z.number().nullable(),
          size: z.number(),
          folder: z.number().nullable(),
          alternativeText: z.string().nullable(),
        })
        .optional(),
      error: z.string().optional(),
    }),
  createHandler:
    (strapi, context) =>
    async ({ args = {} } = {}) => {
      try {
        const asset = await uploadImage(strapi, args, context);
        const result = { ok: true, asset };
        return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        const result = { ok: false, error: error?.message ?? String(error) };
        return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: true };
      }
    },
});

const registerMediaUploadMcpTool = (strapi, options = {}) => registerMcpTool(strapi, TOOL_NAME, buildTool, options.zod);

module.exports = {
  TOOL_NAME,
  MAX_BYTES,
  MAX_BASE64_BYTES,
  buildTool,
  sniffImage,
  isPrivateAddress,
  uploadImage,
  registerMediaUploadMcpTool,
};
