import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const s3 = require("@aws-sdk/client-s3");
const uploadPlugin = require("@strapi/upload/strapi-server")();
const { register } = uploadPlugin;
const providerService = uploadPlugin.services.provider;
const { CACHE_CONTROL, useLongCacheControl, withMimeExtensionOnReplace } = require("../src/media/replace-key.js");

const ENDPOINT = process.env.S3_TEST_ENDPOINT;
if (ENDPOINT && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(ENDPOINT).hostname)) {
  throw new Error(`Refusing to run bucket tests against ${ENDPOINT}: only a local S3-compatible server is allowed`);
}

const body = Buffer.from("image bytes");
const fileNamed = (hash, ext = ".webp", mime = "image/webp") => ({
  name: `${hash}${ext}`,
  hash,
  ext,
  mime,
  size: body.length / 1000,
  path: null,
  getStream: () => Readable.from([body]),
});

// The upload plugin's own provider service, over whatever provider sits on the plugin.
const strapiWith = (plugin) => ({
  config: { get: (key, fallback) => (key === "plugin::upload" ? plugin.config : fallback) },
  plugin: (name) => (name === "upload" ? plugin : undefined),
});

const serviceFor = (plugin) => withMimeExtensionOnReplace(providerService({ strapi: strapiWith(plugin) }));

describe("a replaced file is cached for a year, like an upload", () => {
  // Shaped like the provider Strapi builds: every method takes (file, options) and passes on two arguments.
  const wrapperShaped = () => {
    const calls = [];
    const instance = {
      uploadStream: async (file, params = {}) => calls.push({ method: "uploadStream", key: `${file.hash}${file.ext}`, params }),
      replaceStream: async (file, oldFile, params = {}) => calls.push({ method: "replaceStream", key: `${file.hash}${file.ext}`, params }),
      delete: async () => {},
    };
    const provider = Object.fromEntries(
      Object.keys(instance).map((name) => [name, async (file, options) => instance[name](file, options)])
    );
    return { provider: useLongCacheControl(provider), calls };
  };

  test("the replaced main file reaches storage with the long cache header", async () => {
    const { provider, calls } = wrapperShaped();
    const service = serviceFor({ provider, config: {} });

    await service.upload(fileNamed("first_0123456789"));
    await service.replace(fileNamed("fresh_abcdef0123"), fileNamed("fresh_abcdef0123"));

    assert.equal(calls.length, 2);
    for (const call of calls) assert.equal(call.params.CacheControl, CACHE_CONTROL, `${call.method} ${call.key}`);
  });

  test("a replace whose extension changes is stored under the new extension, cached too", async () => {
    const { provider, calls } = wrapperShaped();
    const service = serviceFor({ provider, config: {} });
    const replacement = { ...fileNamed("fresh_abcdef0123", ".png", "image/webp") };

    await service.replace(replacement, fileNamed("fresh_abcdef0123", ".png", "image/png"));

    assert.deepEqual(calls.map(({ key }) => key), ["fresh_abcdef0123.webp"]);
    assert.equal(calls[0].params.CacheControl, CACHE_CONTROL);
  });
});

describe("the aws-s3 provider as Strapi's upload plugin creates it", () => {
  const bucket = `replace-cache-${process.pid}-${Date.now()}`;
  const staticDirectory = mkdtempSync(join(tmpdir(), "replace-cache-"));
  const sent = [];
  let plugin;
  let client;
  let originalSend;

  before(async () => {
    const credentials = { accessKeyId: "test", secretAccessKey: "test" };
    const config = {
      provider: "aws-s3",
      providerOptions: {
        s3Options: {
          credentials,
          region: "us-east-1",
          ...(ENDPOINT && { endpoint: ENDPOINT, forcePathStyle: true }),
          params: { ACL: "public-read", Bucket: bucket },
        },
      },
      actionOptions: { upload: {}, uploadStream: {}, delete: {} },
      sharp: { concurrency: 1, cache: false },
    };
    plugin = { config };
    await register({
      strapi: {
        ...strapiWith(plugin),
        get: () => ({ add: () => {} }),
        db: { migrations: { providers: { internal: { register: () => {} } } } },
        server: { app: { on: () => {} }, routes: () => {} },
        dirs: { static: { public: staticDirectory } },
      },
    });
    useLongCacheControl(plugin.provider);

    if (ENDPOINT) {
      client = new s3.S3Client({ region: "us-east-1", credentials, endpoint: ENDPOINT, forcePathStyle: true });
      await client.send(new s3.CreateBucketCommand({ Bucket: bucket }));
    } else {
      originalSend = s3.S3Client.prototype.send;
      s3.S3Client.prototype.send = async function send(command) {
        sent.push({ name: command.constructor.name, input: command.input });
        return { ETag: '"etag"' };
      };
    }
  });

  after(() => {
    if (originalSend) s3.S3Client.prototype.send = originalSend;
    rmSync(staticDirectory, { recursive: true, force: true });
  });

  const cacheControlOf = async (key) => {
    if (ENDPOINT) return (await client.send(new s3.HeadObjectCommand({ Bucket: bucket, Key: key }))).CacheControl;
    return sent.filter(({ name, input }) => name === "PutObjectCommand" && input.Key === key).at(-1)?.input.CacheControl;
  };

  test("an upload and a replace both store the long cache header", async () => {
    const service = serviceFor(plugin);

    await service.upload(fileNamed("uploaded_0123456789"));
    await service.replace(fileNamed("replaced_0123456789"), fileNamed("replaced_0123456789"));

    assert.equal(await cacheControlOf("uploaded_0123456789.webp"), CACHE_CONTROL);
    assert.equal(await cacheControlOf("replaced_0123456789.webp"), CACHE_CONTROL);
  });
});
