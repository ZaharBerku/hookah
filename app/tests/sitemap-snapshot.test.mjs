import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { createLoader, src } from "./support/load-tsx.mjs";

const entries = (id) =>
  ["uk", "ru"].map((locale) => ({
    url: `https://fixture.example/${locale}/${id}`
  }));

const workers = async (t) => {
  const cwd = process.cwd();
  const vercel = process.env.VERCEL;
  delete process.env.VERCEL;
  const directory = await mkdtemp(join(tmpdir(), "sitemap-store-"));
  const background = [];
  process.chdir(directory);
  t.after(async () => {
    process.chdir(cwd);
    if (vercel !== undefined) process.env.VERCEL = vercel;
    await rm(directory, { recursive: true, force: true });
  });
  const start = () =>
    createLoader({
      "@vercel/functions": {
        waitUntil: (task) => background.push(task)
      }
    })(join(src, "lib/sitemapSnapshot.ts"));
  return { start, settle: () => Promise.all(background.splice(0)) };
};

test("fresh workers serve the last complete generation during overlapping refreshes and source failures", async (t) => {
  const { start, settle } = await workers(t);
  const first = start();
  const a = entries("a"),
    b = entries("b"),
    c = entries("c");
  assert.deepEqual(await first.readSitemap(async () => a), a);

  await first.invalidateSitemap();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const coldWorker = start();
  const whileHeld = await coldWorker.readSitemap(() => held);
  assert.deepEqual(whileHeld, a);
  assert.deepEqual(
    await coldWorker.readSitemap(() => assert.fail("duplicate fill")),
    a
  );

  await first.invalidateSitemap();
  assert.deepEqual(await first.readSitemap(async () => c), a);
  await setImmediate();
  release(b);
  await settle();
  assert.deepEqual(
    await start().readSitemap(() => assert.fail("already warm")),
    c
  );

  await first.invalidateSitemap();
  const failed = start();
  t.mock.method(console, "error", () => {});
  assert.deepEqual(
    await failed.readSitemap(async () => {
      throw Error("upstream");
    }),
    c
  );
  await settle();
  await failed.invalidateSitemap();
  assert.deepEqual(await start().readSitemap(async () => b), c);
  await settle();
  assert.deepEqual(
    await start().readSitemap(() => assert.fail("already warm")),
    b
  );
});

test("a first failure cannot create a sitemap and a later successful read can seed it", async (t) => {
  const { start } = await workers(t);
  const first = start();
  await assert.rejects(
    first.readSitemap(async () => {
      throw Error("upstream");
    }),
    /upstream/
  );
  const a = entries("healthy");
  assert.deepEqual(await first.readSitemap(async () => a), a);
  assert.deepEqual(
    await start().readSitemap(() => assert.fail("already warm")),
    a
  );
});

const holdable = () => {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const pending = () => new Promise(() => {});

test("a build superseded by later publications still replaces the older fallback", async (t) => {
  const { start, settle } = await workers(t);
  const a = entries("a"),
    b = entries("b");
  const writer = start();
  assert.deepEqual(await writer.readSitemap(async () => a), a);

  await writer.invalidateSitemap();
  const build = holdable();
  const worker = start();
  assert.deepEqual(await worker.readSitemap(() => build.promise), a);
  await writer.invalidateSitemap();
  await writer.invalidateSitemap();
  build.release(b);
  await settle();

  assert.deepEqual(await start().readSitemap(pending), b);
  await writer.invalidateSitemap();
  assert.deepEqual(await start().readSitemap(pending), b);
});

test("a slow superseded build never replaces a newer complete sitemap", async (t) => {
  const { start, settle } = await workers(t);
  const a = entries("a"),
    stale = entries("stale"),
    c = entries("c");
  const writer = start();
  assert.deepEqual(await writer.readSitemap(async () => a), a);

  await writer.invalidateSitemap();
  const slow = holdable();
  assert.deepEqual(await start().readSitemap(() => slow.promise), a);
  await writer.invalidateSitemap();
  const fresh = start();
  assert.deepEqual(await fresh.readSitemap(async () => c), a);
  while (
    (await fresh.readSitemap(() => assert.fail("already building")))[0].url !==
    c[0].url
  ) {
    await setImmediate();
  }
  await writer.invalidateSitemap();
  slow.release(stale);
  await settle();

  assert.deepEqual(await start().readSitemap(pending), c);
});

test("a worker keeps one build running while publications keep rotating the sitemap", async (t) => {
  const { start, settle } = await workers(t);
  const a = entries("a"),
    b = entries("b"),
    c = entries("c");
  const writer = start();
  assert.deepEqual(await writer.readSitemap(async () => a), a);

  const worker = start();
  const build = holdable();
  let builds = 0;
  const generate = () => {
    builds += 1;
    return builds === 1 ? build.promise : Promise.resolve(c);
  };
  await writer.invalidateSitemap();
  assert.deepEqual(await worker.readSitemap(generate), a);
  await writer.invalidateSitemap();
  assert.deepEqual(await worker.readSitemap(generate), a);
  assert.equal(builds, 1);

  build.release(b);
  await settle();
  assert.deepEqual(await worker.readSitemap(generate), b);
  await settle();
  assert.equal(builds, 2);
  assert.deepEqual(await worker.readSitemap(pending), c);
});
