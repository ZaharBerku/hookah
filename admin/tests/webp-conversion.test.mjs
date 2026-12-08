import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const { convertToWebp, extendUploadPlugin, withWebpConversion } = require("../src/media/webp-conversion.js");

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
