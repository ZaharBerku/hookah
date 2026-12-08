import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const {
  MAX_AVIF_WAITING,
  completeDeferredAvif,
  convertToWebp,
  extendUploadPlugin,
  withWebpConversion,
} = require("../src/media/webp-conversion.js");
const { BREAKPOINTS, WIDTHS } = require("../src/media/image-sizes.js");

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
      file.sourceFilepath = join(directory, "gone.jpg");
      return formats;
    };

    const formats = await wrap(generate, warnings).generateResponsiveFormats(source);

    assert.deepEqual(formats.map(({ key }) => key), ["w200", "w400"]);
    assert.match(warnings[0], /AVIF for missing\.jpg failed, kept WebP only/);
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

  test("an upload queued behind busy AVIF encodes answers with WebP and gets AVIF after its row is written", async () => {
    const source = await fileFrom("queued", await photo(900, 900).toBuffer(), ".jpg");
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const wrapped = wrap(async (file) => {
      const formats = await webpBreakpoints(file);
      await gate;
      return formats;
    });

    const uploads = Array.from({ length: MAX_AVIF_WAITING + 2 }, (_, index) => ({ ...source, hash: `queued_${index}` }));
    const pending = uploads.map((file) => wrapped.generateResponsiveFormats(file));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    const results = await Promise.all(pending);

    const deferred = uploads.filter((_, index) => !results[index].some(({ key }) => key.endsWith("_avif")));
    assert.equal(results.length - deferred.length, MAX_AVIF_WAITING);
    assert.equal(deferred.length, 2);
    assert.ok(results.every((formats) => formats.some(({ key }) => key === "w600")));

    for (const [index, upload] of deferred.entries()) {
      const formats = Object.fromEntries(results[uploads.indexOf(upload)].map(({ key, file }) => [key, { url: `/u/${file.hash}.webp`, width: file.width }]));
      const uploaded = [];
      const updates = [];
      const strapi = {
        config: { get: () => ({}) },
        log: { warn: () => {} },
        plugin: () => ({ service: () => ({ upload: async (file) => uploaded.push((file.url = `/u/${file.hash}${file.ext}`)) }) }),
        db: {
          query: () => ({
            findOne: async () => ({ id: index + 1, hash: upload.hash, formats }),
            update: async ({ data }) => updates.push(data.formats),
          }),
        },
      };

      assert.equal(await completeDeferredAvif(strapi, { id: index + 1, hash: upload.hash }), true);

      assert.ok(uploaded.length >= 1);
      const avifKeys = Object.keys(updates[0]).filter((key) => key.endsWith("_avif"));
      assert.equal(avifKeys.length, uploaded.length);
      for (const key of avifKeys) {
        assert.equal(updates[0][key].mime, "image/avif");
        assert.equal(updates[0][key].getStream, undefined);
      }
      assert.equal(await completeDeferredAvif(strapi, { id: index + 1, hash: upload.hash }), false);
    }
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
