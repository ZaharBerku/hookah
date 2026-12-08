import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");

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
  const stored = new Map();

  before(async () => {
    app = await startStrapi({ name: "upload_webp" });
    strapi = app.strapi;
    directory = mkdtempSync(join(tmpdir(), "upload-webp-"));
    const plugin = strapi.plugin("upload");
    plugin.provider = {
      ...plugin.provider,
      checkFileSize: async () => {},
      async uploadStream(file) {
        const chunks = [];
        for await (const chunk of file.stream) chunks.push(chunk);
        const buffer = Buffer.concat(chunks);
        file.url = `/test/${file.hash}${file.ext}`;
        stored.set(file.url, { buffer, mime: file.mime });
      },
      async delete() {},
    };
    plugin.provider.upload = undefined;
    await plugin.service("upload").setSettings({ sizeOptimization: true, responsiveDimensions: true, autoOrientation: false });
  });

  after(async () => {
    await app?.stop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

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
    assert.deepEqual(Object.keys(file.formats).sort(), ["large", "medium", "small", "thumbnail"]);
    for (const format of Object.values(file.formats)) {
      assert.equal(format.ext, ".webp");
      assert.equal(format.mime, "image/webp");
      assert.equal(await formatOf(format.url), "webp");
    }
    assert.equal(file.formats.large.width, 1000);
  });

  test("a GIF is stored as WebP too", async () => {
    const gif = await artwork(600, 600).gif().toBuffer();

    const file = await upload("still.gif", gif, "image/gif");

    assert.equal(file.ext, ".webp");
    assert.ok(file.size * 1000 < gif.length);
    assert.equal(await formatOf(file.url), "webp");
    assert.equal(file.formats.small.ext, ".webp");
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
