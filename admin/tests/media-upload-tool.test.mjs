import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { z } = require("@strapi/utils");
const {
  MAX_BASE64_BYTES,
  TOOL_NAME,
  buildTool,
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
