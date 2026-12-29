import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { AVATAR, customerApp, password } from "./support/customer.mjs";

const KIB = 1024;
const colors = { red: { r: 230, g: 20, b: 20 }, blue: { r: 20, g: 20, b: 230 } };
const canvas = (width, height, background = colors.red) => sharp({ create: { width, height, channels: 3, background } });
const base64 = async (image) => (await image.toBuffer()).toString("base64");
const noise = (side, channels = 3) => sharp({
  create: { width: side, height: side, channels, noise: { type: "gaussian", mean: 128, sigma: 90 } },
});

let app;
before(async () => { app = await customerApp("customer_avatar"); });
after(async () => app?.stop());

const rows = () => app.strapi.db.query(AVATAR).findMany();
const put = (customer, image, expectedRevision = null) => customer.act("avatar/put", { expectedRevision, image });
const show = async ({ sessionDigest }, version) => {
  const { status, body, cache } = await app.request("avatar/read", { version }, { sessionDigest });
  assert.equal(cache, "private, no-store");
  return { status, image: body.image && Buffer.from(body.image, "base64") };
};

test("private avatar is shown to its owner only", async () => {
  const owner = await app.customer("photo-owner@example.test");
  const other = await app.customer("photo-other@example.test");
  const { status, body } = await put(owner, await base64(canvas(300, 200).jpeg()));
  assert.equal(status, 200, JSON.stringify(body));
  const { avatarVersion } = body;
  assert.equal((await owner.read()).profile.avatarVersion, avatarVersion);
  assert.equal((await owner.read()).profile.profileRevision, 0);
  assert.equal((await show(owner, avatarVersion)).status, 200);
  assert.equal((await other.read()).profile.avatarVersion, null);
  for (const [reader, version] of [
    [other, avatarVersion], [other, undefined], [owner, "0".repeat(32)], [owner, undefined], [{}, avatarVersion],
  ]) {
    const { status: denied, image } = await show(reader, version);
    assert.ok([400, 401, 404].includes(denied), String(denied));
    assert.equal(image, undefined);
  }
  await put(other, await base64(canvas(100, 100, colors.blue).png()));
  assert.equal((await show(other, avatarVersion)).status, 404);
  const pixel = await sharp((await show(owner, avatarVersion)).image).resize(1, 1).raw().toBuffer();
  assert.ok(pixel[0] > 200 && pixel[2] < 60);
  const uploaded = await app.strapi.db.query("plugin::upload.file").count();
  assert.equal(uploaded, 0);
});

test("a stored photo is a small square WebP without metadata, turned the right way", async () => {
  const owner = await app.customer("photo-format@example.test");
  const half = await canvas(400, 100, colors.blue).png().toBuffer();
  const sideways = canvas(400, 200).composite([{ input: half, top: 0, left: 0 }])
    .withExif({ IFD0: { Orientation: "6", Artist: "Private name" }, IFD3: { GPSLatitudeRef: "N" } })
    .withMetadata({ orientation: 6 }).jpeg();
  const source = await sideways.toBuffer();
  assert.equal((await sharp(source).metadata()).orientation, 6);
  const { body } = await put(owner, source.toString("base64"));
  const { image } = await show(owner, body.avatarVersion);
  const metadata = await sharp(image).metadata();
  assert.deepEqual([metadata.format, metadata.width, metadata.height], ["webp", 256, 256]);
  for (const key of ["exif", "icc", "xmp", "iptc", "orientation"]) assert.equal(metadata[key], undefined, key);
  assert.ok(!image.includes("Private name"));
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3);
  assert.ok(at(240, 128)[2] > 180, "the top of the photo turns to the right");
  assert.ok(at(16, 128)[0] > 180);
});

test("replacing and removing a photo leaves no earlier image and rejects stale tabs", async () => {
  const owner = await app.customer("photo-replace@example.test");
  const other = await rows();
  const [red, blue] = await Promise.all([base64(canvas(80, 80).webp()), base64(canvas(80, 80, colors.blue).webp())]);
  const first = (await put(owner, red)).body.avatarVersion;
  const stale = await put(owner, blue);
  assert.deepEqual([stale.status, stale.body], [409, { error: "STALE_AVATAR" }]);
  const second = (await put(owner, blue, first)).body.avatarVersion;
  assert.notEqual(second, first);
  assert.equal((await show(owner, first)).status, 404);
  assert.equal((await rows()).length, other.length + 1);
  assert.equal((await owner.act("avatar/remove", { expectedRevision: first })).status, 409);
  assert.equal((await show(owner, second)).status, 200);
  const removed = await owner.act("avatar/remove", { expectedRevision: second });
  assert.deepEqual([removed.status, removed.body], [200, { avatarVersion: null }]);
  assert.equal((await owner.read()).profile.avatarVersion, null);
  assert.equal((await show(owner, second)).status, 404);
  assert.equal((await rows()).length, other.length);
  const third = (await put(owner, red)).body.avatarVersion;
  assert.ok(![first, second].includes(third));
});

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
};

