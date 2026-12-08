import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const knex = require("knex");
const { CACHE_CONTROL, useLongCacheControl } = require("../src/media/replace-key.js");
const { MAX_AVIF_WAITING, inAvifSlot } = require("../src/media/webp-conversion.js");

const warmPhoto = (width, height) =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs><radialGradient id="g"><stop offset="0" stop-color="#3a2a1a"/><stop offset="1" stop-color="#d8c8b0"/></radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/><circle cx="40%" cy="45%" r="25%" fill="#222"/>
    </svg>`)
  );

const noise = (width, height) => {
  const data = Buffer.alloc(width * height * 3);
  let seed = 9;
  for (let i = 0; i < data.length; i += 1) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    data[i] = seed >>> 24;
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
};

const artwork = (width, height) =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs><radialGradient id="g"><stop offset="0" stop-color="#e33"/><stop offset="1" stop-color="#36c"/></radialGradient></defs>
      <ellipse cx="50%" cy="50%" rx="45%" ry="40%" fill="url(#g)"/>
    </svg>`)
  );

describe("upload stores images as WebP on Strapi 5", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let directory;
  let wiredForLongCache;
  const stored = new Map();
  const deleted = [];
  const headers = [];
  let failUploads = false;
  let onUpload = null;

  before(async () => {
    app = await startStrapi({ name: "upload_webp" });
    strapi = app.strapi;
    directory = mkdtempSync(join(tmpdir(), "upload-webp-"));
    const plugin = strapi.plugin("upload");
    wiredForLongCache = plugin.provider.longCacheControl;
    plugin.provider = useLongCacheControl({
      ...plugin.provider,
      longCacheControl: false,
      checkFileSize: async () => {},
      uploadStream: (file, params) => store(file, params),
      // Strapi's provider wrapper passes two arguments on, so a replace never carries upload params.
      async replaceStream(file, oldFile) {
        if (`${file.hash}${file.ext}` !== `${oldFile.hash}${oldFile.ext}`) deleted.push(`/test/${oldFile.hash}${oldFile.ext}`);
        return store(file, undefined);
      },
      async delete(file) {
        deleted.push(file.url);
      },
    });
    plugin.provider.upload = undefined;
    plugin.provider.replace = undefined;
    await plugin.service("upload").setSettings({ sizeOptimization: true, responsiveDimensions: true, autoOrientation: false });
  });

  after(async () => {
    await app?.stop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  async function store(file, params) {
    await onUpload?.(file);
    if (failUploads) throw new Error("storage is down");
    const chunks = [];
    for await (const chunk of file.stream) chunks.push(chunk);
    const buffer = Buffer.concat(chunks);
    file.url = `/test/${file.hash}${file.ext}`;
    stored.set(file.url, { buffer, mime: file.mime });
    headers.push(params?.CacheControl);
  }

  const upload = async (name, buffer, mimetype) => {
    const filepath = join(directory, name);
    writeFileSync(filepath, buffer);
    const [file] = await strapi.plugin("upload").service("upload").upload({
      data: { fileInfo: { name } },
      files: { filepath, originalFilename: name, mimetype, size: statSync(filepath).size },
    });
    return file;
  };

  const formatOf = async (url) => (await sharp(stored.get(url).buffer, { animated: true }).metadata()).format;
  const pixelsOf = async (url) => sharp(stored.get(url).buffer).metadata();
  const replaceWith = async (id, name, buffer, mimetype) => {
    const filepath = join(directory, name);
    writeFileSync(filepath, buffer);
    return strapi.plugin("upload").service("upload").replace(id, {
      data: { fileInfo: {} },
      file: { filepath, originalFilename: name, mimetype, size: statSync(filepath).size },
    });
  };
  const rawRow = (id) => strapi.db.connection("files").where({ id }).first();

  const assertUpright = async (file) => {
    assert.ok(file.height > file.width, `stored as ${file.width}x${file.height}`);
    const main = await pixelsOf(file.url);
    assert.deepEqual([main.width, main.height], [file.width, file.height]);
    for (const [key, format] of Object.entries(file.formats)) {
      const pixels = await pixelsOf(format.url);
      assert.ok(pixels.height > pixels.width, `${key} is ${pixels.width}x${pixels.height}`);
      assert.deepEqual([pixels.width, pixels.height], [format.width, format.height], key);
    }
    for (const key of Object.keys(file.formats).filter((key) => key.endsWith("_avif"))) {
      const twin = file.formats[key.replace("_avif", "")];
      assert.deepEqual([file.formats[key].width, file.formats[key].height], [twin.width, twin.height], key);
    }
  };

  test("a large transparent PNG becomes a capped WebP with WebP breakpoints", async () => {
    const png = await artwork(2400, 1800).png().toBuffer();

    const file = await upload("hookah.png", png, "image/png");

    assert.equal(file.ext, ".webp");
    assert.equal(file.mime, "image/webp");
    assert.equal(file.name, "hookah.webp");
    assert.equal(file.width, 2000);
    assert.equal(file.height, 1500);
    assert.equal(await formatOf(file.url), "webp");
    assert.equal((await sharp(stored.get(file.url).buffer).metadata()).hasAlpha, true);
    const keys = Object.keys(file.formats);
    const webpKeys = keys.filter((key) => !key.endsWith("_avif")).sort();
    assert.deepEqual(webpKeys, ["thumbnail", "w1200", "w1600", "w200", "w400", "w600", "w800"]);
    for (const key of webpKeys) {
      const format = file.formats[key];
      assert.equal(format.ext, ".webp");
      assert.equal(format.mime, "image/webp");
      assert.equal(await formatOf(format.url), "webp");
    }
    assert.equal(file.formats.w1600.width, 1600);
    assert.equal(file.formats.w800.width, 800);
    for (const key of keys.filter((key) => key.endsWith("_avif"))) {
      const avif = file.formats[key];
      const webp = file.formats[key.replace("_avif", "")];
      assert.equal(avif.mime, "image/avif");
      assert.equal(avif.width, webp.width);
      assert.ok(avif.size < webp.size, key);
      assert.equal(await formatOf(avif.url), "heif");
    }
  });

  test("a GIF is stored as WebP too", async () => {
    const gif = await artwork(600, 600).gif().toBuffer();

    const file = await upload("still.gif", gif, "image/gif");

    assert.equal(file.ext, ".webp");
    assert.ok(file.size * 1000 < gif.length);
    assert.equal(await formatOf(file.url), "webp");
    assert.equal(file.formats.w400.ext, ".webp");
    assert.equal(file.formats.w800, undefined, "never wider than the original");
  });

  test("a photo gets AVIF twins of its WebP widths, never wider than the original", async () => {
    const jpeg = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1300" height="900">
      <defs><radialGradient id="g"><stop offset="0" stop-color="#3a2a1a"/><stop offset="1" stop-color="#d8c8b0"/></radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/><circle cx="40%" cy="45%" r="25%" fill="#222"/></svg>`))
      .jpeg({ quality: 92 })
      .toBuffer();

    const file = await upload("glass.jpg", jpeg, "image/jpeg");

    const widths = Object.entries(file.formats)
      .filter(([key]) => /^w\d+$/.test(key))
      .map(([, format]) => format.width)
      .sort((a, b) => a - b);
    assert.deepEqual(widths, [200, 400, 600, 800, 1200]);
    const avif = Object.keys(file.formats).filter((key) => key.endsWith("_avif"));
    assert.ok(avif.length > 0);
    for (const key of avif) assert.ok(file.formats[key].size < file.formats[key.replace("_avif", "")].size);
  });

  test("a photo turned by EXIF orientation is stored upright in every WebP and AVIF size", async () => {
    const jpeg = await warmPhoto(1300, 700).jpeg({ quality: 92 }).withMetadata({ orientation: 6 }).toBuffer();

    const file = await upload("turned.jpg", jpeg, "image/jpeg");

    assert.deepEqual([file.width, file.height], [700, 1300]);
    assert.ok(file.formats.w1200_avif, "the larger sizes get AVIF");
    await assertUpright(file);
  });

  test("a turned photo whose WebP is not smaller is still stored upright, never sideways", async () => {
    const jpeg = await noise(600, 300).jpeg({ quality: 25 }).withMetadata({ orientation: 6 }).toBuffer();

    const file = await upload("turned-noise.jpg", jpeg, "image/jpeg");

    assert.equal(file.ext, ".webp");
    assert.deepEqual([file.width, file.height], [300, 600]);
    assert.ok(file.formats.thumbnail && file.formats.w200 && file.formats.w400);
    await assertUpright(file);
  });

  test("a replaced image gets new object keys, and the old objects stay in the bucket", async () => {
    const first = await upload("kaloud.jpg", await sharp(await artwork(1300, 1300).png().toBuffer()).jpeg({ quality: 92 }).toBuffer(), "image/jpeg");
    const oldUrls = [first.url, ...Object.values(first.formats).map((format) => format.url)];
    deleted.length = 0;

    const filepath = join(directory, "kaloud-new.jpg");
    writeFileSync(filepath, await sharp(await artwork(1100, 1100).png().toBuffer()).jpeg({ quality: 90 }).toBuffer());
    const replaced = await strapi.plugin("upload").service("upload").replace(first.id, {
      data: { fileInfo: {} },
      file: { filepath, originalFilename: "kaloud-new.jpg", mimetype: "image/jpeg", size: statSync(filepath).size },
    });

    assert.equal(replaced.id, first.id);
    assert.notEqual(replaced.hash, first.hash);
    assert.notEqual(replaced.url, first.url);
    const newUrls = [replaced.url, ...Object.values(replaced.formats).map((format) => format.url)];
    assert.ok(newUrls.every((url) => !oldUrls.includes(url)));
    assert.ok(newUrls.every((url) => stored.has(url)));
    assert.deepEqual(deleted, []);
    assert.ok(oldUrls.every((url) => stored.has(url)));
  });

  test("a failed replace leaves the file row exactly as it was, and no reader sees it half replaced", async () => {
    const file = await upload("stays.jpg", await sharp(await artwork(600, 600).png().toBuffer()).jpeg().toBuffer(), "image/jpeg");
    const before = await rawRow(file.id);
    const seen = [];
    onUpload = async () => {
      seen.push(await rawRow(file.id));
    };

    failUploads = true;
    try {
      await assert.rejects(
        replaceWith(file.id, "next.jpg", await sharp(await artwork(500, 500).png().toBuffer()).jpeg().toBuffer(), "image/jpeg"),
        /storage is down/
      );
    } finally {
      failUploads = false;
      onUpload = null;
    }

    assert.ok(seen.length > 0);
    for (const row of seen) {
      assert.equal(row.hash, before.hash);
      assert.deepEqual(row.formats, before.formats);
    }
    assert.deepEqual(await rawRow(file.id), before);
  });

  test("while a replace runs, readers keep seeing the file as it was", async () => {
    const file = await upload("busy.jpg", await sharp(await artwork(700, 700).png().toBuffer()).jpeg().toBuffer(), "image/jpeg");
    const before = await rawRow(file.id);
    const seen = [];
    onUpload = async () => {
      seen.push(await rawRow(file.id));
    };
    let replaced;
    try {
      replaced = await replaceWith(file.id, "busy-new.jpg", await sharp(await artwork(650, 650).png().toBuffer()).jpeg().toBuffer(), "image/jpeg");
    } finally {
      onUpload = null;
    }

    assert.ok(seen.length > 0);
    assert.ok(seen.every((row) => row.hash === before.hash && row.formats !== null));
    assert.notEqual((await rawRow(file.id)).hash, before.hash);
    assert.equal(replaced.id, file.id);
  });

  test("a PNG replaced by an upload stored as WebP gets the WebP extension in its row and key", async () => {
    const png = await artwork(300, 300).png().toBuffer();
    const legacy = await strapi.db.query("plugin::upload.file").create({
      data: { name: "legacy.png", hash: "legacy_0123456789", ext: ".png", mime: "image/png", size: png.length / 1000, width: 300, height: 300, url: "/test/legacy_0123456789.png", provider: strapi.config.get("plugin::upload").provider, folderPath: "/" },
    });

    const replaced = await replaceWith(legacy.id, "new-art.png", await artwork(800, 800).png().toBuffer(), "image/png");

    assert.equal(replaced.mime, "image/webp");
    assert.equal(replaced.ext, ".webp");
    assert.match(replaced.url, /\.webp$/);
    assert.equal(await formatOf(replaced.url), "webp");
    assert.equal((await rawRow(legacy.id)).ext, ".webp");
  });

  test("an upload that found the encoder busy gets its AVIF after its row is committed", async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const blockers = Array.from({ length: MAX_AVIF_WAITING }, () => inAvifSlot(() => gate));

    const file = await upload("later.jpg", await warmPhoto(1300, 1300).jpeg({ quality: 92 }).toBuffer(), "image/jpeg");

    assert.ok(!Object.keys(file.formats).some((key) => key.endsWith("_avif")), "answered with WebP only");
    release();
    await Promise.all(blockers);
    let formats = {};
    for (let attempt = 0; attempt < 100 && !Object.keys(formats).some((key) => key.endsWith("_avif")); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      formats = (await strapi.db.query("plugin::upload.file").findOne({ where: { id: file.id } })).formats;
    }
    const avif = Object.keys(formats).filter((key) => key.endsWith("_avif"));
    assert.ok(avif.length > 0);
    for (const key of avif) {
      assert.equal(await formatOf(formats[key].url), "heif");
      assert.equal(formats[key].width, formats[key.replace("_avif", "")].width);
    }
    assert.ok(Object.keys(file.formats).every((key) => formats[key]?.url === file.formats[key].url), "the WebP sizes are kept");
  });

  test("an image over the pixel limit is refused with a clear message and Strapi keeps serving", async () => {
    const huge = await sharp({ create: { width: 8000, height: 7000, channels: 3, background: "#808080" } }).png().toBuffer();
    const before = await strapi.db.connection("files").count({ count: "*" }).first();

    await assert.rejects(upload("huge.png", huge, "image/png"), (error) => {
      assert.equal(error.name, "ApplicationError");
      assert.match(error.message, /too large to process \(56 MP, over the 50 MP limit\)/);
      return true;
    });

    assert.deepEqual(await strapi.db.connection("files").count({ count: "*" }).first(), before);
    const next = await upload("after-huge.png", await artwork(400, 300).png().toBuffer(), "image/png");
    assert.equal(next.ext, ".webp");
  });

  test("a replace in progress does not hold up a save that attaches the same file", async () => {
    const file = await upload("shared.jpg", await sharp(await artwork(600, 600).png().toBuffer()).jpeg().toBuffer(), "image/jpeg");
    const other = knex({ client: "pg", connection: strapi.db.connection.client.connectionSettings, pool: { min: 0, max: 1 } });
    let attached = null;
    onUpload = async () => {
      if (attached) return;
      attached = other
        .transaction(async (trx) => {
          await trx.raw("set local lock_timeout = '2s'");
          await trx("files_related_mph").insert({ file_id: file.id, related_id: 999999, related_type: "api::product.product", field: "gallery", order: 1 });
        })
        .then(() => "attached", (error) => error.message);
      assert.equal(await attached, "attached");
    };
    try {
      await replaceWith(file.id, "shared-new.jpg", await sharp(await artwork(500, 500).png().toBuffer()).jpeg().toBuffer(), "image/jpeg");
    } finally {
      onUpload = null;
      await other("files_related_mph").where({ file_id: file.id, related_id: 999999 }).delete();
      await other.destroy();
    }
    assert.equal(await attached, "attached");
  });

  test("every stored object is cached for a year", () => {
    assert.equal(wiredForLongCache, true);
    assert.ok(headers.length > 0);
    assert.ok(headers.every((header) => header === CACHE_CONTROL));
    assert.equal(CACHE_CONTROL, "public, max-age=31536000, immutable");
  });

  test("SVG and WebP uploads keep their format", async () => {
    const svg = await upload(
      "logo.svg",
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>'),
      "image/svg+xml"
    );
    const webp = await upload("ready.webp", await artwork(300, 300).webp().toBuffer(), "image/webp");

    assert.equal(svg.ext, ".svg");
    assert.equal(svg.mime, "image/svg+xml");
    assert.equal(webp.ext, ".webp");
    assert.equal(webp.name, "ready.webp");
  });
});
