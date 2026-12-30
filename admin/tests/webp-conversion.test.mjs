import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const knex = require("knex");
const {
  DEFERRED_TTL_MS,
  MAX_AVIF_WAITING,
  MAX_DEFERRED,
  completeDeferredAvif,
  convertToWebp,
  extendUploadPlugin,
  inAvifSlot,
  inBackground,
  withDeferredCleanup,
  withWebpConversion,
} = require("../src/media/webp-conversion.js");
const { BREAKPOINTS, WIDTHS } = require("../src/media/image-sizes.js");
const { MAX_FRAMES } = require("../src/media/image-limits.js");

let directory;

const fileFrom = async (name, buffer, ext) => {
  const filepath = join(directory, name);
  writeFileSync(filepath, buffer);
  return {
    name: `${name}${ext}`,
    hash: `${name}_abc123`,
    ext,
    mime: "application/octet-stream",
    filepath,
    tmpWorkingDirectory: directory,
    size: buffer.length / 1000,
    sizeInBytes: buffer.length,
  };
};

const artwork = (width, height, channels) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><radialGradient id="g"><stop offset="0" stop-color="#e33"/><stop offset="1" stop-color="#36c"/></radialGradient></defs>
    ${channels === 3 ? '<rect width="100%" height="100%" fill="#fff"/>' : ""}
    <ellipse cx="50%" cy="50%" rx="40%" ry="35%" fill="url(#g)"/>
    <circle cx="30%" cy="30%" r="10%" fill="#2a2" fill-opacity="0.6"/>
  </svg>`;
  const image = sharp(Buffer.from(svg));
  return channels === 3 ? image.flatten({ background: "#fff" }) : image;
};

const gradientFrame = (offset) => {
  const data = Buffer.alloc(64 * 64 * 3);
  for (let i = 0; i < data.length; i += 1) data[i] = (i + offset) % 256;
  return data;
};

const readBack = async (file) => sharp(file.filepath, { animated: true }).metadata();

before(() => {
  directory = mkdtempSync(join(tmpdir(), "webp-conversion-"));
  // Deferred AVIF copies go to os.tmpdir(), where a spec file running beside this one keeps its own.
  process.env.TMPDIR = directory;
});

after(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("convertToWebp", () => {
  test("turns a transparent PNG into WebP with alpha, keeping size and name", async () => {
    const png = await artwork(400, 300, 4).png().toBuffer();
    const file = await fileFrom("alpha", png, ".png");

    const converted = await convertToWebp(file);

    assert.equal(converted.ext, ".webp");
    assert.equal(converted.mime, "image/webp");
    assert.equal(converted.name, "alpha.webp");
    assert.equal(converted.hash, file.hash);
    assert.equal(converted.width, 400);
    assert.equal(converted.height, 300);
    assert.equal(converted.sizeInBytes, statSync(converted.filepath).size);
    const meta = await readBack(converted);
    assert.equal(meta.format, "webp");
    assert.equal(meta.hasAlpha, true);
  });

  test("caps the longest side at 2000px without changing the aspect ratio", async () => {
    const jpeg = await artwork(3000, 1500, 3).jpeg({ quality: 95 }).toBuffer();
    const file = await fileFrom("wide", jpeg, ".JPG");

    const converted = await convertToWebp(file);

    assert.equal(converted.width, 2000);
    assert.equal(converted.height, 1000);
    assert.equal(converted.name, "wide.webp");
    assert.equal((await readBack(converted)).format, "webp");
  });

  test("applies EXIF orientation before the metadata is dropped", async () => {
    const jpeg = await artwork(300, 100, 3).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const file = await fileFrom("rotated", jpeg, ".jpg");

    const converted = await convertToWebp(file);

    assert.equal(converted.width, 100);
    assert.equal(converted.height, 300);
  });

  test("applies EXIF orientation even when the WebP is not smaller, so no size is made sideways", async () => {
    const noise = Buffer.alloc(600 * 300 * 3);
    let seed = 9;
    for (let i = 0; i < noise.length; i += 1) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      noise[i] = seed >>> 24;
    }
    const jpeg = await sharp(noise, { raw: { width: 600, height: 300, channels: 3 } }).jpeg({ quality: 25 }).withMetadata({ orientation: 6 }).toBuffer();
    const file = await fileFrom("turned-noise", jpeg, ".jpg");

    const converted = await convertToWebp(file);

    assert.ok(converted.sizeInBytes > jpeg.length);
    assert.deepEqual([converted.width, converted.height], [300, 600]);
    const stored = await readBack(converted);
    assert.deepEqual([stored.width, stored.height, stored.orientation], [300, 600, undefined]);
  });

  test("refuses an animation over the frame limit before decoding it", async () => {
    const frames = Array.from({ length: MAX_FRAMES + 1 }, (_, index) => gradientFrame(index * 37).subarray(0, 8 * 8 * 3));
    const gif = await sharp(Buffer.concat(frames), { raw: { width: 8, height: 8 * frames.length, channels: 3, pageHeight: 8 } })
      .gif({ delay: Array(frames.length).fill(50), loop: 0 })
      .toBuffer();
    const file = await fileFrom("endless", gif, ".gif");

    await assert.rejects(convertToWebp(file), { name: "ImageLimitError", message: /frame limit/ });
  });

  test("keeps every frame of an animated GIF", async () => {
    const frames = [0, 85, 170].map(gradientFrame);
    const gif = await sharp(Buffer.concat(frames), {
      raw: { width: 64, height: 64 * 3, channels: 3, pageHeight: 64 },
    })
      .gif({ delay: [100, 100, 100], loop: 0 })
      .toBuffer();
    const file = await fileFrom("animated", gif, ".gif");

    const converted = await convertToWebp(file);

    const meta = await readBack(converted);
    assert.equal(meta.format, "webp");
    assert.equal(meta.pages, 3);
    assert.equal(converted.width, 64);
    assert.equal(converted.height, 64);
  });

  test("leaves WebP, AVIF-like and SVG files alone", async () => {
    const webp = await fileFrom("already", await artwork(50, 50, 3).webp().toBuffer(), ".webp");
    const svg = await fileFrom(
      "vector",
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'),
      ".svg"
    );
    const text = await fileFrom("notes", Buffer.from("not an image"), ".txt");

    assert.equal(await convertToWebp(webp), null);
    assert.equal(await convertToWebp(svg), null);
    assert.equal(await convertToWebp(text), null);
  });

  test("keeps the original when WebP would not be smaller and nothing was resized", async () => {
    const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#fff" } }).png().toBuffer();
    const file = await fileFrom("dot", png, ".png");
    file.sizeInBytes = 1;

    assert.equal(await convertToWebp(file), null);
  });
});

describe("withWebpConversion", () => {
  const baseService = () => {
    const calls = [];
    return {
      calls,
      service: {
        isImage: async () => true,
        isOptimizableImage: async () => false,
        optimize: async (file) => {
          calls.push(file.name);
          return { ...file, optimizedBy: "strapi" };
        },
        generateThumbnail: async () => "thumbnail",
      },
    };
  };
  const fakeStrapi = { config: { get: () => ({}) } };

  test("treats GIFs as optimizable so they reach the conversion", async () => {
    const { service } = baseService();
    const wrapped = withWebpConversion(service, () => fakeStrapi);
    const gif = await fileFrom("still", await artwork(80, 80, 3).gif().toBuffer(), ".gif");
    const svg = await fileFrom("logo", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), ".svg");

    assert.equal(await wrapped.isOptimizableImage(gif), true);
    assert.equal(await wrapped.isOptimizableImage(svg), false);
  });

  test("returns the WebP file and skips Strapi's own re-encode", async () => {
    const { service, calls } = baseService();
    const wrapped = withWebpConversion(service, () => fakeStrapi);
    const file = await fileFrom("photo", await artwork(200, 200, 3).jpeg({ quality: 95 }).toBuffer(), ".jpg");

    const result = await wrapped.optimize(file);

    assert.equal(result.ext, ".webp");
    assert.deepEqual(calls, []);
  });

  test("falls back to Strapi's optimize for files it does not convert", async () => {
    const { service, calls } = baseService();
    const wrapped = withWebpConversion(service, () => fakeStrapi);
    const file = await fileFrom("ready", await artwork(60, 60, 3).webp().toBuffer(), ".webp");

    const result = await wrapped.optimize(file);

    assert.equal(result.optimizedBy, "strapi");
    assert.deepEqual(calls, ["ready.webp"]);
    assert.equal(await wrapped.generateThumbnail(), "thumbnail");
  });

  const strapiWith = (settings, warnings = []) => ({
    config: { get: () => ({}) },
    log: { warn: (message) => warnings.push(message) },
    plugin: (name) => (name === "upload" ? { service: () => ({ getSettings: async () => settings }) } : undefined),
  });

  test("keeps the upload working with Strapi's optimize when the conversion throws", async () => {
    const { service, calls } = baseService();
    const warnings = [];
    const wrapped = withWebpConversion(service, () => strapiWith({ sizeOptimization: true }, warnings));
    const file = await fileFrom("broken", await artwork(200, 200, 3).png().toBuffer(), ".png");
    file.tmpWorkingDirectory = join(directory, "missing", "directory");

    const result = await wrapped.optimize(file);

    assert.equal(result.optimizedBy, "strapi");
    assert.equal(result.ext, ".png");
    assert.deepEqual(calls, ["broken.png"]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /WebP conversion of broken\.png failed/);
  });

  test("an oversized image keeps its original and the skip is logged, not reported as a failure", async () => {
    const { service, calls } = baseService();
    const warnings = [];
    const wrapped = withWebpConversion(service, () => strapiWith({ sizeOptimization: true }, warnings));
    const frames = Array.from({ length: MAX_FRAMES + 1 }, (_, index) => gradientFrame(index * 37).subarray(0, 8 * 8 * 3));
    const gif = await sharp(Buffer.concat(frames), { raw: { width: 8, height: 8 * frames.length, channels: 3, pageHeight: 8 } })
      .gif({ delay: Array(frames.length).fill(50), loop: 0 })
      .toBuffer();
    const file = await fileFrom("too-long", gif, ".gif");

    const result = await wrapped.optimize(file);

    assert.equal(result.optimizedBy, "strapi");
    assert.deepEqual(calls, ["too-long.gif"]);
    assert.match(warnings[0], /WebP conversion of too-long\.gif was skipped, kept the original: \d+ frames, over the/);
  });

  test("turning size optimization off in the media library also turns the conversion off", async () => {
    const { service, calls } = baseService();
    const wrapped = withWebpConversion(service, () => strapiWith({ sizeOptimization: false }));
    const png = await fileFrom("plain", await artwork(200, 200, 3).png().toBuffer(), ".png");
    const gif = await fileFrom("still-off", await artwork(80, 80, 3).gif().toBuffer(), ".gif");

    const result = await wrapped.optimize(png);

    assert.equal(result.optimizedBy, "strapi");
    assert.equal(result.ext, ".png");
    assert.deepEqual(calls, ["plain.png"]);
    assert.equal(await wrapped.isOptimizableImage(gif), false);
  });

  test("converts when size optimization is on", async () => {
    const { service, calls } = baseService();
    const wrapped = withWebpConversion(service, () => strapiWith({ sizeOptimization: true }));
    const file = await fileFrom("on", await artwork(200, 200, 3).jpeg({ quality: 95 }).toBuffer(), ".jpg");

    assert.equal((await wrapped.optimize(file)).ext, ".webp");
    assert.deepEqual(calls, []);
  });

  test("respects the upload plugin's limitInputPixels", async () => {
    const { service } = baseService();
    const limited = { config: { get: () => ({ limitInputPixels: 100 }) } };
    const wrapped = withWebpConversion(service, () => limited);
    const file = await fileFrom("huge", await artwork(200, 200, 3).png().toBuffer(), ".png");

    assert.equal(await wrapped.isOptimizableImage(file), false);
  });
});

describe("AVIF twins of the WebP breakpoints", () => {
  const photo = (width, height) =>
    sharp(
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <defs><linearGradient id="g"><stop offset="0" stop-color="#222"/><stop offset="1" stop-color="#ddd"/></linearGradient></defs>
        <rect width="100%" height="100%" fill="url(#g)"/><circle cx="50%" cy="50%" r="30%" fill="#a33"/>
      </svg>`)
    ).jpeg({ quality: 92 });

  // What Strapi's own generateResponsiveFormats returns for the configured breakpoints.
  const webpBreakpoints = async (file) => {
    const { width: fileWidth, height: fileHeight } = await sharp(file.filepath).metadata();
    file.width ??= fileWidth;
    file.height ??= fileHeight;
    const formats = [];
    for (const [key, width] of Object.entries(BREAKPOINTS)) {
      if (width >= file.width && width >= file.height) continue;
      const filepath = join(directory, `${key}_${file.hash}`);
      const info = await sharp(file.filepath).resize({ width, height: width, fit: "inside" }).webp({ quality: 80 }).toFile(filepath);
      formats.push({
        key,
        file: { name: `${key}_${file.name}`, hash: `${key}_${file.hash}`, ext: ".webp", mime: "image/webp", filepath, width: info.width, height: info.height, sizeInBytes: info.size },
      });
    }
    return formats;
  };

  const strapiWith = (warnings = []) => ({
    config: { get: () => ({}) },
    log: { warn: (message) => warnings.push(message) },
  });

  const wrap = (generate = webpBreakpoints, warnings = []) =>
    withWebpConversion({ isOptimizableImage: async () => false, optimize: async (f) => f, generateResponsiveFormats: generate }, () => strapiWith(warnings));

  test("the breakpoints are the storefront widths", () => {
    assert.deepEqual(Object.values(BREAKPOINTS), WIDTHS);
    assert.deepEqual(WIDTHS, [200, 400, 600, 800, 1200, 1600]);
  });

  test("adds a smaller AVIF next to every WebP width, never wider than the original", async () => {
    const source = await fileFrom("glass", await photo(900, 900).toBuffer(), ".jpg");
    const webp = await convertToWebp(source);
    const formats = await wrap().generateResponsiveFormats(webp);

    const keys = formats.map(({ key }) => key);
    assert.deepEqual(keys.slice(0, 4), ["w200", "w400", "w600", "w800"]);
    const avif = keys.filter((key) => key.endsWith("_avif"));
    assert.ok(avif.length >= 2);
    assert.ok(avif.every((key) => keys.includes(key.replace("_avif", ""))));
    for (const { key, file } of formats.filter(({ key }) => key.endsWith("_avif"))) {
      const twin = formats.find((format) => format.key === key.replace("_avif", "")).file;
      assert.equal(file.mime, "image/avif");
      assert.equal(file.ext, ".avif");
      assert.equal(file.width, twin.width);
      assert.ok(file.sizeInBytes < twin.sizeInBytes, key);
      assert.equal((await sharp(file.filepath).metadata()).format, "heif");
    }
  });

  test("leaves out an AVIF that would be larger than its WebP", async () => {
    const source = await fileFrom("heavy", await photo(500, 500).toBuffer(), ".jpg");
    const generate = async (file) =>
      (await webpBreakpoints(file)).map((format) => ({ ...format, file: { ...format.file, sizeInBytes: 10 } }));

    const formats = await wrap(generate).generateResponsiveFormats(source);

    assert.deepEqual(formats.map(({ key }) => key), ["w200", "w400"]);
  });

  test("keeps the WebP widths when the AVIF encode fails", async () => {
    const source = await fileFrom("missing", await photo(500, 500).toBuffer(), ".jpg");
    const warnings = [];
    const generate = async (file) => {
      const formats = await webpBreakpoints(file);
      writeFileSync(file.filepath, "no longer an image");
      return formats;
    };

    const formats = await wrap(generate, warnings).generateResponsiveFormats(source);

    assert.deepEqual(formats.map(({ key }) => key), ["w200", "w400"]);
    assert.match(warnings[0], /AVIF for missing\.jpg failed, kept WebP only/);
  });

  test("a file Strapi stored as is still gets AVIF after its filepath was dropped", async () => {
    const webp = await fileFrom("stored-as-is", await photo(900, 900).webp({ quality: 95 }).toBuffer(), ".webp");
    let stored;
    const wrapped = withWebpConversion(
      {
        isOptimizableImage: async () => true,
        optimize: async (file) => file,
        generateResponsiveFormats: (file) => webpBreakpoints({ ...file, filepath: stored }),
      },
      () => strapiWith()
    );

    const optimized = await wrapped.optimize(webp);
    stored = optimized.filepath;
    delete optimized.filepath;
    const formats = await wrapped.generateResponsiveFormats(optimized);

    assert.ok(formats.some(({ key }) => key.endsWith("_avif")));
  });

  test("a source that is gone from disk is reported instead of encoded", async () => {
    const source = await fileFrom("vanished", await photo(500, 500).toBuffer(), ".jpg");
    const warnings = [];
    const generate = async (file) => {
      const formats = await webpBreakpoints(file);
      rmSync(file.filepath);
      return formats;
    };

    const formats = await wrap(generate, warnings).generateResponsiveFormats(source);

    assert.deepEqual(formats.map(({ key }) => key), ["w200", "w400"]);
    assert.match(warnings[0], /AVIF for vanished\.jpg was skipped: its source file is no longer on disk/);
  });

  test("an animated image keeps WebP only", async () => {
    const frames = [0, 85, 170].map(gradientFrame);
    const gif = await sharp(Buffer.concat(frames), { raw: { width: 64, height: 64 * 3, channels: 3, pageHeight: 64 } })
      .gif({ delay: [100, 100, 100], loop: 0 })
      .toBuffer();
    const file = await fileFrom("moving", gif, ".gif");
    const generate = async () => [{ key: "w200", file: { filepath: file.filepath, width: 64, height: 64, hash: "x", sizeInBytes: 99999 } }];

    const formats = await wrap(generate).generateResponsiveFormats(file);

    assert.deepEqual(formats.map(({ key }) => key), ["w200"]);
  });

  const databases = [];
  after(() => Promise.all(databases.map((db) => db.destroy())));

  // A Strapi with a real files table, enough for the deferred AVIF work.
  const strapiWithFiles = async () => {
    const db = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    databases.push(db);
    await db.schema.createTable("files", (table) => {
      table.increments("id");
      table.string("hash");
      table.string("name");
      table.text("formats");
    });
    let current = null;
    const uploaded = [];
    const warnings = [];
    const strapi = {
      config: { get: () => ({}) },
      log: { warn: (message) => warnings.push(message) },
      plugin: () => ({ service: () => ({ upload: async (file) => uploaded.push((file.url = `/u/${file.hash}${file.ext}`)) }) }),
      db: {
        dialect: { client: "sqlite" },
        metadata: { get: () => ({ tableName: "files", attributes: { hash: { columnName: "hash" }, formats: { columnName: "formats" } } }) },
        transaction: (callback) =>
          db.transaction(async (trx) => {
            current = trx;
            try {
              return await callback({ trx });
            } finally {
              current = null;
            }
          }),
        query: () => ({
          findOne: async ({ where }) => {
            const row = await (current ?? db)("files").where(where).first();
            return row && { ...row, formats: JSON.parse(row.formats ?? "null") };
          },
          update: async ({ where, data }) => (current ?? db)("files").where(where).update({ formats: JSON.stringify(data.formats) }),
        }),
      },
    };
    const insert = async (hash, formats) => (await db("files").insert({ hash, name: `${hash}.webp`, formats: JSON.stringify(formats) }))[0];
    const formatsOf = async (id) => JSON.parse((await db("files").where({ id }).first()).formats);
    return { db, strapi, uploaded, warnings, insert, formatsOf };
  };

  // Uploads that arrive together while the encoder is busy: the first MAX_AVIF_WAITING get AVIF in the request.
  const uploadTogether = async (name, count) => {
    const source = await fileFrom(name, await photo(900, 900).toBuffer(), ".jpg");
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const wrapped = wrap(async (file) => {
      const formats = await webpBreakpoints(file);
      await gate;
      return formats;
    });
    const uploads = Array.from({ length: count }, (_, index) => ({ ...source, hash: `${name}_${index}` }));
    const pending = uploads.map((file) => wrapped.generateResponsiveFormats(file));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    const results = await Promise.all(pending);
    const stored = (index) => Object.fromEntries(results[index].map(({ key, file }) => [key, { url: `/u/${file.hash}.webp`, hash: file.hash, width: file.width }]));
    const deferred = uploads.map((upload, index) => ({ upload, index })).filter(({ index }) => !results[index].some(({ key }) => key.endsWith("_avif")));
    return { results, deferred, stored };
  };

  test("an upload queued behind busy AVIF encodes answers with WebP and gets AVIF after its row is written", async () => {
    const { results, deferred, stored } = await uploadTogether("queued", MAX_AVIF_WAITING + 2);
    const files = await strapiWithFiles();

    assert.equal(results.length - deferred.length, MAX_AVIF_WAITING);
    assert.equal(deferred.length, 2);
    assert.ok(results.every((formats) => formats.some(({ key }) => key === "w600")));

    for (const { upload, index } of deferred) {
      const id = await files.insert(upload.hash, stored(index));
      const before = files.uploaded.length;

      assert.equal(await completeDeferredAvif(files.strapi, { id, hash: upload.hash }), true);

      const formats = await files.formatsOf(id);
      const avifKeys = Object.keys(formats).filter((key) => key.endsWith("_avif"));
      assert.ok(avifKeys.length >= 1);
      assert.equal(avifKeys.length, files.uploaded.length - before);
      for (const key of avifKeys) {
        assert.equal(formats[key].mime, "image/avif");
        assert.equal(formats[key].getStream, undefined);
        assert.equal(formats[key].width, formats[key.replace("_avif", "")].width);
      }
      assert.equal(await completeDeferredAvif(files.strapi, { id, hash: upload.hash }), false);
    }
  });

  test("deferred AVIF for a file replaced in the meantime uploads nothing and changes nothing", async () => {
    const { deferred, stored } = await uploadTogether("replaced", MAX_AVIF_WAITING + 3);
    const files = await strapiWithFiles();
    const [before, during, late] = deferred;

    const replacedBefore = await files.insert("replaced_before", stored(before.index));
    assert.equal(await completeDeferredAvif(files.strapi, { id: replacedBefore, hash: before.upload.hash }), true);
    assert.deepEqual(files.uploaded, []);
    assert.deepEqual(await files.formatsOf(replacedBefore), stored(before.index));

    const replacedDuring = await files.insert(during.upload.hash, stored(during.index));
    const query = files.strapi.db.query;
    let lookups = 0;
    files.strapi.db.query = (uid) => ({
      ...query(uid),
      findOne: async (args) => {
        const row = await query(uid).findOne(args);
        if ((lookups += 1) === 1) await files.db("files").where({ id: replacedDuring }).update({ hash: "replaced_while_encoding" });
        return row;
      },
    });
    assert.equal(await completeDeferredAvif(files.strapi, { id: replacedDuring, hash: during.upload.hash }), true);
    files.strapi.db.query = query;
    assert.deepEqual(files.uploaded, [], "nothing is uploaded for a file replaced while its AVIF was encoded");
    assert.deepEqual(await files.formatsOf(replacedDuring), stored(during.index));

    const replacedLate = await files.insert(late.upload.hash, stored(late.index));
    const upload = files.strapi.plugin;
    files.strapi.plugin = () => ({
      service: () => ({
        upload: async (file) => {
          files.uploaded.push(file.hash);
          await files.db("files").where({ id: replacedLate }).update({ hash: "replaced_while_uploading" });
        },
      }),
    });
    assert.equal(await completeDeferredAvif(files.strapi, { id: replacedLate, hash: late.upload.hash }), true);
    files.strapi.plugin = upload;
    assert.ok(files.uploaded.length > 0);
    assert.deepEqual(await files.formatsOf(replacedLate), stored(late.index), "the formats of the new file are left alone");
  });

  test("an encode for an upload in progress runs before deferred work that was queued first", async () => {
    const order = [];
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const running = inBackground(async () => {
      await gate;
      order.push("running");
    });
    const backlog = ["first", "second", "third"].map((name) => inBackground(async () => order.push(name)));
    const request = inAvifSlot(async () => order.push("request"));

    release();
    await Promise.all([running, request, ...backlog]);

    assert.deepEqual(order, ["running", "request", "first", "second", "third"]);
  });

  test("deferred twins are encoded as background work", async () => {
    const { deferred, stored } = await uploadTogether("backlog", MAX_AVIF_WAITING + 1);
    const files = await strapiWithFiles();
    const [{ upload, index }] = deferred;
    const id = await files.insert(upload.hash, stored(index));
    const order = [];
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const blocker = inBackground(() => gate);

    const job = completeDeferredAvif(files.strapi, { id, hash: upload.hash }).then(() => order.push("deferred"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const request = inAvifSlot(async () => order.push("request"));
    release();
    await Promise.all([blocker, job, request]);

    assert.deepEqual(order, ["request", "deferred"]);
    assert.ok(Object.keys(await files.formatsOf(id)).some((key) => key.endsWith("_avif")));
  });

  test("a failed upload or replace drops the AVIF work it deferred, with its temporary copies", async () => {
    const deferredDirectories = () => readdirSync(tmpdir()).filter((name) => name.startsWith("avif-deferred-")).sort();
    const before = deferredDirectories();
    const source = await fileFrom("doomed", await photo(900, 900).toBuffer(), ".jpg");
    const images = wrap();
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const blockers = Array.from({ length: MAX_AVIF_WAITING }, () => inAvifSlot(() => gate));
    const uploads = withDeferredCleanup({
      upload: async (hash) => {
        await images.generateResponsiveFormats({ ...source, hash });
        if (hash.startsWith("doomed")) throw new Error("storage is down");
        return [{ hash }];
      },
      replace: async (hash) => {
        await images.generateResponsiveFormats({ ...source, hash });
        throw new Error("replace failed");
      },
    });

    await assert.rejects(uploads.upload("doomed_upload"), /storage is down/);
    await assert.rejects(uploads.replace("doomed_replace"), /replace failed/);
    await uploads.upload("kept_upload");
    release();
    await Promise.all(blockers);

    const files = await strapiWithFiles();
    assert.equal(await completeDeferredAvif(files.strapi, { id: 1, hash: "doomed_upload" }), false);
    assert.equal(await completeDeferredAvif(files.strapi, { id: 1, hash: "doomed_replace" }), false);
    assert.equal(await completeDeferredAvif(files.strapi, { id: 1, hash: "kept_upload" }), true, "a successful upload keeps its deferred work");
    assert.deepEqual(deferredDirectories(), before);
  });

  test("deferred work is bounded: past the limit an upload keeps WebP only and says so", async () => {
    const warnings = [];
    const { deferred } = await (async () => {
      const source = await fileFrom("flood", await photo(900, 900).toBuffer(), ".jpg");
      let release;
      const gate = new Promise((resolve) => (release = resolve));
      const wrapped = wrap(async (file) => {
        const formats = await webpBreakpoints(file);
        await gate;
        return formats;
      }, warnings);
      const uploads = Array.from({ length: MAX_AVIF_WAITING + MAX_DEFERRED + 2 }, (_, index) => ({ ...source, hash: `flood_${index}` }));
      const pending = uploads.map((file) => wrapped.generateResponsiveFormats(file));
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      const results = await Promise.all(pending);
      return { deferred: uploads.filter((_, index) => !results[index].some(({ key }) => key.endsWith("_avif"))) };
    })();

    assert.equal(deferred.length, MAX_DEFERRED + 2);
    assert.equal(warnings.filter((line) => /was skipped while other uploads were encoding/.test(line)).length, 2);
    const files = await strapiWithFiles();
    for (const upload of deferred) await completeDeferredAvif(files.strapi, { id: 0, hash: upload.hash });
  });

  const deferredDirectories = () => readdirSync(tmpdir()).filter((name) => name.startsWith("avif-deferred-")).sort();
  const skippedWhileBusy = (warnings) => warnings.filter((line) => /was skipped while other uploads were encoding/.test(line)).length;

  // Holds every AVIF slot, so each upload defers its AVIF and the encoder runs nothing until released.
  const busyEncoder = () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const blockers = Array.from({ length: MAX_AVIF_WAITING }, () => inAvifSlot(() => gate));
    return { release: async () => (release(), Promise.all(blockers)) };
  };

  const uploadWhileBusy = async (name, count, warnings) => {
    const source = await fileFrom(name, await photo(900, 900).toBuffer(), ".jpg");
    const images = wrap(webpBreakpoints, warnings);
    const uploads = Array.from({ length: count }, (_, index) => ({ ...source, hash: `${name}_${index}` }));
    for (const upload of uploads) upload.formats = await images.generateResponsiveFormats(upload);
    return uploads;
  };

  const storedFormats = (upload) =>
    Object.fromEntries(upload.formats.map(({ key, file }) => [key, { url: `/u/${file.hash}.webp`, hash: file.hash, width: file.width }]));

  test("deferred work stays counted until its encodes finish, so a backlog cannot pass the limit", async () => {
    const before = deferredDirectories();
    const warnings = [];
    const files = await strapiWithFiles();
    const encoder = busyEncoder();

    const jobs = [];
    try {
      const first = await uploadWhileBusy("wave", MAX_DEFERRED, warnings);
      assert.equal(skippedWhileBusy(warnings), 0);
      for (const upload of first) {
        const id = await files.insert(upload.hash, storedFormats(upload));
        jobs.push(completeDeferredAvif(files.strapi, { id, hash: upload.hash }));
      }
      await new Promise((resolve) => setTimeout(resolve, 300));

      await uploadWhileBusy("overflow", 3, warnings);
      assert.equal(skippedWhileBusy(warnings), 3, "committed jobs still waiting for the encoder count against the limit");
      assert.equal(deferredDirectories().length - before.length, MAX_DEFERRED);
    } finally {
      await encoder.release();
    }
    assert.ok((await Promise.all(jobs)).every(Boolean));
    assert.deepEqual(deferredDirectories(), before, "every source copy is deleted once its encodes finish");
    assert.ok(Object.keys(await files.formatsOf(1)).some((key) => key.endsWith("_avif")));

    const again = busyEncoder();
    const [later] = await uploadWhileBusy("after", 1, warnings);
    assert.equal(skippedWhileBusy(warnings), 3, "the limit frees up once the backlog is done");
    await again.release();
    assert.equal(await completeDeferredAvif(files.strapi, { id: 0, hash: later.hash }), true);
    assert.deepEqual(deferredDirectories(), before);
  });

  test("deferred encodes that start after the time limit are skipped, and their copies deleted", async (t) => {
    const before = deferredDirectories();
    const warnings = [];
    const files = await strapiWithFiles();
    const encoder = busyEncoder();
    const [upload] = await uploadWhileBusy("stale", 1, warnings);
    const [jobDirectory] = deferredDirectories().filter((name) => !before.includes(name));
    const id = await files.insert(upload.hash, storedFormats(upload));
    let done = false;
    const job = completeDeferredAvif(files.strapi, { id, hash: upload.hash }).finally(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 300));

    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    try {
      t.mock.timers.tick(DEFERRED_TTL_MS + 1);
    } finally {
      await encoder.release();
    }
    const encoded = new Set();
    while (!done) {
      try {
        for (const name of readdirSync(join(tmpdir(), jobDirectory))) if (name.startsWith("avif_")) encoded.add(name);
      } catch {}
      await new Promise((resolve) => setImmediate(resolve));
    }
    await job;
    t.mock.timers.reset();

    assert.deepEqual([...encoded], [], "no size is encoded once the job is too old");
    assert.deepEqual(files.uploaded, []);
    assert.ok(!Object.keys(await files.formatsOf(id)).some((key) => key.endsWith("_avif")));
    assert.deepEqual(deferredDirectories(), before);
  });

  test("a deferred job whose row never committed is dropped with its copy after the time limit", async (t) => {
    const before = deferredDirectories();
    const warnings = [];
    const encoder = busyEncoder();
    const [abandoned] = await uploadWhileBusy("abandoned", 1, warnings);
    assert.equal(deferredDirectories().length, before.length + 1);

    let next;
    try {
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      t.mock.timers.tick(DEFERRED_TTL_MS + 1);
      [next] = await uploadWhileBusy("next", 1, warnings);
    } finally {
      t.mock.timers.reset();
      await encoder.release();
    }

    const files = await strapiWithFiles();
    assert.equal(await completeDeferredAvif(files.strapi, { id: 0, hash: abandoned.hash }), false);
    assert.equal(await completeDeferredAvif(files.strapi, { id: 0, hash: next.hash }), true);
    assert.deepEqual(deferredDirectories(), before);
  });
});

describe("extendUploadPlugin", () => {
  test("wraps both object and factory services", () => {
    const service = { optimize: async () => null, isOptimizableImage: async () => false };
    const objectPlugin = extendUploadPlugin({ services: { "image-manipulation": service } });
    assert.notEqual(objectPlugin.services["image-manipulation"], service);
    assert.equal(typeof objectPlugin.services["image-manipulation"].optimize, "function");

    const factoryPlugin = extendUploadPlugin({ services: { "image-manipulation": () => service } });
    const built = factoryPlugin.services["image-manipulation"]({ strapi: {} });
    assert.equal(typeof built.isOptimizableImage, "function");
    assert.notEqual(built.optimize, service.optimize);
  });
});