test("only still JPEG, PNG and WebP photos of a safe size are accepted", async () => {
  const owner = await app.customer("photo-invalid@example.test");
  const png = await canvas(40, 40).png().toBuffer();
  const animation = Buffer.alloc(8);
  animation.writeUInt32BE(2);
  const withChunks = (...chunks) => Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)]);
  const animatedPng = withChunks(chunk("acTL", animation));
  assert.equal((await sharp(animatedPng).metadata()).format, "png");
  const pixels = Buffer.concat([Buffer.alloc(40 * 40 * 3, 40), Buffer.alloc(40 * 40 * 3, 200)]);
  const frames = sharp(pixels, { raw: { width: 40, height: 80, channels: 3, pageHeight: 40 } });
  const animatedWebp = await frames.webp({ loop: 0, delay: [50, 50] }).toBuffer();
  assert.equal((await sharp(animatedWebp).metadata()).pages, 2);
  const jpeg = await noise(300).jpeg().toBuffer();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><image href="file:///etc/passwd"/></svg>';
  for (const [name, image] of Object.entries({
    svg: Buffer.from(svg),
    xmlSvg: Buffer.from('<?xml version="1.0"?>' + svg),
    gif: await canvas(40, 40).gif().toBuffer(),
    avif: await canvas(40, 40).avif().toBuffer(),
    tiff: await canvas(40, 40).tiff().toBuffer(),
    animatedPng,
    hiddenAnimation: withChunks(chunk("tEXt", Buffer.from("Comment\0IDAT")), chunk("acTL", animation)),
    animatedWebp,
    pixels: await canvas(3000, 3000).png().toBuffer(),
    truncated: jpeg.subarray(0, jpeg.length / 2),
    disguised: Buffer.concat([png.subarray(0, 8), Buffer.from(svg)]),
    text: Buffer.from("photo"),
  })) {
    const { status, body } = await put(owner, image.toString("base64"));
    assert.deepEqual([status, body], [400, { error: "INVALID_IMAGE" }], name);
  }
  const mentioned = withChunks(chunk("tEXt", Buffer.from("Comment\0about acTL")));
  assert.equal((await put(owner, mentioned.toString("base64"))).status, 200);
  await owner.act("avatar/remove", { expectedRevision: (await owner.read()).profile.avatarVersion });
  const heavy = Buffer.concat([await canvas(40, 40).jpeg().toBuffer(), Buffer.alloc(160 * KIB)]);
  for (const image of [undefined, null, "", "not base64!", 7, ["aa"], "data:image/png;base64," + png.toString("base64"),
    heavy.toString("base64")]) {
    assert.equal((await put(owner, image)).status, 400);
  }
  for (const expectedRevision of [undefined, 0, "", "x".repeat(40), {}]) {
    assert.equal((await owner.act("avatar/put", { expectedRevision, image: png.toString("base64") })).status, 400);
    assert.equal((await owner.act("avatar/remove", { expectedRevision })).status, 400);
  }
  assert.equal((await owner.read()).profile.avatarVersion, null);
});

test("the busiest accepted photo stays within the storage limit", async () => {
  const owner = await app.customer("photo-noise@example.test");
  let version = null;
  for (const source of [await noise(300).jpeg({ quality: 100 }).toBuffer(), await noise(190, 4).png().toBuffer()]) {
    assert.ok(source.length > 96 * KIB && source.length <= 160 * KIB, String(source.length));
    const { status, body } = await put(owner, source.toString("base64"), version);
    assert.equal(status, 200, JSON.stringify(body));
    version = body.avatarVersion;
    const { image } = await show(owner, version);
    assert.ok(image.length <= 96 * KIB, String(image.length));
    assert.equal((await sharp(image).metadata()).hasAlpha, false);
  }
});

test("a photo from an earlier session is not saved to the next account and closing removes it", async () => {
  const { customer, ok, request } = app;
  const first = await customer("photo-first@example.test");
  const second = await customer("photo-second@example.test");
  const image = await base64(canvas(50, 50).png());
  const input = { sessionVersion: first.sessionVersion, expectedRevision: null, image };
  const { status, body } = await request("avatar/put", input, { sessionDigest: second.sessionDigest });
  assert.deepEqual([status, body], [409, { error: "SESSION_CHANGED" }]);
  await put(first, image);
  await put(second, image);
  const before = (await rows()).length;
  await ok("close", { password, consent: true }, { sessionDigest: first.sessionDigest });
  assert.equal((await rows()).length, before - 1);
  assert.equal((await show(second, (await second.read()).profile.avatarVersion)).status, 200);
});

test("photo processing is limited for one address and leaves the contacts editable", async () => {
  const { sessionDigest, sessionVersion, act } = await app.customer("photo-limit@example.test");
  const input = { sessionVersion, expectedRevision: null, image: "AAAA" };
  const attempts = Array.from({ length: 61 }, () => app.request("avatar/put", input, { sessionDigest, ip: "192.0.2.77" }));
  const statuses = (await Promise.all(attempts)).map(({ status }) => status);
  assert.deepEqual([statuses.filter((status) => status === 400).length, statuses.filter((status) => status === 429).length], [60, 1]);
  assert.equal((await act("profile/update", { expectedRevision: 0, patch: { name: "Олена" } })).status, 200);
});
