import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { z } = require("@strapi/utils");
const {
  MAX_BASE64_BYTES,
  TOOL_NAME,
  MAX_BYTES,
  buildTool,
  downloadImage,
  isPrivateAddress,
  registerMediaUploadMcpTool,
  sniffImage,
  uploadImage
} = require("../src/media/mcp-upload-tool.js");

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32)
]);
const CONTEXT = { userAbility: "ability", user: { id: 1 } };

const fakeStrapi = ({ folders = [], allowed = true, decodes = true, faulty = false, failUpload = false } = {}) => {
  const uploads = [];
  const services = {
    "image-manipulation": {
      isImage: async ({ filepath }) => decodes && existsSync(filepath),
      isFaultyImage: async () => faulty
    },
    upload: {
      upload: async (input, opts) => {
        uploads.push({ ...input, opts, existed: existsSync(input.files.filepath) });
        if (failUpload) throw new Error("S3 is down");
        return [
          {
            id: 7,
            documentId: "doc7",
            name: input.data.fileInfo.name,
            url: "https://cdn.example/x.jpg",
            mime: input.files.mimetype,
            width: 1,
            height: 1,
            size: input.files.size,
            folder: undefined
          }
        ];
      }
    }
  };
  const strapi = {
    service: (uid) => {
      assert.equal(uid, "admin::permission");
      return {
        createPermissionsManager: ({ ability, action, model }) => {
          assert.equal(ability, CONTEXT.userAbility);
          assert.equal(action, "plugin::upload.assets.create");
          assert.equal(model, "plugin::upload.file");
          return { isAllowed: allowed };
        }
      };
    },
    db: {
      query: () => ({
        findOne: async ({ where }) => folders.find((id) => id === where.id) ?? null
      })
    },
    plugin: () => ({ service: (name) => services[name] })
  };
  return { strapi, uploads };
};

const callTool = (strapi, args) => buildTool(z).createHandler(strapi, CONTEXT)({ args, extra: {} });

