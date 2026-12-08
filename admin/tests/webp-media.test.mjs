import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const knex = require("knex");
const {
  ObjectExistsError,
  RUN_LOCK,
  convertMedia,
  layoutOf,
  parseArgs,
  providerKey,
  restoreMedia,
  stopOnSignals,
} = require("../scripts/lib/webp-media.js");
const { EventEmitter } = require("node:events");
const { MAX_FRAMES, MAX_INPUT_PIXELS, limitReason } = require("../src/media/image-limits.js");

const BUCKET = "bucket";
const S3 = `https://${BUCKET}.s3.us-east-1.amazonaws.com`;
const NOW = new Date("2026-12-08T12:00:00.000Z");
const FRESH = /_[0-9a-f]{10}$/;

const memoryStorage = () => {
  const objects = new Map();
  const operations = [];
  const hooks = {};
  return {
    bucket: BUCKET,
    objects,
    operations,
    hooks,
    async read(key) {
      await hooks.read?.(key);
      return objects.get(key)?.body ?? null;
    },
    async exists(key) {
      return objects.has(key);
    },
    async list(prefix) {
      return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
    },
    async put(key, body, options = {}) {
      await hooks.put?.(key, options);
      operations.push(["put", key, options.visibility, Boolean(options.ifAbsent)]);
      if (options.ifAbsent && objects.has(key)) throw new ObjectExistsError(key);
      objects.set(key, { body, contentType: options.contentType, visibility: options.visibility });
    },
    async copy(from, to, options = {}) {
      await hooks.copy?.(from, to);
      operations.push(["copy", from, to, options.visibility]);
      if (!objects.has(from)) throw Object.assign(new Error(`no object ${from}`), { name: "NoSuchKey" });
      if (options.ifAbsent && objects.has(to)) throw new ObjectExistsError(to);
      objects.set(to, { body: objects.get(from).body, contentType: options.contentType, visibility: options.visibility });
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

// AVIF beats WebP on this one at the larger widths.
const warmPhoto = (width, height) =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs><radialGradient id="g"><stop offset="0" stop-color="#3a2a1a"/><stop offset="1" stop-color="#d8c8b0"/></radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/><circle cx="40%" cy="45%" r="25%" fill="#222"/>
    </svg>`)
  );

const animatedGif = ({ size = 300, frames = 3 } = {}) => {
  const data = Buffer.concat(
    Array.from({ length: frames }, (_, frame) => {
      const pixels = Buffer.alloc(size * size * 3);
      for (let i = 0; i < pixels.length; i += 1) pixels[i] = ((i % (size * 3)) / 4 + frame * 37) % 256;
      return pixels;
    })
  );
  return sharp(data, { raw: { width: size, height: size * frames, channels: 3, pageHeight: size } })
    .gif({ delay: Array(frames).fill(100), loop: 0 })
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

const harnesses = [
  {
    name: "a files table on SQLite",
    skip: false,
    async start() {},
    async stop() {
      await this.db?.destroy();
    },
    async reset() {
      await this.db?.destroy();
      this.db = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
      await this.db.schema.createTable("files", (table) => {
        table.increments("id");
        ["name", "hash", "ext", "mime", "url", "provider"].forEach((column) => table.string(column));
        table.float("size");
        table.integer("width");
        table.integer("height");
        table.text("formats");
        table.datetime("updated_at");
      });
    },
    async insert(row) {
      const [id] = await this.db("files").insert({ ...row, formats: row.formats && JSON.stringify(row.formats) });
      return id;
    },
  },
  {
    name: "Strapi's files table on Postgres",
    skip: SKIP_REASON,
    async start() {
      this.app = await startStrapi({ name: "webp_media" });
      this.db = this.app.strapi.db.connection;
    },
    async stop() {
      await this.app?.stop();
    },
    async reset() {
      await this.db("files").delete();
    },
    async insert(row) {
      const file = await this.app.strapi.db.query("plugin::upload.file").create({ data: { ...row, folderPath: "/" } });
      return file.id;
    },
  },
];

for (const harness of harnesses) {
  describe(`the media conversion on ${harness.name}`, { skip: harness.skip }, () => {
    let storage;
    const layout = layoutOf("");

    before(() => harness.start());
    after(() => harness.stop());
    beforeEach(async () => {
      await harness.reset();
      storage = memoryStorage();
    });

    const db = () => harness.db;
    const rowOf = async (id) => {
      const row = await db()("files").where({ id }).first();
      if (!row) return row;
      return { ...row, size: Number(row.size), formats: typeof row.formats === "string" ? JSON.parse(row.formats) : row.formats };
    };
    const keyOf = (url) => decodeURIComponent(new URL(url).pathname.slice(1));
    const entryOf = (id) => {
      const object = storage.objects.get(layout.entry(id));
      return object && JSON.parse(object.body.toString("utf8"));
    };

    const addFile = async (key, buffer, { mime = "image/png", ext = ".png", formats = null, provider = "aws-s3", url } = {}) => {
      const { width, height, pageHeight } = await sharp(buffer).metadata();
      storage.objects.set(key, { body: buffer, contentType: mime, visibility: "public" });
      return harness.insert({
        name: key.split("/").pop(),
        hash: key.split("/").pop().replace(/\.[a-z]+$/, ""),
        ext,
        mime,
        size: Math.round((buffer.length / 1000) * 100) / 100,
        width,
        height: pageHeight ?? height,
        url: url ?? `${S3}/${key}`,
        formats,
        provider,
        updated_at: new Date("2026-01-01T00:00:00.000Z"),
      });
    };

    const options = (extra = {}) => ({ db: db(), storage, bucket: BUCKET, rootPath: "", now: () => NOW, ...extra });
    const run = (extra = {}) => convertMedia(options({ apply: true, ...extra }));
    const restore = (extra = {}) => restoreMedia(options({ apply: true, ...extra }));
    const publicWrites = () => storage.operations.filter(([kind, , visibility]) => kind === "put" && visibility === "public");

    describe("convertMedia", () => {
      test("a dry run converts in memory and writes nothing", async () => {
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer());

        const report = await convertMedia(options());

        assert.equal(report.converted.length, 1);
        assert.ok(report.converted[0].afterKB < report.converted[0].beforeKB);
        assert.deepEqual(storage.operations, []);
        assert.equal((await rowOf(id)).mime, "image/png");
      });

      test("copies every old object to a private backup and records the planned row before anything public is written", async () => {
        const formats = { thumbnail: { url: `${S3}/thumbnail_hookah_abc.png`, hash: "thumbnail_hookah_abc", ext: ".png", mime: "image/png", size: 10 } };
        storage.objects.set("thumbnail_hookah_abc.png", { body: Buffer.from("thumb") });
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer(), { formats });
        let entryAtFirstWrite;
        let rowAtFirstWrite;
        storage.hooks.put = async (key, { visibility }) => {
          if (visibility === "public" && !entryAtFirstWrite) {
            entryAtFirstWrite = entryOf(id);
            rowAtFirstWrite = await rowOf(id);
          }
        };

        await run();

        const firstPublic = storage.operations.findIndex(([kind, , visibility]) => kind === "put" && visibility === "public");
        const copies = storage.operations.slice(0, firstPublic).filter(([kind]) => kind === "copy");
        assert.deepEqual(copies, [
          ["copy", "hookah_abc.png", layout.backup("hookah_abc.png"), "private"],
          ["copy", "thumbnail_hookah_abc.png", layout.backup("thumbnail_hookah_abc.png"), "private"],
        ]);
        assert.ok(storage.operations.slice(0, firstPublic).some(([kind, key, visibility]) => kind === "put" && key === layout.entry(id) && visibility === "private"));
        const row = await rowOf(id);
        assert.equal(rowAtFirstWrite.url, `${S3}/hookah_abc.png`);
        assert.equal(entryAtFirstWrite.steps.at(-1).after.url, row.url);
        assert.equal(entryAtFirstWrite.original.url, `${S3}/hookah_abc.png`);
        assert.ok(storage.objects.has("hookah_abc.png"), "the original stays in place");
        assert.ok(storage.objects.has("thumbnail_hookah_abc.png"));
        assert.ok(publicWrites().length > 0 && publicWrites().every(([, , , ifAbsent]) => ifAbsent), "public objects are only created, never overwritten");
      });

      test("points the same file row at fresh WebP keys laid out as the upload provider lays them out", async () => {
        const id = await addFile("hookah_abc.png", await photo(2400, 1800).png().toBuffer());

        const report = await run();

        assert.equal(report.converted.length, 1);
        const row = await rowOf(id);
        assert.match(row.hash, /^hookah_abc_[0-9a-f]{10}$/);
        assert.equal(row.url, `${S3}/${row.hash}.webp`);
        assert.equal(row.ext, ".webp");
        assert.equal(row.mime, "image/webp");
        assert.equal(row.name, "hookah_abc.webp");
        assert.equal(row.width, 2000);
        assert.equal(row.height, 1500);
        assert.ok(row.size > 0 && row.size < report.converted[0].beforeKB);
        assert.equal(new Date(row.updated_at).toISOString(), NOW.toISOString());
        const webpKeys = Object.keys(row.formats).filter((key) => !key.endsWith("_avif")).sort();
        assert.deepEqual(webpKeys, ["thumbnail", "w1200", "w1600", "w200", "w400", "w600", "w800"]);
        for (const [key, format] of Object.entries(row.formats)) {
          const ext = key.endsWith("_avif") ? "avif" : "webp";
          assert.equal(keyOf(format.url), providerKey(format, ""));
          assert.equal(format.mime, `image/${ext}`);
          assert.ok(format.hash.endsWith(row.hash), format.hash);
          assert.equal((await sharp(storage.objects.get(keyOf(format.url)).body).metadata()).format, ext === "avif" ? "heif" : "webp");
        }
        assert.equal(row.formats.w1600.width, 1600);
        for (const key of Object.keys(row.formats).filter((key) => key.endsWith("_avif"))) {
          assert.ok(row.formats[key].size < row.formats[key.replace("_avif", "")].size, key);
          assert.equal(row.formats[key].width, row.formats[key.replace("_avif", "")].width);
        }
        assert.equal(keyOf(row.url), providerKey(row, ""));
      });

      test("a second run finds nothing left to convert", async () => {
        await addFile("a_abc.png", await photo(800, 600).png().toBuffer());
        await run();
        const operations = storage.operations.length;

        const again = await run();

        assert.equal(again.scanned, 0);
        assert.equal(storage.operations.length, operations);
      });

      test("skips a file whose WebP would be heavier and leaves it untouched", async () => {
        const id = await addFile("dot_abc.png", await binaryNoise());

        const report = await run();

        assert.equal(report.converted.length, 0);
        assert.deepEqual(report.skipped.map(({ id: skipped, reason }) => [skipped, reason]), [[id, "WebP is not smaller than the source"]]);
        assert.deepEqual(publicWrites(), []);
        assert.equal((await rowOf(id)).url, `${S3}/dot_abc.png`);
        assert.equal(storage.objects.get(layout.entry(id)).visibility, "private");
        assert.deepEqual(entryOf(id).steps, []);
        assert.deepEqual((await restore()).skipped, [{ id, reason: "the file was never changed" }]);
      });

      test("a file skipped after encoding is not encoded again in later batches, unless --id names it", async () => {
        const id = await addFile("dot_abc.png", await binaryNoise());
        await run();
        const reads = [];
        storage.hooks.read = async (key) => reads.push(key);

        const later = await run();

        assert.deepEqual(later.skipped.map(({ id: skipped, reason }) => [skipped, reason]), [[id, "skipped in an earlier run: WebP is not smaller than the source"]]);
        assert.ok(!reads.includes("dot_abc.png"), "the source is not read again");
        const named = await run({ ids: [id] });
        assert.deepEqual(named.skipped.map(({ reason }) => reason), ["WebP is not smaller than the source"]);
        assert.ok(reads.includes("dot_abc.png"));

        await db()("files").where({ id }).update({ hash: "dot_new", url: `${S3}/dot_new.png` });
        storage.objects.set("dot_new.png", { body: await photo(900, 700).png().toBuffer(), visibility: "public" });
        assert.deepEqual((await run()).converted.map(({ id: converted }) => converted), [id], "a replaced file is looked at again");
        assert.deepEqual((await restore()).restored, [id]);
        assert.equal((await rowOf(id)).url, `${S3}/dot_new.png`, "restore goes back to the file as it was converted, not as it was skipped");
      });

      test("keeps an animated GIF animated", async () => {
        const gif = await animatedGif();
        const pages = (await sharp(gif, { animated: true }).metadata()).pages;
        const id = await addFile("smoke_abc.gif", gif, { mime: "image/gif", ext: ".gif" });

        const report = await run();

        assert.deepEqual(report.converted.map((line) => [line.id, line.animated]), [[id, true]]);
        const row = await rowOf(id);
        const stored = await sharp(storage.objects.get(keyOf(row.url)).body, { animated: true }).metadata();
        assert.equal(stored.format, "webp");
        assert.equal(stored.pages, pages);
        const thumbnail = await sharp(storage.objects.get(keyOf(row.formats.thumbnail.url)).body, { animated: true }).metadata();
        assert.equal(thumbnail.pages, pages);
      });

      test("applies EXIF orientation to the WebP original and every size made from it", async () => {
        const png = await warmPhoto(1300, 700).png().withMetadata({ orientation: 6 }).toBuffer();
        const id = await addFile("turned_abc.png", png);

        await run();

        const row = await rowOf(id);
        assert.deepEqual([row.width, row.height], [700, 1300]);
        const main = await sharp(storage.objects.get(keyOf(row.url)).body).metadata();
        assert.deepEqual([main.width, main.height], [700, 1300]);
        assert.ok(row.formats.w1200_avif);
        for (const [key, format] of Object.entries(row.formats)) {
          const pixels = await sharp(storage.objects.get(keyOf(format.url)).body).metadata();
          assert.ok(pixels.height > pixels.width, `${key} is ${pixels.width}x${pixels.height}`);
          assert.deepEqual([pixels.width, pixels.height], [format.width, format.height], key);
        }
      });

      test("an animation over the frame limit is skipped and reported", async () => {
        const id = await addFile("long_abc.gif", await animatedGif({ size: 8, frames: MAX_FRAMES + 1 }), { mime: "image/gif", ext: ".gif" });

        const report = await run();

        assert.equal(report.skipped[0].id, id);
        assert.match(report.skipped[0].reason, /frame limit/);
        assert.deepEqual(publicWrites(), []);
        assert.match(entryOf(id).skipped.convert.reason, /frame limit/);
      });

      test("a missing original is reported and the rest of the run goes on", async () => {
        const first = await addFile("a_abc.png", await photo(800, 600).png().toBuffer());
        const second = await addFile("b_abc.png", await photo(800, 600).png().toBuffer());
        storage.objects.delete("a_abc.png");

        const report = await run();

        assert.deepEqual(report.failed.map(({ id }) => id), [first]);
        assert.deepEqual(report.converted.map(({ id }) => id), [second]);
      });

      test("--limit counts converted files, not skipped or failing ones", async () => {
        await addFile("dot_abc.png", await binaryNoise());
        const missing = await addFile("gone_abc.png", await photo(600, 600).png().toBuffer());
        storage.objects.delete("gone_abc.png");
        const third = await addFile("c_abc.png", await photo(700, 600).png().toBuffer());
        const fourth = await addFile("d_abc.png", await photo(700, 600).png().toBuffer());

        const report = await run({ limit: 1 });

        assert.deepEqual(report.converted.map(({ id }) => id), [third]);
        assert.deepEqual(report.failed.map(({ id }) => id), [missing]);
        assert.equal(report.skipped.length, 1);
        assert.equal((await rowOf(fourth)).mime, "image/png");
        assert.deepEqual(report.summary.skipped, { "WebP is not smaller than the source": 1 });
        assert.equal(report.summary.converted, 1);
        assert.equal(report.summary.failed, 1);
      });

      test("only rows the upload provider stored in this bucket are touched", async () => {
        const local = await addFile("local_abc.png", await photo(600, 600).png().toBuffer(), { provider: "local" });
        const elsewhere = await addFile("cdn_abc.png", await photo(600, 600).png().toBuffer(), { url: "https://cdn.example.com/cdn_abc.png" });
        const renamed = await addFile("x_abc.png", await photo(600, 600).png().toBuffer(), { url: `${S3}/other-name.png` });

        const report = await run();

        assert.deepEqual(
          report.skipped.map(({ id, reason }) => [id, reason]),
          [
            [local, "stored by the local provider"],
            [elsewhere, "not stored in the bucket bucket"],
            [renamed, "its object key does not follow the upload provider's layout"],
          ]
        );
        assert.deepEqual(storage.operations, []);
      });
    });

    describe("files edited while a run is going on", () => {
      test("a file the editor replaced after the run listed it is left as the editor saved it", async () => {
        await addFile("a_abc.png", await photo(900, 700).png().toBuffer());
        const second = await addFile("b_abc.png", await photo(900, 700).png().toBuffer());
        storage.hooks.read = async (key) => {
          if (key !== "a_abc.png") return;
          storage.objects.set("b_new.jpg", { body: await photo(500, 500).jpeg().toBuffer() });
          await db()("files").where({ id: second }).update({ url: `${S3}/b_new.jpg`, hash: "b_new", ext: ".jpg", mime: "image/jpeg", width: 500, height: 500, name: "editor-new.jpg" });
        };

        const report = await run();

        const row = await rowOf(second);
        assert.deepEqual([row.url, row.name, row.mime], [`${S3}/b_new.jpg`, "editor-new.jpg", "image/jpeg"]);
        assert.deepEqual(report.skipped.map(({ id, reason }) => [id, reason]), [[second, "changed during the run"]]);
        assert.equal(entryOf(second), undefined);
      });

      test("a replace that lands while the file is being converted wins, and the entry records no after", async () => {
        const id = await addFile("b_abc.png", await photo(900, 700).png().toBuffer());
        storage.hooks.read = async (key) => {
          if (key !== "b_abc.png") return;
          storage.objects.set("b_new.png", { body: await photo(500, 500).png().toBuffer() });
          await db()("files").where({ id }).update({ url: `${S3}/b_new.png`, hash: "b_new", name: "editor-new.png", width: 500, height: 500 });
        };

        const report = await run();

        const row = await rowOf(id);
        assert.deepEqual([row.url, row.hash, row.name, row.mime], [`${S3}/b_new.png`, "b_new", "editor-new.png", "image/png"]);
        assert.deepEqual(report.converted, []);
        assert.deepEqual(report.skipped.map(({ id: skipped, reason }) => [skipped, reason]), [[id, "changed during the run"]]);
        const [step] = entryOf(id).steps;
        assert.equal(step.status, "changed during the run");
        assert.equal(step.after, null);
        assert.ok(step.objects.length > 0);

        storage.hooks.read = null;
        const restored = await restore();
        assert.deepEqual(restored.restored, []);
        assert.equal((await rowOf(id)).url, `${S3}/b_new.png`);
      });
    });

    describe("the backup and the run lock", () => {
      test("lives under the provider's root path and names the database it belongs to", async () => {
        const staged = await addFile("staging/hookah_abc.png", await photo(800, 600).png().toBuffer());
        const outside = await addFile("hookah_def.png", await photo(800, 600).png().toBuffer());
        const staging = layoutOf("/staging/");

        const report = await run({ rootPath: "/staging/" });

        assert.equal(staging.prefix, "staging/webp-conversion-backup/");
        assert.deepEqual(report.converted.map(({ id }) => id), [staged]);
        assert.deepEqual(report.skipped.map(({ id, reason }) => [id, reason]), [[outside, "its object key does not follow the upload provider's layout"]]);
        const manifest = JSON.parse(storage.objects.get(staging.manifest).body.toString("utf8"));
        assert.equal(manifest.bucket, BUCKET);
        assert.equal(manifest.rootPath, "staging");
        assert.ok(manifest.database.name && manifest.database.host);
        assert.ok(storage.objects.has(staging.entry(staged)));
        assert.ok(storage.objects.has(staging.backup("staging/hookah_abc.png")));
        const row = await rowOf(staged);
        assert.match(keyOf(row.url), /^staging\/hookah_abc_[0-9a-f]{10}\.webp$/);
        assert.ok([...storage.objects.keys()].filter((key) => key.includes("webp-conversion-backup")).every((key) => key.startsWith("staging/")));
        assert.equal(storage.objects.get(staging.manifest).visibility, "private");
      });

      test("refuses to run with a backup that belongs to another database", async () => {
        const id = await addFile("hookah_abc.png", await photo(800, 600).png().toBuffer());
        storage.objects.set(layout.manifest, {
          body: Buffer.from(JSON.stringify({ version: 2, database: { name: "production", host: "db.internal" }, bucket: BUCKET, rootPath: "" })),
        });
        const operations = storage.operations.length;

        await assert.rejects(run(), /belongs to database production on db\.internal/);
        await assert.rejects(restore(), /belongs to database production on db\.internal/);
        assert.equal(storage.operations.length, operations);
        assert.equal((await rowOf(id)).mime, "image/png");
      });

      test("refuses to run over a manifest an older version of the tool wrote", async () => {
        await addFile("hookah_abc.png", await photo(800, 600).png().toBuffer());
        storage.objects.set(layout.manifest, { body: Buffer.from(JSON.stringify({ version: 1, entries: {} })) });

        await assert.rejects(run(), /older version of this tool/);
      });

      test("a second run cannot start while one holds the lock, and every converted row can be restored", async () => {
        const ids = [];
        for (let i = 0; i < 4; i += 1) ids.push(await addFile(`p${i}_abc.png`, await photo(700 + i, 500).png().toBuffer()));

        const results = await Promise.allSettled([run({ ids: ids.slice(0, 2) }), run({ ids: ids.slice(2) })]);

        const rejected = results.filter(({ status }) => status === "rejected");
        assert.equal(rejected.length, 1);
        assert.match(rejected[0].reason.message, /another conversion or restore is running/);
        const converted = results.find(({ status }) => status === "fulfilled").value.converted.map(({ id }) => id);
        assert.equal(converted.length, 2);
        assert.deepEqual((await storage.list(layout.entries)).length, 2);
        assert.deepEqual((await restore()).restored.sort(), converted.sort());
        for (const id of ids) assert.equal((await rowOf(id)).mime, "image/png");
        assert.equal((await run()).converted.length, 4, "the lock is released after each run");
      });

      test(
        "another session can take the run lock once a run or restore has ended",
        { skip: !harness.name.includes("Postgres") && "advisory locks are PostgreSQL's" },
        async () => {
          await addFile("hookah_abc.png", await photo(800, 600).png().toBuffer());
          const other = knex({ client: "pg", connection: db().client.connectionSettings, pool: { min: 0, max: 1 } });
          const tryLock = async () => {
            const { rows } = await other.raw("select pg_try_advisory_lock(?, ?) as locked", RUN_LOCK);
            if (rows[0].locked) await other.raw("select pg_advisory_unlock(?, ?)", RUN_LOCK);
            return rows[0].locked;
          };
          try {
            assert.equal((await run()).converted.length, 1);
            assert.equal(await tryLock(), true, "after a run");
            await assert.rejects(run({ db: db(), storage: { ...storage, list: async () => { throw new Error("listing failed"); } } }), /listing failed/);
            assert.equal(await tryLock(), true, "after a run that failed");
            assert.equal((await restore()).restored.length, 1);
            assert.equal(await tryLock(), true, "after a restore");
          } finally {
            await other.destroy();
          }
        }
      );

      test("a stop request ends the run after the current file and frees the lock", async () => {
        const first = await addFile("a_abc.png", await photo(700, 500).png().toBuffer());
        const second = await addFile("b_abc.png", await photo(700, 500).png().toBuffer());
        let stop = false;
        storage.hooks.read = async (key) => {
          if (key === "a_abc.png") stop = true;
        };

        const report = await run({ shouldStop: () => stop });

        assert.equal(report.stopped, true);
        assert.deepEqual(report.converted.map(({ id }) => id), [first]);
        assert.equal((await rowOf(second)).mime, "image/png");
        storage.hooks.read = null;
        assert.deepEqual((await run()).converted.map(({ id }) => id), [second]);
      });

      test("a row converted before its entry was confirmed can still be restored", async () => {
        const original = await photo(900, 700).png().toBuffer();
        const id = await addFile("c_abc.png", original);
        let entryWrites = 0;
        storage.hooks.put = async (key) => {
          if (key === layout.entry(id) && ++entryWrites === 2) throw new Error("S3 503 SlowDown");
        };

        const report = await run();
        storage.hooks.put = null;

        assert.equal((await rowOf(id)).mime, "image/webp");
        assert.deepEqual(report.converted.map((line) => [line.id, Boolean(line.warning)]), [[id, true]]);
        assert.equal(entryOf(id).steps[0].status, "planned");
        assert.equal((await run()).scanned, 0);
        assert.deepEqual((await restore()).restored, [id]);
        assert.equal((await rowOf(id)).url, `${S3}/c_abc.png`);
      });

      test("an object key that exists already fails the row and overwrites nothing", async () => {
        const id = await addFile("hookah_abc.png", await photo(800, 600).png().toBuffer());
        storage.objects.set("hookah_taken00000.webp", { body: Buffer.from("someone else's") });

        const report = await run({ newHash: () => "hookah_taken00000" });

        assert.equal(report.failed[0].id, id);
        assert.match(report.failed[0].error, /already exists/);
        assert.deepEqual(storage.objects.get("hookah_taken00000.webp").body, Buffer.from("someone else's"));
        assert.equal((await rowOf(id)).mime, "image/png");
      });
    });

    describe("backfill of JPEG and WebP files", () => {
      const jpegFile = (key, buffer, extra = {}) => addFile(key, buffer, { mime: "image/jpeg", ext: ".jpg", ...extra });

      test("is off by default and leaves JPEG files to the conversion run untouched", async () => {
        await jpegFile("photo_abc.jpg", await photo(1300, 1300).jpeg({ quality: 90 }).toBuffer());

        const report = await run();

        assert.equal(report.scanned, 0);
        assert.deepEqual(storage.operations, []);
      });

      test("a dry run reports the files and storage the widths and AVIF would add", async () => {
        await jpegFile("photo_abc.jpg", await photo(1300, 1300).jpeg({ quality: 90 }).toBuffer());

        const report = await convertMedia(options({ backfill: true }));

        assert.equal(report.converted.length, 1);
        assert.ok(report.converted[0].files >= 6);
        assert.ok(report.addedKB > 0);
        assert.deepEqual(storage.operations, []);
      });

      test("keeps the original, adds the storefront widths with AVIF twins, is not repeated and can be undone", async () => {
        const jpeg = await photo(1300, 1300).jpeg({ quality: 90 }).toBuffer();
        const id = await jpegFile("photo_abc.jpg", jpeg);

        await run({ backfill: true });
        const row = await rowOf(id);

        assert.equal(row.url, `${S3}/photo_abc.jpg`);
        assert.equal(row.mime, "image/jpeg");
        assert.deepEqual(
          Object.keys(row.formats).filter((key) => /^w\d+$/.test(key)).map((key) => row.formats[key].width).sort((a, b) => a - b),
          [200, 400, 600, 800, 1200]
        );
        assert.ok(Object.keys(row.formats).some((key) => key.endsWith("_avif")));
        assert.ok(publicWrites().every(([, , , ifAbsent]) => ifAbsent));
        assert.deepEqual(storage.objects.get("photo_abc.jpg").body, jpeg);
        const operations = storage.operations.length;
        assert.equal((await run({ backfill: true })).scanned, 0);
        assert.equal(storage.operations.length, operations);

        assert.deepEqual((await restore()).restored, [id]);
        assert.equal((await rowOf(id)).formats, null);
      });

      test("keeps the sizes a file already has and adds the new ones under keys nobody used", async () => {
        const webp = await photo(1300, 900).webp().toBuffer();
        const thumbnail = await photo(225, 156).webp().toBuffer();
        storage.objects.set("thumbnail_pic_abc.webp", { body: thumbnail });
        const formats = {
          thumbnail: { url: `${S3}/thumbnail_pic_abc.webp`, hash: "thumbnail_pic_abc", ext: ".webp", mime: "image/webp", size: 4, width: 225, height: 156 },
          small: { url: `${S3}/small_pic_abc.webp`, hash: "small_pic_abc", ext: ".webp", mime: "image/webp", size: 20, width: 500, height: 346 },
        };
        const id = await addFile("pic_abc.webp", webp, { mime: "image/webp", ext: ".webp", formats });
        const existing = new Set(storage.objects.keys());

        await run({ backfill: true });

        const row = await rowOf(id);
        assert.deepEqual(row.formats.thumbnail, formats.thumbnail);
        assert.deepEqual(row.formats.small, formats.small);
        assert.ok(["w200", "w400", "w600", "w800", "w1200"].every((key) => row.formats[key]));
        const written = publicWrites().map(([, key]) => key);
        assert.ok(written.length > 0);
        assert.ok(written.every((key) => !existing.has(key)), "no existing key is written");
        assert.deepEqual(storage.objects.get("thumbnail_pic_abc.webp").body, thumbnail);
      });

      test("gives an upload that kept WebP widths only their AVIF twins, under fresh keys", async () => {
        const jpeg = await photo(900, 900).jpeg({ quality: 90 }).toBuffer();
        const w600 = await sharp(jpeg).resize(600).webp({ quality: 80 }).toBuffer();
        storage.objects.set("w600_glass_abc.webp", { body: w600 });
        const formats = {
          w600: { url: `${S3}/w600_glass_abc.webp`, hash: "w600_glass_abc", ext: ".webp", width: 600, height: 600, size: 500, mime: "image/webp" },
        };
        const id = await addFile("glass_abc.webp", await sharp(jpeg).webp({ quality: 90 }).toBuffer(), { mime: "image/webp", ext: ".webp", formats });

        await run({ backfill: true });

        const stored = (await rowOf(id)).formats;
        assert.deepEqual(Object.keys(stored).sort(), ["w600", "w600_avif"]);
        assert.deepEqual(stored.w600, formats.w600);
        assert.match(stored.w600_avif.hash, /^avif_w600_glass_abc_[0-9a-f]{10}$/);
        assert.deepEqual(publicWrites().map(([, key]) => key), [`${stored.w600_avif.hash}.avif`]);
      });

      test("applies EXIF orientation to every size it makes", async () => {
        const jpeg = await warmPhoto(1300, 700).jpeg({ quality: 92 }).withMetadata({ orientation: 6 }).toBuffer();
        const id = await jpegFile("turned_abc.jpg", jpeg);

        await run({ backfill: true });

        const { formats } = await rowOf(id);
        assert.ok(formats.thumbnail && formats.w400 && formats.w600_avif && formats.w1200_avif);
        for (const [key, format] of Object.entries(formats)) {
          const pixels = await sharp(storage.objects.get(keyOf(format.url)).body).metadata();
          assert.ok(pixels.height > pixels.width, `${key} is ${pixels.width}x${pixels.height}`);
          assert.deepEqual([pixels.width, pixels.height], [format.width, format.height], key);
        }
        for (const key of Object.keys(formats).filter((key) => key.endsWith("_avif"))) {
          const twin = formats[key.replace("_avif", "")];
          assert.deepEqual([formats[key].width, formats[key].height], [twin.width, twin.height], key);
        }
        assert.ok(formats.thumbnail.height <= 156 && formats.thumbnail.width <= 245);
        const row = await rowOf(id);
        assert.deepEqual([row.width, row.height], [700, 1300], "the row carries the upright size the storefront lays out");

        assert.deepEqual((await restore()).restored, [id]);
        const restored = await rowOf(id);
        assert.deepEqual([restored.width, restored.height], [1300, 700]);
      });

      test("never resets the conversion it follows, so the file can still be restored", async () => {
        const gif = await animatedGif();
        const id = await addFile("anim_abc.gif", gif, { mime: "image/gif", ext: ".gif" });
        await run();
        const converted = await rowOf(id);

        const first = await run({ backfill: true });
        const second = await run({ backfill: true });

        assert.deepEqual(first.skipped.map(({ id: skipped, reason }) => [skipped, reason]), [[id, "nothing to add"]]);
        assert.deepEqual(second.converted, []);
        assert.deepEqual((await rowOf(id)).formats, converted.formats);
        assert.equal(entryOf(id).steps.length, 1);
        assert.deepEqual((await restore()).restored, [id]);
        const row = await rowOf(id);
        assert.deepEqual([row.mime, row.url], ["image/gif", `${S3}/anim_abc.gif`]);
      });
    });

    describe("restoreMedia", () => {
      test("points the rows back at the original files and restores missing originals from the backup", async () => {
        const original = await photo(1200, 900).png().toBuffer();
        const id = await addFile("hookah_abc.png", original);
        const before = await rowOf(id);
        await run();
        storage.objects.delete("hookah_abc.png");

        const report = await restore();

        assert.deepEqual(report.restored, [id]);
        const row = await rowOf(id);
        for (const field of ["url", "ext", "mime", "size", "hash", "name", "width", "height"]) assert.equal(row[field], before[field], field);
        assert.deepEqual(storage.objects.get("hookah_abc.png").body, original);
        assert.equal(storage.objects.get("hookah_abc.png").visibility, "public");
        assert.equal(new Date(row.updated_at).toISOString(), NOW.toISOString());
        assert.deepEqual((await restore()).restored, []);
      });

      test("a dry run lists what it would restore and changes nothing", async () => {
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer());
        await run();
        const operations = storage.operations.length;
        const converted = await rowOf(id);

        const report = await restoreMedia(options());

        assert.deepEqual(report.restored, [id]);
        assert.equal(report.dryRun, true);
        assert.equal(storage.operations.length, operations);
        assert.equal((await rowOf(id)).url, converted.url);
      });

      test("leaves a file alone when an editor replaced it after the conversion", async () => {
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer());
        await run();
        await db()("files").where({ id }).update({ url: `${S3}/other_abc.webp`, hash: "other_abc" });

        const report = await restore();

        assert.deepEqual(report.restored, []);
        assert.deepEqual(report.skipped.map(({ id: skipped, reason }) => [skipped, reason]), [[id, "the file was changed after the conversion"]]);
      });

      test("keeps the name an editor gave the file after the conversion", async () => {
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer());
        await run();
        await db()("files").where({ id }).update({ name: "Kaloud bowl" });

        assert.deepEqual((await restore()).restored, [id]);

        const row = await rowOf(id);
        assert.equal(row.url, `${S3}/hookah_abc.png`);
        assert.equal(row.name, "Kaloud bowl");
      });

      test("a restore stopped before its entry was saved is recognised as done", async () => {
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer());
        await run();
        storage.hooks.put = async (key) => {
          if (key === layout.entry(id)) throw new Error("S3 503 SlowDown");
        };

        const first = await restore();
        storage.hooks.put = null;

        assert.deepEqual(first.failed.map(({ id: failed }) => failed), [id]);
        assert.equal((await rowOf(id)).url, `${S3}/hookah_abc.png`);
        assert.deepEqual((await restore()).skipped, [{ id, reason: "already restored" }]);
      });

      test("a file an editor replaces while it is being restored keeps the editor's file", async () => {
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer());
        await run();
        storage.objects.delete("hookah_abc.png");
        storage.hooks.copy = async (from, to) => {
          if (to === "hookah_abc.png") await db()("files").where({ id }).update({ url: `${S3}/editor_abc.webp`, hash: "editor_abc" });
        };

        const report = await restore();
        storage.hooks.copy = null;

        assert.deepEqual(report.restored, []);
        assert.deepEqual(report.skipped, [{ id, reason: "changed during the run" }]);
        const row = await rowOf(id);
        assert.deepEqual([row.url, row.hash], [`${S3}/editor_abc.webp`, "editor_abc"]);
      });

      test("a copy-back never overwrites an object that appeared in the meantime", async () => {
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer());
        await run();
        storage.objects.delete("hookah_abc.png");
        storage.hooks.copy = async (from, to) => {
          if (to === "hookah_abc.png") storage.objects.set(to, { body: Buffer.from("written meanwhile"), visibility: "public" });
        };

        const report = await restore();
        storage.hooks.copy = null;

        assert.deepEqual(report.restored, [id]);
        assert.deepEqual(storage.objects.get("hookah_abc.png").body, Buffer.from("written meanwhile"));
      });

      test("goes on after an entry fails and records each restored entry as it goes", async () => {
        const first = await addFile("a_abc.png", await photo(800, 600).png().toBuffer());
        const second = await addFile("b_abc.png", await photo(800, 600).png().toBuffer());
        await run();
        storage.objects.delete("a_abc.png");
        storage.objects.delete(layout.backup("a_abc.png"));

        const report = await restore();

        assert.deepEqual(report.failed.map(({ id }) => id), [first]);
        assert.deepEqual(report.restored, [second]);
        assert.equal(entryOf(second).steps.at(-1).mode, "restore");
        assert.equal((await rowOf(first)).mime, "image/webp");
      });

      test("a reconverted file gets new URLs, so no cache can serve the earlier bytes", async () => {
        const id = await addFile("hookah_abc.png", await photo(1200, 900).png().toBuffer());
        await run();
        const first = await rowOf(id);
        await restore();

        await run();

        const second = await rowOf(id);
        assert.notEqual(second.url, first.url);
        const firstUrls = new Set(Object.values(first.formats).map(({ url }) => url));
        assert.ok(Object.values(second.formats).every(({ url }) => !firstUrls.has(url)));
        assert.ok(publicWrites().every(([, , , ifAbsent]) => ifAbsent));
        assert.match(second.hash, FRESH);
        assert.deepEqual(entryOf(id).steps.map(({ mode }) => mode), ["convert", "restore", "convert"]);
        assert.deepEqual((await restore()).restored, [id]);
        assert.equal((await rowOf(id)).url, `${S3}/hookah_abc.png`);
      });
    });
  });
}

test("a still image over the pixel limit is refused before decoding", () => {
  const side = Math.ceil(Math.sqrt(MAX_INPUT_PIXELS)) + 1;
  assert.match(limitReason({ width: side, height: side, pages: 1 }), /MP limit/);
  assert.equal(limitReason({ width: 4000, height: 3000, pages: 1 }), null);
  assert.match(limitReason({ width: 800, height: 800, pageHeight: 800, pages: 60 }), /limit for animations/);
});

test("the first signal asks the run to stop after the current file, a second one exits", () => {
  const processRef = new EventEmitter();
  const exits = [];
  const signals = stopOnSignals({ processRef, exit: (code) => exits.push(code), log: () => {} });

  assert.equal(signals.shouldStop(), false);
  processRef.emit("SIGTERM", "SIGTERM");
  assert.equal(signals.shouldStop(), true);
  assert.deepEqual(exits, []);
  processRef.emit("SIGINT", "SIGINT");
  assert.deepEqual(exits, [130]);
  signals.dispose();
  assert.equal(processRef.listenerCount("SIGTERM") + processRef.listenerCount("SIGINT") + processRef.listenerCount("SIGHUP"), 0);
});

test("a closed terminal stops the run like SIGTERM, and later writes to it cannot crash the run", () => {
  const processRef = new EventEmitter();
  processRef.stdout = new EventEmitter();
  processRef.stderr = new EventEmitter();
  const exits = [];
  const signals = stopOnSignals({ processRef, exit: (code) => exits.push(code), log: () => {} });

  processRef.emit("SIGHUP", "SIGHUP");

  assert.equal(signals.shouldStop(), true);
  assert.deepEqual(exits, []);
  assert.doesNotThrow(() => processRef.stdout.emit("error", Object.assign(new Error("write EIO"), { code: "EIO" })));
  assert.doesNotThrow(() => processRef.stderr.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })));
  processRef.emit("SIGHUP", "SIGHUP");
  assert.deepEqual(exits, [129]);
  signals.dispose();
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
  assert.deepEqual(parseArgs(["--restore"]).apply, false);
  assert.deepEqual(parseArgs(["--restore", "--apply"]).apply, true);
  assert.throws(() => parseArgs(["--restore", "--backfill"]), /exclude/);
  assert.throws(() => parseArgs(["--limit", "x"]), /incomplete/);
  assert.throws(() => parseArgs(["--limit", "0"]), /from 1 up/);
  assert.throws(() => parseArgs(["--limit", "00"]), /from 1 up/);
});
