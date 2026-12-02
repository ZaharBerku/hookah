"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const dns = require("node:dns/promises");
const { randomUUID } = require("node:crypto");
const { registerMcpTool } = require("../storefront/mcp-tool");

const TOOL_NAME = "media_upload_image";
const CREATE = "plugin::upload.assets.create";
const MAX_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

// Magic bytes of the formats the shop uses; anything else is refused before Strapi sees it.
const SIGNATURES = [
  { mime: "image/jpeg", ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", ext: "png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/gif", ext: "gif", test: (b) => b.subarray(0, 4).toString("latin1") === "GIF8" },
  { mime: "image/webp", ext: "webp", test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
  { mime: "image/avif", ext: "avif", test: (b) => b.subarray(4, 12).toString("latin1").startsWith("ftypavi") },
];

const sniffImage = (buffer) => SIGNATURES.find((s) => buffer.length > 12 && s.test(buffer)) ?? null;

const isPrivateAddress = (address) => {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v6 = address.toLowerCase();
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80") || v6.startsWith("::ffff:");
};

// Only public https hosts: the tool runs inside Render, so a URL must not reach internal services.
const assertPublicHttpsUrl = async (raw) => {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("url is not a valid URL");
  }
  if (url.protocol !== "https:") throw new Error("only https:// URLs are accepted");
  const addresses = await dns.lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("the URL host resolves to a private or local address");
  }
  return url;
};

const readLimited = async (response) => {
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_BYTES) throw new Error(`file is larger than ${MAX_BYTES / 1024 / 1024} MB`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error(`file is larger than ${MAX_BYTES / 1024 / 1024} MB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

const downloadImage = async (raw) => {
  let url = await assertPublicHttpsUrl(raw);
  // Follow redirects by hand so every hop is checked against private addresses.
  for (let hop = 0; hop < 4; hop += 1) {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      url = await assertPublicHttpsUrl(new URL(response.headers.get("location"), url).href);
      continue;
    }
    if (!response.ok) throw new Error(`download failed with HTTP ${response.status}`);
    return { buffer: await readLimited(response), sourceName: decodeURIComponent(path.basename(url.pathname)) };
  }
  throw new Error("too many redirects");
};

const decodeBase64 = (raw) => {
  const data = raw.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (data.length > Math.ceil((MAX_BYTES * 4) / 3) + 4) throw new Error(`file is larger than ${MAX_BYTES / 1024 / 1024} MB`);
  return Buffer.from(data, "base64");
};

const cleanName = (name, ext) => {
  const base = (name || "image").replace(/\.[a-z0-9]+$/i, "").replace(/[\\/:*?"<>|]+/g, "-").trim().slice(0, 120) || "image";
  return `${base}.${ext}`;
};

const toAsset = (file) => ({
  id: file.id,
  documentId: file.documentId,
  name: file.name,
  url: file.url,
  mime: file.mime,
  width: file.width ?? null,
  height: file.height ?? null,
  size: file.size,
  folder: file.folder?.id ?? null,
  alternativeText: file.alternativeText ?? null,
});

/** Saves the bytes to a temp file and hands it to Strapi's own upload service (S3 provider, thumbnails, formats). */
const uploadImage = async (strapi, args) => {
  if (Boolean(args.url) === Boolean(args.base64)) throw new Error("pass exactly one of url or base64");

  const { buffer, sourceName } = args.url ? await downloadImage(args.url) : { buffer: decodeBase64(args.base64), sourceName: null };
  if (buffer.length === 0) throw new Error("the file is empty");
  const kind = sniffImage(buffer);
  if (!kind) throw new Error("the file is not a JPEG, PNG, WebP, GIF or AVIF image");

  if (args.folder != null) {
    const folder = await strapi.db.query("plugin::upload.folder").findOne({ where: { id: args.folder } });
    if (!folder) throw new Error(`folder ${args.folder} does not exist (take ids from media_list_folders)`);
  }

  const filename = cleanName(args.name || sourceName, kind.ext);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-upload-"));
  const filepath = path.join(dir, `${randomUUID()}.${kind.ext}`);
  try {
    await fs.writeFile(filepath, buffer);
    const [file] = await strapi
      .plugin("upload")
      .service("upload")
      .upload({
        data: {
          fileInfo: {
            name: filename,
            alternativeText: args.alternativeText ?? null,
            caption: args.caption ?? null,
            ...(args.folder != null ? { folder: args.folder } : {}),
          },
        },
        files: { filepath, originalFilename: filename, mimetype: kind.mime, size: buffer.length },
      });
    return toAsset(file);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

const buildTool = (z) => ({
  name: TOOL_NAME,
  title: "Media: upload image",
  description:
    "Uploads one image into the Media Library and returns the new asset with its numeric id. Pass exactly one source: `url` (a public https link; it is downloaded by the server) or `base64` (the file bytes, a data: URL prefix is allowed). Only JPEG, PNG, WebP, GIF and AVIF up to 10 MB. Optional: `name`, `alternativeText`, `caption`, and `folder` (numeric folder id from media_list_folders; omit for the root). To show the image on a product, put the returned asset id into the product's media field with update_product.",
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
  createHandler: (strapi) => async (args) => {
    try {
      const asset = await uploadImage(strapi, args);
      const result = { ok: true, asset };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      const result = { ok: false, error: error?.message ?? String(error) };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: true };
    }
  },
});

const registerMediaUploadMcpTool = (strapi, options = {}) => registerMcpTool(strapi, TOOL_NAME, buildTool, options.zod);

module.exports = { TOOL_NAME, MAX_BYTES, buildTool, sniffImage, isPrivateAddress, uploadImage, registerMediaUploadMcpTool };
