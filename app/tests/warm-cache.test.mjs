import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  report,
  sitemapPaths,
  warm,
  warmOrder
} from "../scripts/warm-cache.mjs";

const SKIP_SCRIPT = fileURLToPath(
  new URL("../scripts/skip-unchanged-build.sh", import.meta.url)
);

const clock = () => {
  let time = 0;
  return {
    now: () => time,
    wait: async (ms) => {
      time += ms;
    },
    spend: (ms) => {
      time += ms;
    }
  };
};

test("sitemap pages are read as paths, without the alternate links", () => {
  const xml = `<urlset><url>
    <loc>https://hookahstore.com.ua/uk/hookah</loc>
    <xhtml:link rel="alternate" hreflang="ru" href="https://hookahstore.com.ua/ru/hookah"/>
    </url><url><loc> https://hookahstore.com.ua/uk/search?q=a&amp;b=1 </loc></url></urlset>`;
  assert.deepEqual(sitemapPaths(xml), ["/uk/hookah", "/uk/search?q=a&b=1"]);
});

test("shallow pages are warmed first and each page once", () => {
  assert.deepEqual(
    warmOrder([
      "/uk/hookah/yahya/1-item",
      "/uk/hookah",
      "/uk",
      "/ru/hookah/yahya",
      "/uk/hookah",
      "/ru"
    ]),
    ["/uk", "/ru", "/uk/hookah", "/ru/hookah/yahya", "/uk/hookah/yahya/1-item"]
  );
});

test("every page is requested and counted by its cache state", async () => {
  const seen = [];
  const { now, wait, spend } = clock();
  const result = await warm({
    origin: "https://shop.test",
    paths: ["/a", "/b", "/c", "/gone"],
    concurrency: 2,
    now,
    wait,
    load: async (url) => {
      seen.push(url);
      spend(100);
      if (url.endsWith("/gone")) return { status: 404, cache: "MISS" };
      return { status: 200, cache: url.endsWith("/a") ? "HIT" : "MISS" };
    }
  });
  assert.deepEqual(seen.sort(), [
    "https://shop.test/a",
    "https://shop.test/b",
    "https://shop.test/c",
    "https://shop.test/gone"
  ]);
  assert.deepEqual(result.cache, { HIT: 1, MISS: 3 });
  assert.deepEqual(result.missing, ["/gone"]);
  assert.equal(result.left, 0);
  assert.equal(result.ok, true);
  assert.match(report(result), /Requested 4 of 4 pages/);
});

test("a failed page is retried once, then reported", async () => {
  const calls = {};
  const { now, wait } = clock();
  const paths = Array.from({ length: 60 }, (_, index) => `/p${index}`);
  const result = await warm({
    origin: "",
    paths: ["/flaky", "/down", ...paths],
    concurrency: 1,
    now,
    wait,
    load: async (path) => {
      calls[path] = (calls[path] ?? 0) + 1;
      if (path === "/down") return { status: 502, cache: "none" };
      if (path === "/flaky" && calls[path] === 1) throw new Error("reset");
      return { status: 200, cache: "MISS" };
    }
  });
  assert.equal(calls["/flaky"], 2);
  assert.equal(calls["/down"], 2);
  assert.deepEqual(result.failed, [{ path: "/down", status: 502 }]);
  assert.equal(result.requested, 62);
  assert.equal(result.ok, true);
});

test("a slow answer pauses the other requests", async () => {
  const startedAt = {};
  const { now, wait, spend } = clock();
  const result = await warm({
    origin: "",
    paths: ["/slow", "/next"],
    concurrency: 1,
    now,
    wait,
    load: async (path) => {
      startedAt[path] = now();
      spend(path === "/slow" ? 9000 : 100);
      return { status: 200, cache: "MISS" };
    }
  });
  assert.equal(startedAt["/next"], 9000 + 15_000);
  assert.equal(result.pauses, 1);
  assert.equal(result.slowest[0].path, "/slow");
});

test("a site that keeps failing stops the run", async () => {
  let calls = 0;
  const { now, wait } = clock();
  const result = await warm({
    origin: "",
    paths: Array.from({ length: 200 }, (_, index) => `/p${index}`),
    concurrency: 1,
    now,
    wait,
    load: async () => {
      calls += 1;
      return { status: 503, cache: "none" };
    }
  });
  assert.equal(result.aborted, true);
  assert.equal(result.ok, false);
  assert.equal(calls, 20);
  assert.match(report(result), /Stopped: the site kept failing/);
});

test("too many failed pages fail the run", async () => {
  const { now, wait } = clock();
  const result = await warm({
    origin: "",
    paths: Array.from({ length: 100 }, (_, index) => `/p${index}`),
    concurrency: 1,
    now,
    wait,
    load: async (path) => ({
      status: Number(path.slice(2)) % 20 === 0 ? 500 : 200,
      cache: "MISS"
    })
  });
  assert.equal(result.failed.length, 5);
  assert.equal(result.ok, false);
});

test("the run stops starting requests when the time is up", async () => {
  const { now, wait, spend } = clock();
  const result = await warm({
    origin: "",
    paths: ["/a", "/b", "/c"],
    concurrency: 1,
    budgetMs: 1500,
    now,
    wait,
    load: async () => {
      spend(1000);
      return { status: 200, cache: "MISS" };
    }
  });
  assert.equal(result.requested, 2);
  assert.equal(result.left, 1);
  assert.equal(result.ok, true);
  assert.match(report(result), /Out of time with 1 pages left/);
});

const repository = () => {
  const root = mkdtempSync(join(tmpdir(), "skip-build-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = (file) => {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), String(Math.random()));
    git("add", ".");
    git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      file
    );
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const decide = (previous, current = git("rev-parse", "HEAD")) =>
    spawnSync("sh", [SKIP_SCRIPT], {
      cwd: join(root, "app"),
      env: {
        ...process.env,
        VERCEL_GIT_PREVIOUS_SHA: previous,
        VERCEL_GIT_COMMIT_SHA: current
      }
    }).status === 0
      ? "skip"
      : "build";
  return { commit, decide };
};

test("a build is skipped only when the storefront is unchanged since the last deployment", () => {
  const { commit, decide } = repository();
  const first = commit("app/page.tsx");
  assert.equal(decide(""), "build");
  assert.equal(decide(first), "build");

  commit("admin/schema.json");
  assert.equal(decide(first), "skip");

  const second = commit("app/page.tsx");
  commit("admin/schema.json");
  assert.equal(decide(first), "build");
  assert.equal(decide(second), "skip");
  assert.equal(decide("0123456789abcdef0123456789abcdef01234567"), "build");
});

test("Vercel runs the skip check before a build", () => {
  const config = JSON.parse(
    readFileSync(new URL("../vercel.json", import.meta.url), "utf8")
  );
  assert.equal(config.ignoreCommand, "sh scripts/skip-unchanged-build.sh");
});
