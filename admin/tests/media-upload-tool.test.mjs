import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { z } = require("@strapi/utils");
const {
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

const fakeStrapi = ({ folders = [] } = {}) => {
  const uploads = [];
  const strapi = {
    db: {
      query: () => ({
        findOne: async ({ where }) => folders.find((id) => id === where.id) ?? null
      })
    },
    plugin: () => ({
      service: () => ({
        upload: async (input) => {
          uploads.push({ ...input, existed: existsSync(input.files.filepath) });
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
              folder: input.data.fileInfo.folder ? { id: input.data.fileInfo.folder } : null
            }
          ];
        }
      })
    })
  };
  return { strapi, uploads };
};

describe("media_upload_image", () => {
  test("recognises images by their bytes and refuses anything else", () => {
    assert.equal(sniffImage(JPEG).mime, "image/jpeg");
    assert.equal(sniffImage(PNG).mime, "image/png");
    assert.equal(sniffImage(Buffer.from("<html>not an image at all</html>")), null);
  });

  test("treats local and private addresses as private", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1"]) {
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

  test("needs exactly one source", async () => {
    const { strapi } = fakeStrapi();
    await assert.rejects(uploadImage(strapi, {}), /exactly one/);
    await assert.rejects(
      uploadImage(strapi, { url: "https://example.com/a.jpg", base64: JPEG.toString("base64") }),
      /exactly one/
    );
  });

  test("refuses non-https URLs before downloading", async () => {
    const { strapi } = fakeStrapi();
    await assert.rejects(uploadImage(strapi, { url: "http://example.com/a.jpg" }), /https/);
  });

  test("refuses bytes that are not an image", async () => {
    const { strapi, uploads } = fakeStrapi();
    await assert.rejects(
      uploadImage(strapi, { base64: Buffer.from("just some plain text here").toString("base64") }),
      /not a JPEG/
    );
    assert.equal(uploads.length, 0);
  });

  test("refuses a folder that does not exist", async () => {
    const { strapi, uploads } = fakeStrapi({ folders: [127] });
    await assert.rejects(uploadImage(strapi, { base64: JPEG.toString("base64"), folder: 5 }), /folder 5/);
    assert.equal(uploads.length, 0);
  });

  test("hands a base64 image to the upload service and cleans the temp file", async () => {
    const { strapi, uploads } = fakeStrapi({ folders: [127] });
    const asset = await uploadImage(strapi, {
      base64: `data:image/jpeg;base64,${JPEG.toString("base64")}`,
      name: "shahta.png",
      folder: 127
    });
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].existed, true);
    assert.equal(uploads[0].files.mimetype, "image/jpeg");
    assert.equal(uploads[0].data.fileInfo.name, "shahta.jpg");
    assert.equal(uploads[0].data.fileInfo.folder, 127);
    assert.equal(existsSync(uploads[0].files.filepath), false);
    assert.equal(asset.id, 7);
    assert.equal(asset.folder, 127);
  });

  test("the handler reports failures as tool errors", async () => {
    const { strapi } = fakeStrapi();
    const result = await buildTool(z).createHandler(strapi)({});
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.ok, false);
  });
});