describe("media_upload_image", () => {
  test("recognises images by their bytes and refuses anything else", () => {
    assert.equal(sniffImage(JPEG).mime, "image/jpeg");
    assert.equal(sniffImage(PNG).mime, "image/png");
    assert.equal(sniffImage(Buffer.from("<html>not an image at all</html>")), null);
  });

  test("allows only public addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:8.8.8.8",
      "64:ff9b::a00:1",
      "2002:7f00:1::",
      "2001:db8::1"
    ]) {
      assert.equal(isPrivateAddress(address), true, address);
    }
    for (const address of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) {
      assert.equal(isPrivateAddress(address), false, address);
    }
  });

  test("registers through the Strapi MCP API", () => {
    const registered = [];
    const strapi = { ai: { mcp: { registerTool: (tool) => registered.push(tool) } }, log: { warn() {} } };
    assert.equal(registerMediaUploadMcpTool(strapi, { zod: z }), true);
    assert.equal(registered[0].name, TOOL_NAME);
    assert.deepEqual(registered[0].auth, { policies: [{ action: "plugin::upload.assets.create" }] });
  });

  test("the handler reads arguments the way Strapi passes them", async () => {
    const { strapi, uploads } = fakeStrapi();
    const result = await callTool(strapi, { base64: JPEG.toString("base64") });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.asset.id, 7);
    assert.deepEqual(uploads[0].opts, { user: CONTEXT.user });
  });

  test("needs exactly one source", async () => {
    const { strapi } = fakeStrapi();
    assert.match((await callTool(strapi, {})).structuredContent.error, /exactly one/);
    const both = await callTool(strapi, { url: "https://example.com/a.jpg", base64: JPEG.toString("base64") });
    assert.match(both.structuredContent.error, /exactly one/);
  });

  test("refuses a token without the upload permission", async () => {
    const { strapi, uploads } = fakeStrapi({ allowed: false });
    const result = await callTool(strapi, { base64: JPEG.toString("base64") });
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.error, /may not upload/);
    assert.equal(uploads.length, 0);
  });

  test("refuses non-https and private URLs before downloading", async () => {
    const { strapi } = fakeStrapi();
    await assert.rejects(uploadImage(strapi, { url: "http://example.com/a.jpg" }, CONTEXT), /https/);
    await assert.rejects(uploadImage(strapi, { url: "https://127.0.0.1/a.jpg" }, CONTEXT), /private/);
    await assert.rejects(uploadImage(strapi, { url: "https://[::1]/a.jpg" }, CONTEXT), /private/);
    await assert.rejects(uploadImage(strapi, { url: "https://localhost:9/a.jpg" }, CONTEXT), /private/);
  });

  test("refuses base64 above the request limit", async () => {
    const { strapi } = fakeStrapi();
    const big = Buffer.concat([JPEG, Buffer.alloc(MAX_BASE64_BYTES)]).toString("base64");
    await assert.rejects(uploadImage(strapi, { base64: big }, CONTEXT), /larger than/);
  });

  test("refuses bytes that are not an image", async () => {
    const { strapi, uploads } = fakeStrapi();
    const text = Buffer.from("just some plain text here").toString("base64");
    await assert.rejects(uploadImage(strapi, { base64: text }, CONTEXT), /not a JPEG/);
    assert.equal(uploads.length, 0);
  });

  test("refuses an image header that does not decode", async () => {
    const { strapi, uploads } = fakeStrapi({ decodes: false });
    await assert.rejects(uploadImage(strapi, { base64: JPEG.toString("base64") }, CONTEXT), /decoded/);
    assert.equal(uploads.length, 0);
  });

  test("refuses an image that decodes as faulty", async () => {
    const { strapi, uploads } = fakeStrapi({ faulty: true });
    await assert.rejects(uploadImage(strapi, { base64: JPEG.toString("base64") }, CONTEXT), /decoded/);
    assert.equal(uploads.length, 0);
  });

  test("refuses a folder that does not exist", async () => {
    const { strapi, uploads } = fakeStrapi({ folders: [127] });
    await assert.rejects(uploadImage(strapi, { base64: JPEG.toString("base64"), folder: 5 }, CONTEXT), /folder 5/);
    assert.equal(uploads.length, 0);
  });

  test("hands a base64 image to the upload service and reports its folder", async () => {
    const { strapi, uploads } = fakeStrapi({ folders: [127] });
    const asset = await uploadImage(
      strapi,
      { base64: `data:image/jpeg;base64,${JPEG.toString("base64")}`, name: "shahta\u0007.png", folder: 127 },
      CONTEXT
    );
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].existed, true);
    assert.equal(uploads[0].files.mimetype, "image/jpeg");
    assert.equal(uploads[0].data.fileInfo.name, "shahta-.jpg");
    assert.equal(uploads[0].data.fileInfo.folder, 127);
    assert.equal(existsSync(uploads[0].files.filepath), false);
    assert.equal(asset.folder, 127);
  });

  test("removes the temp file when the upload fails", async () => {
    const { strapi, uploads } = fakeStrapi({ failUpload: true });
    await assert.rejects(uploadImage(strapi, { base64: JPEG.toString("base64") }, CONTEXT), /S3 is down/);
    assert.equal(existsSync(uploads[0].files.filepath), false);
  });
});

/** A stand-in for https.get that answers from a table of URLs and records what was asked. */
const fakeGet = (routes) => {
  const calls = [];
  const get = (url, options, callback) => {
    calls.push({ url: String(url), options });
    const request = new EventEmitter();
    const route = routes[String(url)];
    setImmediate(() => {
      if (!route) return request.emit("error", new Error(`unexpected request ${url}`));
      const response = Readable.from(route.chunks ?? (route.body ? [route.body] : []));
      response.statusCode = route.status;
      response.headers = route.headers ?? {};
      callback(response);
    });
    return request;
  };
  return { get, calls };
};

