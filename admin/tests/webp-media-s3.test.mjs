import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { after, before, beforeEach, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const knex = require("knex");
const s3 = require("@aws-sdk/client-s3");
const awsProvider = require("@strapi/provider-upload-aws-s3");
const { ObjectExistsError, convertMedia, layoutOf, restoreMedia, s3ClientConfig, s3Storage } = require("../scripts/lib/webp-media.js");
const { CACHE_CONTROL } = require("../src/media/replace-key.js");

const ENDPOINT = process.env.S3_TEST_ENDPOINT;
const SKIP_REASON = ENDPOINT ? false : "set S3_TEST_ENDPOINT to a local S3-compatible server (such as moto_server) to test the bucket adapter";
const REGION = "us-east-1";
const CREDENTIALS = { accessKeyId: "test", secretAccessKey: "test" };
const COMMANDS = {
  GetObjectCommand: s3.GetObjectCommand,
  PutObjectCommand: s3.PutObjectCommand,
  CopyObjectCommand: s3.CopyObjectCommand,
  HeadObjectCommand: s3.HeadObjectCommand,
  ListObjectsV2Command: s3.ListObjectsV2Command,
};

if (ENDPOINT && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(ENDPOINT).hostname)) {
  throw new Error(`Refusing to run bucket tests against ${ENDPOINT}: only a local S3-compatible server is allowed`);
}

