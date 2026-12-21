import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

import { createLoader, src } from "./support/load-tsx.mjs";

const entries = (id) =>
  ["uk", "ru"].map((locale) => ({
    url: `https://fixture.example/${locale}/${id}`
  }));

const storeDirectory = async () => {
  const root = join(process.cwd(), ".next", "cache", "sitemap-v1");
  const [scope] = await readdir(root);
  return join(root, scope);
};

const storedSnapshots = async () => {
  const directory = await storeDirectory();
  const names = await readdir(directory);
  const snapshots = [];
  for (const name of names) {
    if (name === "publication" || name === "newest") continue;
    const value = await readFile(join(directory, name), "utf8");
    snapshots.push(JSON.parse(gunzipSync(Buffer.from(value, "base64"))));
  }
  return snapshots.map((snapshot) => snapshot[0].url);
};

const holdable = () => {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const pending = () => new Promise(() => {});

test("a production deployment builds a new sitemap while retaining the last complete response", async (t) => {
  const names = [
    "VERCEL",
    "VERCEL_ENV",
    "VERCEL_DEPLOYMENT_ID",
    "VERCEL_URL",
    "VERCEL_GIT_COMMIT_SHA"
  ];
  const saved = names.map((name) => process.env[name]);
  t.after(() => {
    for (const [index, name] of names.entries()) {
      if (saved[index] === undefined) delete process.env[name];
      else process.env[name] = saved[index];
    }
  });
  process.env.VERCEL = "1";
  process.env.VERCEL_ENV = "production";
  delete process.env.VERCEL_URL;
  delete process.env.VERCEL_GIT_COMMIT_SHA;

  const values = new Map();
  const background = [];
  const getCache = ({ keyHashFunction }) => ({
    get: async (key) => values.get(keyHashFunction(key)) ?? null,
    set: async (key, value) => values.set(keyHashFunction(key), value),
    delete: async (key) => values.delete(keyHashFunction(key))
  });
  const start = (deployment) => {
    if (deployment) process.env.VERCEL_DEPLOYMENT_ID = deployment;
    else delete process.env.VERCEL_DEPLOYMENT_ID;
    return createLoader({
      "@vercel/functions": {
        getCache,
        waitUntil: (task) => background.push(task)
      }
    })(join(src, "lib/sitemapSnapshot.ts"));
  };
  const legacy = entries("legacy");
  const city = entries("city");
  const previous = start();
  await previous.readSitemap(async () => legacy);
  await previous.invalidateSitemap();

  const build = holdable();
  assert.deepEqual(
    await start("dpl_city").readSitemap(() => build.promise),
    legacy
  );
  assert.equal(
    background.length,
    1,
    "the previous deployment is only the fallback"
  );
  build.release(city);
  await Promise.all(background.splice(0));
  assert.deepEqual(await start("dpl_city").readSitemap(pending), city);

  const { markDegraded } = createLoader({})(join(src, "lib/degradedMark.ts"));
  assert.deepEqual(
    await start("dpl_degraded").readSitemap(async () =>
      markDegraded(entries("partial"))
    ),
    city
  );
  await Promise.all(background.splice(0));

  t.mock.method(console, "error", () => {});
  assert.deepEqual(
    await start("dpl_next").readSitemap(async () => {
      throw Error("CMS busy");
    }),
    city
  );
  await Promise.all(background.splice(0));
});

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
  // Reads through a fresh worker without waiting on the build it starts.
  const peek = async () => {
    const queued = background.length;
    const served = await start().readSitemap(pending);
    background.splice(queued);
    return served;
  };
  const until = async (expected) => {
    for (let round = 0; round < 50; round++) {
      if ((await peek())[0].url === expected[0].url) return;
      await setImmediate();
    }
    assert.fail(`never served ${expected[0].url}`);
  };
  return {
    start,
    peek,
    until,
    background,
    settle: () => Promise.all(background.splice(0))
  };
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
  assert.ok(!(await storedSnapshots()).includes(stale[0].url));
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

const rotate = async (writer, times) => {
  for (let index = 0; index < times; index++) await writer.invalidateSitemap();
};

test("a superseded build finishing after a newer one never rolls the fallback back", async (t) => {
  const { start, settle, until } = await workers(t);
  const a = entries("a"),
    older = entries("older"),
    newer = entries("newer");
  const writer = start();
  assert.deepEqual(await writer.readSitemap(async () => a), a);

  await writer.invalidateSitemap();
  const first = holdable();
  assert.deepEqual(await start().readSitemap(() => first.promise), a);
  await writer.invalidateSitemap();
  const second = holdable();
  assert.deepEqual(await start().readSitemap(() => second.promise), a);
  await rotate(writer, 2);

  second.release(newer);
  await until(newer);
  first.release(older);
  await settle();
  assert.deepEqual(await start().readSitemap(pending), newer);
  await writer.invalidateSitemap();
  assert.deepEqual(await start().readSitemap(pending), newer);
});

test("a build kept from a lost publication record never outranks a fresh sitemap", async (t) => {
  const { start, settle, peek } = await workers(t);
  const a = entries("a"),
    b = entries("b"),
    e = entries("e"),
    old = entries("old");
  const writer = start();
  assert.deepEqual(await writer.readSitemap(async () => a), a);
  await rotate(writer, 3);
  const build = holdable();
  assert.deepEqual(await start().readSitemap(() => build.promise), a);
  await writer.invalidateSitemap();
  build.release(b);
  await settle();
  assert.deepEqual(await peek(), b);

  const straddling = holdable();
  assert.deepEqual(await start().readSitemap(() => straddling.promise), b);
  await rm(join(await storeDirectory(), "publication"));
  assert.deepEqual(await start().readSitemap(async () => e), e);
  assert.deepEqual(await peek(), e);
  await rotate(writer, 5);
  straddling.release(old);
  await settle();
  assert.deepEqual(await peek(), e);
});

test("a publication written by an older deployment hides builds of the previous epoch", async (t) => {
  const { start, settle } = await workers(t);
  const a = entries("a"),
    b = entries("b"),
    c = entries("c");
  const writer = start();
  assert.deepEqual(await writer.readSitemap(async () => a), a);
  await rotate(writer, 3);
  const build = holdable();
  assert.deepEqual(await start().readSitemap(() => build.promise), a);
  await writer.invalidateSitemap();
  build.release(b);
  await settle();
  assert.deepEqual(await start().readSitemap(async () => c), b);
  await settle();
  assert.deepEqual(await start().readSitemap(pending), c);

  const directory = await storeDirectory();
  const state = JSON.parse(
    await readFile(join(directory, "publication"), "utf8")
  );
  const complete = await readFile(join(directory, state.current), "utf8");
  await writeFile(
    join(directory, "publication"),
    JSON.stringify({
      current: "written-by-older-code",
      retired: state.current,
      fallback: complete
    })
  );
  assert.deepEqual(await start().readSitemap(pending), c);
  await writer.invalidateSitemap();
  assert.deepEqual(await start().readSitemap(pending), c);
});

test("a hung build is abandoned so the worker can build again", async (t) => {
  const { start } = await workers(t);
  const a = entries("a"),
    c = entries("c");
  const writer = start();
  assert.deepEqual(await writer.readSitemap(async () => a), a);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(console, "error", () => {});
  const worker = start();
  await writer.invalidateSitemap();
  assert.deepEqual(await worker.readSitemap(pending), a);
  t.mock.timers.tick(55_000);
  await setImmediate();
  t.mock.timers.tick(5_001);
  assert.deepEqual(await worker.readSitemap(async () => c), a);
  for (let round = 0; round < 50; round++) {
    if ((await worker.readSitemap(pending))[0].url === c[0].url) return;
    await setImmediate();
  }
  assert.fail("the worker never built again");
});

test("the higher of two superseded builds wins when both record themselves at once", async () => {
  const values = new Map();
  const pointerWrites = [];
  let gated = true;
  const storage = {
    readSitemapValue: async (key) => values.get(key) ?? null,
    deleteSitemapValue: async (key) => {
      values.delete(key);
    },
    writeSitemapValue: async (key, value) => {
      if (key !== "newest" || !gated) {
        values.set(key, value);
        return;
      }
      // The first pointer write lands, then is overwritten before its writer reads it back.
      await new Promise((resolve) => {
        pointerWrites.push({ value, resolve });
        if (pointerWrites.length < 2) return;
        gated = false;
        for (const write of pointerWrites) values.set(key, write.value);
        for (const write of pointerWrites.splice(0)) write.resolve();
      });
    }
  };
  const background = [];
  const start = () =>
    createLoader({
      "@vercel/functions": { waitUntil: (task) => background.push(task) },
      "./sitemapStorage": storage
    })(join(src, "lib/sitemapSnapshot.ts"));
  const a = entries("a"),
    older = entries("older"),
    newer = entries("newer");
  const writer = start();
  assert.deepEqual(await writer.readSitemap(async () => a), a);
  await writer.invalidateSitemap();
  const low = holdable();
  assert.deepEqual(await start().readSitemap(() => low.promise), a);
  await writer.invalidateSitemap();
  const high = holdable();
  assert.deepEqual(await start().readSitemap(() => high.promise), a);
  await rotate(writer, 2);

  high.release(newer);
  low.release(older);
  await Promise.all(background.splice(0));
  assert.deepEqual(await start().readSitemap(pending), newer);
});

// Shared storage in memory, with one read that can be held until released.
const memoryWorkers = () => {
  const values = new Map();
  let pause;
  const storage = {
    readSitemapValue: async (key) => {
      if (pause?.key === key) {
        const held = pause;
        pause = undefined;
        held.reached();
        await held.released;
      }
      return values.get(key) ?? null;
    },
    writeSitemapValue: async (key, value) => {
      values.set(key, value);
    },
    deleteSitemapValue: async (key) => {
      values.delete(key);
    }
  };
  const background = [];
  const start = () =>
    createLoader({
      "@vercel/functions": { waitUntil: (task) => background.push(task) },
      "./sitemapStorage": storage
    })(join(src, "lib/sitemapSnapshot.ts"));
  const holdRead = (key) => {
    let release, reached;
    const released = new Promise((resolve) => (release = resolve));
    const hit = new Promise((resolve) => (reached = resolve));
    pause = { key, released, reached };
    return { release, hit };
  };
  const peek = async () => {
    const queued = background.length;
    const served = await start().readSitemap(pending);
    background.splice(queued);
    return served[0].url;
  };
  const settle = () => Promise.all(background.splice(0));
  const pointer = () => JSON.parse(values.get("newest")).key;
  // `a` is complete for seq 0; `b` was built for seq 1 and finished after the rotation to seq 2.
  const withKeptBuild = async () => {
    const writer = start();
    await writer.readSitemap(async () => entries("a"));
    await writer.invalidateSitemap();
    const build = holdable();
    await start().readSitemap(() => build.promise);
    await writer.invalidateSitemap();
    build.release(entries("b"));
    await settle();
    return writer;
  };
  return {
    start,
    holdRead,
    peek,
    settle,
    pointer,
    withKeptBuild,
    background,
    values
  };
};

const url = (id) => entries(id)[0].url;

test("a reader whose kept build is folded into the fallback meanwhile still serves it", async () => {
  const { start, holdRead, peek, pointer, withKeptBuild } = memoryWorkers();
  const writer = await withKeptBuild();
  assert.equal(await peek(), url("b"));
  const held = holdRead(pointer());
  const reader = start().readSitemap(pending);
  await held.hit;
  await writer.invalidateSitemap();
  held.release();
  assert.equal((await reader)[0].url, url("b"));
});

test("two concurrent invalidations keep the kept build as the fallback", async () => {
  const { start, holdRead, peek, pointer, withKeptBuild } = memoryWorkers();
  const writer = await withKeptBuild();
  const held = holdRead(pointer());
  const slow = start().invalidateSitemap();
  await held.hit;
  await writer.invalidateSitemap();
  held.release();
  await slow;
  assert.equal(await peek(), url("b"));
});

test("a reader whose kept build is replaced by a newer one serves the newer one", async () => {
  const { start, holdRead, peek, pointer, background } = memoryWorkers();
  const writer = start();
  await writer.readSitemap(async () => entries("a"));
  await writer.invalidateSitemap();
  const first = holdable();
  await start().readSitemap(() => first.promise);
  await writer.invalidateSitemap();
  const second = holdable();
  await start().readSitemap(() => second.promise);
  await writer.invalidateSitemap();
  const [firstBuild, secondBuild] = background.splice(0);
  first.release(entries("b1"));
  await firstBuild;
  assert.equal(await peek(), url("b1"));

  const held = holdRead(pointer());
  const reader = start().readSitemap(pending);
  await held.hit;
  second.release(entries("b2"));
  await secondBuild;
  held.release();
  assert.equal((await reader)[0].url, url("b2"));
});

test("a build completed while an invalidation is rotating stays served after the rotation", async () => {
  const { start, holdRead, peek, settle } = memoryWorkers();
  const writer = start();
  await writer.readSitemap(async () => entries("a"));
  await writer.invalidateSitemap();
  const build = holdable();
  await start().readSitemap(() => build.promise);
  const held = holdRead("newest");
  const rotation = start().invalidateSitemap();
  await held.hit;
  build.release(entries("b"));
  await settle();
  assert.equal(await peek(), url("b"));
  held.release();
  await rotation;
  assert.equal(await peek(), url("b"));
});

test("snapshots kept from superseded builds do not pile up", async (t) => {
  const { start, background } = await workers(t);
  const writer = start();
  assert.deepEqual(
    await writer.readSitemap(async () => entries("a")),
    entries("a")
  );
  for (let round = 0; round < 6; round++) {
    await writer.invalidateSitemap();
    const older = holdable();
    await start().readSitemap(() => older.promise);
    await writer.invalidateSitemap();
    const newer = holdable();
    await start().readSitemap(() => newer.promise);
    await rotate(writer, 2);
    const [olderBuild, newerBuild] = background.splice(0);
    older.release(entries(`older${round}`));
    await olderBuild;
    newer.release(entries(`newer${round}`));
    await newerBuild;
  }
  assert.ok((await storedSnapshots()).length <= 2);
  await rotate(writer, 2);
  assert.deepEqual(await storedSnapshots(), []);
});

test("a retired build completed after an older deployment rotated outranks its fallback", async () => {
  const { start, peek, settle, values } = memoryWorkers();
  const writer = start();
  await writer.readSitemap(async () => entries("a"));
  await writer.invalidateSitemap();
  const build = holdable();
  await start().readSitemap(() => build.promise);
  const state = JSON.parse(values.get("publication"));
  values.set(
    "publication",
    JSON.stringify({
      current: "rotated-by-older-code",
      retired: state.current,
      fallback: state.fallback
    })
  );
  build.release(entries("b"));
  await settle();
  assert.equal(await peek(), url("b"));
});

test("a sitemap built from degraded totals is stored with a short TTL", async () => {
  const { markDegraded } = createLoader({})(join(src, "lib/degradedMark.ts"));
  const writes = [];
  const values = new Map();
  const storage = {
    readSitemapValue: async (key) => values.get(key) ?? null,
    deleteSitemapValue: async (key) => {
      values.delete(key);
    },
    writeSitemapValue: async (key, value, ttl) => {
      writes.push({ key, ttl });
      values.set(key, value);
    }
  };
  const start = () =>
    createLoader({
      "@vercel/functions": { waitUntil: () => {} },
      "./sitemapStorage": storage
    })(join(src, "lib/sitemapSnapshot.ts"));
  await start().readSitemap(async () => markDegraded(entries("a")));
  assert.equal(writes.at(-1).ttl, 600);
  values.clear();
  writes.length = 0;
  await start().readSitemap(async () => entries("a"));
  assert.equal(writes.at(-1).ttl, undefined);
});
