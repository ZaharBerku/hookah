import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const knex = require("knex");
const { BACKUP_PREFIX, MANIFEST_KEY, convertMedia, parseArgs, restoreMedia } = require("../scripts/lib/webp-media.js");

const S3 = "https://bucket.s3.us-east-1.amazonaws.com";
const NOW = new Date("2026-12-08T12:00:00.000Z");

const memoryStorage = (objects = new Map()) => {
  const operations = [];
  return {
    objects,
    operations,
    async read(key) {
      return objects.get(key)?.body ?? null;
    },
    async write(key, body, contentType) {
      operations.push(["write", key]);
      objects.set(key, { body, contentType });
    },
    async copy(from, to) {
      operations.push(["copy", from, to]);
      if (!objects.has(from)) throw new Error(`no object ${from}`);
      objects.set(to, objects.get(from));
    },
    async exists(key) {
      return objects.has(key);
    },
  };
};

const photo = (width, height) =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs><radialGradient id="g"><stop offset="0" stop-color="#e33"/><stop offset="1" stop-color="#36c"/></radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/><circle cx="40%" cy="40%" r="20%" fill="#2a2" fill-opacity="0.5"/>
    </svg>`)
  );

const animatedGif = () => {
  const frames = [0, 85, 170].map((offset) => {
    const data = Buffer.alloc(300 * 300 * 3);
    for (let i = 0; i < data.length; i += 1) data[i] = ((i % 900) / 4 + offset) % 256;
    return data;
  });
  return sharp(Buffer.concat(frames), { raw: { width: 300, height: 900, channels: 3, pageHeight: 300 } })
    .gif({ delay: [100, 100, 100], loop: 0 })
    .toBuffer();
};

const binaryNoise = () => {
  const data = Buffer.alloc(256 * 256);
  let seed = 7;
  for (let i = 0; i < data.length; i += 1) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    data[i] = seed & 0x10000 ? 255 : 0;
  }
  return sharp(data, { raw: { width: 256, height: 256, channels: 1 } }).png({ palette: true, colors: 2 }).toBuffer();
};

let db;
let storage;

const addFile = async (id, key, buffer, { mime = "image/png", ext = ".png", formats = null } = {}) => {
  const { width, height } = await sharp(buffer).metadata();
  storage.objects.set(key, { body: buffer, contentType: mime });
  await db("files").insert({
    id,
    name: key.split("/").pop(),
    hash: key.split("/").pop().replace(/\.[a-z]+$/, ""),
    ext,
    mime,
    size: Math.round((buffer.length / 1000) * 100) / 100,
    width,
    height,
    url: `${S3}/${key}`,
    formats: formats && JSON.stringify(formats),
    updated_at: new Date("2026-01-01T00:00:00.000Z"),
  });
};

beforeEach(async () => {
  db = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
  await db.schema.createTable("files", (table) => {
    table.integer("id").primary();
    ["name", "hash", "ext", "mime", "url"].forEach((column) => table.string(column));
    table.float("size");
    table.integer("width");
    table.integer("height");
    table.text("formats");
    table.datetime("updated_at");
  });
  storage = memoryStorage();
});

afterEach(async () => {
  await db.destroy();
});

const run = (options = {}) => convertMedia({ db, storage, apply: true, now: () => NOW, ...options });

describe("convertMedia", () => {
  test("a dry run converts in memory and writes nothing", async () => {
    await addFile(1, "uploads/hookah_abc.png", await photo(1200, 900).png().toBuffer());

    const report = await convertMedia({ db, storage, now: () => NOW });

    assert.equal(report.converted.length, 1);
    assert.ok(report.converted[0].afterKB < report.converted[0].beforeKB);
    assert.deepEqual(storage.operations, []);
    assert.equal((await db("files").first()).mime, "image/png");
  });

  test("backs up every old object and records it before writing the WebP files", async () => {
    const formats = { thumbnail: { url: `${S3}/uploads/thumbnail_hookah_abc.png`, size: 10 } };
    storage.objects.set("uploads/thumbnail_hookah_abc.png", { body: Buffer.from("thumb") });
    await addFile(1, "uploads/hookah_abc.png", await photo(1200, 900).png().toBuffer(), { formats });

    await run();

    const firstWrite = storage.operations.findIndex(([kind, key]) => kind === "write" && key !== MANIFEST_KEY);
    const copies = storage.operations.slice(0, firstWrite).filter(([kind]) => kind === "copy");
    assert.deepEqual(
      copies.map(([, from, to]) => [from, to]),
      [
        ["uploads/hookah_abc.png", `${BACKUP_PREFIX}/uploads/hookah_abc.png`],
        ["uploads/thumbnail_hookah_abc.png", `${BACKUP_PREFIX}/uploads/thumbnail_hookah_abc.png`],
      ]
    );
    const manifestBeforeWrites = storage.operations.slice(0, firstWrite).some(([kind, key]) => kind === "write" && key === MANIFEST_KEY);
    assert.ok(manifestBeforeWrites);
    assert.ok(storage.objects.has("uploads/hookah_abc.png"), "the original stays in place");
    assert.ok(storage.objects.has("uploads/thumbnail_hookah_abc.png"));
  });

  test("points the same file row at the WebP original and its breakpoints", async () => {
    await addFile(7, "uploads/hookah_abc.png", await photo(2400, 1800).png().toBuffer());

    const report = await run();

    assert.equal(report.converted.length, 1);
    const row = await db("files").where({ id: 7 }).first();
    assert.equal(row.url, `${S3}/uploads/hookah_abc_webp.webp`);
    assert.equal(row.ext, ".webp");
    assert.equal(row.mime, "image/webp");
    assert.equal(row.hash, "hookah_abc_webp");
    assert.equal(row.name, "hookah_abc.webp");
    assert.equal(row.width, 2000);
    assert.equal(row.height, 1500);
    assert.ok(row.size > 0 && row.size < report.converted[0].beforeKB);
    assert.equal(new Date(row.updated_at).toISOString(), NOW.toISOString());
    const formats = JSON.parse(row.formats);
    const webpKeys = Object.keys(formats).filter((key) => !key.endsWith("_avif")).sort();
    assert.deepEqual(webpKeys, ["thumbnail", "w1200", "w1600", "w200", "w400", "w600", "w800"]);
    for (const [key, format] of Object.entries(formats)) {
      const ext = key.endsWith("_avif") ? "avif" : "webp";
      const object = new URL(format.url).pathname.slice(1);
      assert.match(object, new RegExp(`^uploads/.*_hookah_abc_webp\\.${ext}$`));
      assert.equal(format.mime, `image/${ext}`);
      assert.equal((await sharp(storage.objects.get(object).body).metadata()).format, ext === "avif" ? "heif" : "webp");
    }
    assert.equal(formats.w1600.width, 1600);
    for (const key of Object.keys(formats).filter((key) => key.endsWith("_avif"))) {
      assert.ok(formats[key].size < formats[key.replace("_avif", "")].size, key);
      assert.equal(formats[key].width, formats[key.replace("_avif", "")].width);
    }
    assert.equal((await sharp(storage.objects.get("uploads/hookah_abc_webp.webp").body).metadata()).format, "webp");
  });

  test("a second run finds nothing left to convert", async () => {
    await addFile(1, "uploads/a_abc.png", await photo(800, 600).png().toBuffer());
    await run();
    const operations = storage.operations.length;

    const again = await run();

    assert.equal(again.scanned, 0);
    assert.equal(storage.operations.length, operations);
  });

  test("skips a file whose WebP would be heavier and leaves it untouched", async () => {
    await addFile(3, "uploads/dot_abc.png", await binaryNoise());

    const report = await run();

    assert.equal(report.converted.length, 0);
    assert.equal(report.skipped[0].id, 3);
    assert.deepEqual(storage.operations, []);
    assert.equal((await db("files").first()).url, `${S3}/uploads/dot_abc.png`);
    assert.equal(report.skipped[0].reason, "WebP is not smaller than the source");
  });

  test("keeps an animated GIF animated", async () => {
    const gif = await animatedGif();
    const pages = (await sharp(gif, { animated: true }).metadata()).pages;
    await addFile(4, "uploads/smoke_abc.gif", gif, { mime: "image/gif", ext: ".gif" });

    const report = await run();

    assert.deepEqual(report.converted.map(({ id, animated }) => [id, animated]), [[4, true]]);
    const row = await db("files").where({ id: 4 }).first();
    const stored = await sharp(storage.objects.get(new URL(row.url).pathname.slice(1)).body, { animated: true }).metadata();
    assert.equal(stored.format, "webp");
    assert.equal(stored.pages, pages);
    const thumbnail = JSON.parse(row.formats).thumbnail;
    const thumbnailMeta = await sharp(storage.objects.get(new URL(thumbnail.url).pathname.slice(1)).body, { animated: true }).metadata();
    assert.equal(thumbnailMeta.pages, pages);
  });

  test("a missing original is reported and the rest of the run goes on", async () => {
    await addFile(1, "uploads/a_abc.png", await photo(800, 600).png().toBuffer());
    await addFile(2, "uploads/b_abc.png", await photo(800, 600).png().toBuffer());
    storage.objects.delete("uploads/a_abc.png");

    const report = await run();

    assert.deepEqual(report.failed.map(({ id }) => id), [1]);
    assert.deepEqual(report.converted.map(({ id }) => id), [2]);
  });
});

describe("backfill of JPEG and WebP files", () => {
  test("is off by default and leaves JPEG files to the conversion run untouched", async () => {
    await addFile(1, "uploads/photo_abc.jpg", await photo(1300, 1300).jpeg({ quality: 90 }).toBuffer(), { mime: "image/jpeg", ext: ".jpg" });

    const report = await run();

    assert.equal(report.scanned, 0);
    assert.deepEqual(storage.operations, []);
  });

  test("a dry run reports the files and storage the widths and AVIF would add", async () => {
    await addFile(1, "uploads/photo_abc.jpg", await photo(1300, 1300).jpeg({ quality: 90 }).toBuffer(), { mime: "image/jpeg", ext: ".jpg" });

    const report = await convertMedia({ db, storage, backfill: true, now: () => NOW });

    assert.equal(report.converted.length, 1);
    assert.ok(report.converted[0].files >= 6);
    assert.ok(report.addedKB > 0);
    assert.deepEqual(storage.operations, []);
  });

  test("keeps the original, adds the storefront widths with AVIF twins and is not repeated", async () => {
    const jpeg = await photo(1300, 1300).jpeg({ quality: 90 }).toBuffer();
    await addFile(1, "uploads/photo_abc.jpg", jpeg, { mime: "image/jpeg", ext: ".jpg" });

    await run({ backfill: true });
    const row = await db("files").where({ id: 1 }).first();
    const formats = JSON.parse(row.formats);

    assert.equal(row.url, `${S3}/uploads/photo_abc.jpg`);
    assert.equal(row.mime, "image/jpeg");
    assert.deepEqual(
      Object.keys(formats).filter((key) => /^w\d+$/.test(key)).map((key) => formats[key].width).sort((a, b) => a - b),
      [200, 400, 600, 800, 1200]
    );
    assert.ok(Object.keys(formats).some((key) => key.endsWith("_avif")));
    assert.ok(!storage.operations.some(([kind]) => kind === "copy"));
    assert.deepEqual(storage.objects.get("uploads/photo_abc.jpg").body, jpeg);
    const operations = storage.operations.length;
    assert.equal((await run({ backfill: true })).scanned, 0);
    assert.equal(storage.operations.length, operations);

    assert.deepEqual((await restoreMedia({ db, storage, now: () => NOW })).restored, [1]);
    assert.equal((await db("files").where({ id: 1 }).first()).formats, null);
  });
});

test("a backfill gives an upload that kept WebP only its AVIF twins and rewrites nothing", async () => {
  const jpeg = await photo(900, 900).jpeg({ quality: 90 }).toBuffer();
  const w600 = await sharp(jpeg).resize(600).webp({ quality: 80 }).toBuffer();
  storage.objects.set("uploads/w600_glass_abc.webp", { body: w600 });
  const formats = {
    w600: { url: `${S3}/uploads/w600_glass_abc.webp`, hash: "w600_glass_abc", width: 600, height: 600, size: 500, mime: "image/webp" },
  };
  await addFile(9, "uploads/glass_abc.webp", await sharp(jpeg).webp({ quality: 90 }).toBuffer(), { mime: "image/webp", ext: ".webp", formats });

  await run({ backfill: true });

  const written = storage.operations.filter(([kind, key]) => kind === "write" && key !== MANIFEST_KEY).map(([, key]) => key);
  assert.deepEqual(written, ["uploads/avif_w600_glass_abc.avif"]);
  const stored = JSON.parse((await db("files").where({ id: 9 }).first()).formats);
  assert.deepEqual(Object.keys(stored), ["w600", "w600_avif"]);
  assert.equal(stored.w600.url, formats.w600.url);
});

describe("restoreMedia", () => {
  test("points the rows back at the original files and restores missing originals from the backup", async () => {
    const original = await photo(1200, 900).png().toBuffer();
    await addFile(1, "uploads/hookah_abc.png", original);
    const before = await db("files").where({ id: 1 }).first();
    await run();
    storage.objects.delete("uploads/hookah_abc.png");

    const report = await restoreMedia({ db, storage, now: () => NOW });

    assert.deepEqual(report.restored, [1]);
    const row = await db("files").where({ id: 1 }).first();
    for (const field of ["url", "ext", "mime", "size", "hash", "name", "width", "height"]) {
      assert.equal(row[field], before[field], field);
    }
    assert.deepEqual(storage.objects.get("uploads/hookah_abc.png").body, original);
    assert.equal(new Date(row.updated_at).toISOString(), NOW.toISOString());
    assert.deepEqual((await restoreMedia({ db, storage, now: () => NOW })).restored, []);
  });

  test("leaves a file alone when an editor changed it after the conversion", async () => {
    await addFile(1, "uploads/hookah_abc.png", await photo(1200, 900).png().toBuffer());
    await run();
    await db("files").where({ id: 1 }).update({ url: `${S3}/uploads/other.webp` });

    const report = await restoreMedia({ db, storage, now: () => NOW });

    assert.deepEqual(report.restored, []);
    assert.equal(report.skipped[0].reason, "the file was changed after the conversion");
  });
});

test("the conversion only writes when asked to", () => {
  assert.deepEqual(parseArgs([]), { apply: false, restore: false, refresh: false, backfill: false, limit: null, ids: [] });
  assert.deepEqual(parseArgs(["--apply", "--limit", "20", "--id", "4,5", "--refresh", "--backfill"]), {
    apply: true,
    restore: false,
    refresh: true,
    backfill: true,
    limit: 20,
    ids: [4, 5],
  });
  assert.throws(() => parseArgs(["--apply", "--restore"]), /exclude/);
  assert.throws(() => parseArgs(["--limit", "x"]), /incomplete/);
});