describe("media_upload_image download", () => {
  test("follows redirects to the image and names it after the final URL", async () => {
    const { get, calls } = fakeGet({
      "https://cdn.example/start.jpg": { status: 302, headers: { location: "/moved/photo%20one.jpg" } },
      "https://cdn.example/moved/photo%20one.jpg": { status: 200, body: JPEG },
    });
    const { buffer, sourceName } = await downloadImage("https://cdn.example/start.jpg", { get });
    assert.deepEqual(buffer, JPEG);
    assert.equal(sourceName, "photo one.jpg");
    assert.deepEqual(calls.map((call) => call.url), ["https://cdn.example/start.jpg", "https://cdn.example/moved/photo%20one.jpg"]);
    assert.match(calls[0].options.headers["User-Agent"], /Mozilla/);
  });

  test("refuses a redirect to plain http, a private address or a loop", async () => {
    const insecure = fakeGet({ "https://cdn.example/a.jpg": { status: 301, headers: { location: "http://cdn.example/a.jpg" } } });
    await assert.rejects(downloadImage("https://cdn.example/a.jpg", insecure), /https/);
    const private_ = fakeGet({ "https://cdn.example/a.jpg": { status: 302, headers: { location: "https://10.0.0.1/a.jpg" } } });
    await assert.rejects(downloadImage("https://cdn.example/a.jpg", private_), /private/);
    const loop = fakeGet({ "https://cdn.example/a.jpg": { status: 302, headers: { location: "/a.jpg" } } });
    await assert.rejects(downloadImage("https://cdn.example/a.jpg", loop), /too many redirects/);
    assert.equal(loop.calls.length, 4);
  });

  test("a non-2xx answer fails with its status", async () => {
    for (const status of [404, 500, 304]) {
      const { get } = fakeGet({ "https://cdn.example/a.jpg": { status, body: Buffer.from("nope") } });
      await assert.rejects(downloadImage("https://cdn.example/a.jpg", { get }), new RegExp(`HTTP ${status}`));
    }
  });

  test("an empty body is refused before the upload", async () => {
    const { strapi, uploads } = fakeStrapi();
    const { get } = fakeGet({ "https://cdn.example/a.jpg": { status: 200, chunks: [] } });
    assert.equal((await downloadImage("https://cdn.example/a.jpg", { get })).buffer.length, 0);
    await assert.rejects(uploadImage(strapi, { url: "https://cdn.example/a.jpg" }, CONTEXT, { get }), /the file is empty/);
    assert.equal(uploads.length, 0);
  });

  test("a body over the size cap is refused, by its declared length or by the bytes read", async () => {
    const declared = fakeGet({ "https://cdn.example/a.jpg": { status: 200, headers: { "content-length": String(MAX_BYTES + 1) }, body: JPEG } });
    await assert.rejects(downloadImage("https://cdn.example/a.jpg", declared), /larger than/);
    const chunk = Buffer.alloc(1024 * 1024);
    const streamed = fakeGet({ "https://cdn.example/a.jpg": { status: 200, chunks: Array.from({ length: 11 }, () => chunk) } });
    await assert.rejects(downloadImage("https://cdn.example/a.jpg", streamed), /larger than/);
    const exact = fakeGet({ "https://cdn.example/a.jpg": { status: 200, chunks: Array.from({ length: 10 }, () => chunk) } });
    assert.equal((await downloadImage("https://cdn.example/a.jpg", exact)).buffer.length, MAX_BYTES);
  });

  test("a downloaded image reaches the upload service", async () => {
    const { strapi, uploads } = fakeStrapi();
    const { get } = fakeGet({ "https://cdn.example/a.png": { status: 200, body: PNG } });
    const result = await uploadImage(strapi, { url: "https://cdn.example/a.png" }, CONTEXT, { get });
    assert.equal(result.mime, "image/png");
    assert.equal(uploads[0].data.fileInfo.name, "a.png");
  });
});