const photo = (width, height) =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs><radialGradient id="g"><stop offset="0" stop-color="#3a2a1a"/><stop offset="1" stop-color="#d8c8b0"/></radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/><circle cx="40%" cy="45%" r="25%" fill="#222"/>
    </svg>`)
  );

describe("the bucket adapter on a local S3-compatible server", { skip: SKIP_REASON }, () => {
  const bucket = `webp-media-${process.pid}-${Date.now()}`;
  let client;
  let storage;

  before(async () => {
    client = new s3.S3Client(s3ClientConfig({ region: REGION, credentials: CREDENTIALS, endpoint: ENDPOINT, forcePathStyle: true }));
    await client.send(new s3.CreateBucketCommand({ Bucket: bucket }));
    storage = s3Storage({ client, bucket, acl: "public-read", commands: COMMANDS, pageSize: 2 });
  });

  const head = (key) => client.send(new s3.HeadObjectCommand({ Bucket: bucket, Key: key }));
  const isPublic = async (key) =>
    (await client.send(new s3.GetObjectAclCommand({ Bucket: bucket, Key: key }))).Grants.some(
      ({ Grantee, Permission }) => Grantee?.URI?.endsWith("/AllUsers") && Permission === "READ"
    );

  test("writes, reads and copies keys with spaces, Cyrillic letters and plus signs", async () => {
    for (const key of ["uploads/with space.png", "uploads/кальян.png", "uploads/a+b.png", "staging/x y+z ключ.png"]) {
      const body = Buffer.from(`bytes of ${key}`);
      await storage.put(key, body, { contentType: "image/png", visibility: "public" });
      assert.deepEqual(await storage.read(key), body, key);
      assert.equal(await storage.exists(key), true, key);

      const backup = layoutOf("").backup(key);
      await storage.copy(key, backup, { contentType: "image/png", visibility: "private" });

      assert.deepEqual(await storage.read(backup), body, key);
      const copied = await head(backup);
      assert.equal(copied.ContentType, "image/png");
      assert.equal(copied.CacheControl, undefined, `${key}: a backup is not cached`);
      assert.equal(await isPublic(backup), false, `${key}: a backup is private`);
      assert.equal((await head(key)).CacheControl, CACHE_CONTROL);
      assert.equal(await isPublic(key), true, key);
    }
  });

  test("a missing object reads as null and does not exist", async () => {
    assert.equal(await storage.read("uploads/never-written.png"), null);
    assert.equal(await storage.exists("uploads/never-written.png"), false);
  });

  test("creating an object that exists fails and leaves it as it was", async () => {
    await storage.put("uploads/taken.webp", Buffer.from("first"), { contentType: "image/webp", visibility: "public", ifAbsent: true });

    await assert.rejects(
      storage.put("uploads/taken.webp", Buffer.from("second"), { contentType: "image/webp", visibility: "public", ifAbsent: true }),
      ObjectExistsError
    );
    assert.deepEqual(await storage.read("uploads/taken.webp"), Buffer.from("first"));
  });

  test("a copy-back is sent as a conditional write and lands public with the cache header", async () => {
    const headers = [];
    const watched = new s3.S3Client(s3ClientConfig({ region: REGION, credentials: CREDENTIALS, endpoint: ENDPOINT, forcePathStyle: true }));
    watched.middlewareStack.add(
      (next) => async (args) => {
        if (args.request.headers["x-amz-copy-source"]) headers.push(args.request.headers);
        return next(args);
      },
      { step: "finalizeRequest" }
    );
    const conditional = s3Storage({ client: watched, bucket, acl: "public-read", commands: COMMANDS });
    await storage.put("backup/kept.png", Buffer.from("backup"), { contentType: "image/png", visibility: "private" });

    await conditional.copy("backup/kept.png", "uploads/free.png", { contentType: "image/png", visibility: "public", ifAbsent: true });

    assert.equal(headers.length, 1);
    assert.equal(headers[0]["if-none-match"], "*");
    assert.deepEqual(await storage.read("uploads/free.png"), Buffer.from("backup"));
    assert.equal((await head("uploads/free.png")).CacheControl, CACHE_CONTROL);
    assert.equal(await isPublic("uploads/free.png"), true);
  });

  test("lists every key under a prefix across pages", async () => {
    const keys = ["list/1.json", "list/2.json", "list/3.json", "list/4.json", "list/5.json"];
    for (const key of keys) await storage.put(key, Buffer.from("{}"), { contentType: "application/json" });

    assert.deepEqual((await storage.list("list/")).sort(), keys);
  });

  describe("the conversion on the bucket", () => {
    let db;
    let provider;

    beforeEach(async () => {
      await db?.destroy();
      db = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
      await db.schema.createTable("files", (table) => {
        table.increments("id");
        ["name", "hash", "ext", "mime", "url", "provider"].forEach((column) => table.string(column));
        table.float("size");
        table.integer("width");
        table.integer("height");
        table.text("formats");
        table.datetime("updated_at");
      });
      provider = awsProvider.init({
        rootPath: "staging",
        s3Options: { endpoint: ENDPOINT, forcePathStyle: true, region: REGION, credentials: CREDENTIALS, params: { Bucket: bucket, ACL: "public-read" } },
      });
    });
    after(() => db?.destroy());

    const upload = async (hash, buffer) => {
      const file = { hash, ext: ".png", mime: "image/png", buffer };
      await provider.upload(file);
      const { width, height } = await sharp(buffer).metadata();
      const [id] = await db("files").insert({ name: `${hash}.png`, hash, ext: ".png", mime: "image/png", size: buffer.length / 1000, width, height, url: file.url, provider: "aws-s3" });
      return id;
    };
    const rowOf = async (id) => {
      const row = await db("files").where({ id }).first();
      return { ...row, formats: JSON.parse(row.formats ?? "null") };
    };

    test("converts and restores a file the upload provider stored, and the provider can delete what it wrote", async () => {
      const original = await photo(1300, 900).png().toBuffer();
      const id = await upload("кальян_bowl_0123456789", original);
      const before = await rowOf(id);

      const report = await convertMedia({ db, storage, bucket, rootPath: "staging", apply: true });

      assert.deepEqual(report.converted.map((line) => line.id), [id]);
      const row = await rowOf(id);
      const layout = layoutOf("staging");
      assert.equal(await isPublic(layout.manifest), false);
      assert.equal(await isPublic(layout.entry(id)), false);
      assert.equal(await isPublic(layout.backup(`staging/${before.hash}.png`)), false);
      const objects = [row, ...Object.values(row.formats)];
      for (const object of objects) {
        const key = `staging/${object.hash}${object.ext}`;
        assert.equal(await storage.exists(key), true, key);
        assert.equal(await isPublic(key), true, key);
        assert.equal((await fetch(object.url)).status, 200, object.url);
      }

      assert.deepEqual((await restoreMedia({ db, storage, bucket, rootPath: "staging" })).restored, [id], "dry run");
      assert.deepEqual((await restoreMedia({ db, storage, bucket, rootPath: "staging", apply: true })).restored, [id]);
      assert.equal((await rowOf(id)).url, before.url);
      assert.deepEqual(await storage.read(`staging/${before.hash}.png`), original);

      for (const object of objects) await provider.delete(object);
      for (const object of objects) assert.equal(await storage.exists(`staging/${object.hash}${object.ext}`), false);
    });
  });
});

describe("the script's S3 client", () => {
  test("a copy onto an object that exists is reported as such, not as a failure to retry", async () => {
    const preconditionFailed = Object.assign(new Error("At least one of the pre-conditions you specified did not hold"), { name: "PreconditionFailed", $metadata: { httpStatusCode: 412 } });
    const sent = [];
    const client = { send: async (command) => (sent.push(command.input), Promise.reject(preconditionFailed)) };
    const storage = s3Storage({ client, bucket: "bucket", acl: "public-read", commands: COMMANDS });

    await assert.rejects(storage.copy("backup/a.png", "a.png", { visibility: "public", ifAbsent: true }), ObjectExistsError);
    await assert.rejects(storage.copy("backup/a.png", "a.png", { visibility: "public" }), /pre-conditions/);
    assert.deepEqual(sent.map(({ IfNoneMatch }) => IfNoneMatch), ["*", undefined]);
  });

  test("gives up on a server that never answers after a bounded number of attempts", async () => {
    let connections = 0;
    const sockets = new Set();
    const server = createServer((socket) => {
      connections += 1;
      sockets.add(socket);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const client = new s3.S3Client(
      s3ClientConfig({
        region: REGION,
        credentials: CREDENTIALS,
        endpoint: `http://127.0.0.1:${server.address().port}`,
        forcePathStyle: true,
        timeouts: { connection: 500, socket: 300, request: 800, maxAttempts: 3 },
      })
    );
    const storage = s3Storage({ client, bucket: "silent-bucket", commands: COMMANDS });
    const started = Date.now();
    try {
      await assert.rejects(storage.read("uploads/x.png"));
      assert.equal(connections, 3);
      assert.ok(Date.now() - started < 15_000);
      assert.deepEqual(s3ClientConfig({ region: REGION }).maxAttempts, 4);
      assert.equal(s3ClientConfig({ region: REGION }).requestHandler.throwOnRequestTimeout, true);
    } finally {
      for (const socket of sockets) socket.destroy();
      server.close();
      client.destroy();
    }
  });
});
