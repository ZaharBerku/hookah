import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";
import { APP_DIR, SKIP_REASON, TEST_PG_URL } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const pluginsConfig = require("../config/plugins.js");
const serverConfig = require("../config/server.js");
const databaseConfig = require("../config/database.js");
const middlewaresConfig = require("../config/middlewares.js");

const fakeEnv = (values) => {
  const env = (key, fallback) => values[key] ?? fallback;
  env.bool = (key, fallback) => (key in values ? values[key] === "true" : fallback);
  env.int = (key, fallback) => (key in values ? Number(values[key]) : fallback);
  env.array = (key, fallback) => (key in values ? values[key].split(",") : fallback);
  return env;
};

describe("config/plugins.js", () => {
  test("refuses to load in production without JWT_SECRET", () => {
    assert.throws(
      () => pluginsConfig({ env: fakeEnv({ NODE_ENV: "production" }) }),
      /JWT_SECRET is required/
    );
  });

  test("image work runs on one libvips thread without a cache", () => {
    const upload = pluginsConfig({ env: fakeEnv({ NODE_ENV: "development" }) }).upload.config;
    assert.deepEqual(upload.sharp, { concurrency: 1, cache: false, limitInputPixels: 50_000_000 });
  });

  test("passes JWT_SECRET through and has no fallback secret", () => {
    const withSecret = pluginsConfig({
      env: fakeEnv({ NODE_ENV: "production", JWT_SECRET: "from-env" }),
    });
    assert.equal(withSecret["users-permissions"].config.jwtSecret, "from-env");

    const withoutSecret = pluginsConfig({ env: fakeEnv({ NODE_ENV: "development" }) });
    assert.equal(withoutSecret["users-permissions"].config.jwtSecret, undefined);
  });

  test("stores uploads at the bucket root unless AWS_ROOT_PATH is set", () => {
    const options = pluginsConfig({ env: fakeEnv({ JWT_SECRET: "x" }) }).upload.config
      .providerOptions;
    assert.ok(!("rootPath" in options));

    const blank = pluginsConfig({ env: fakeEnv({ JWT_SECRET: "x", AWS_ROOT_PATH: "" }) }).upload
      .config.providerOptions;
    assert.ok(!("rootPath" in blank));
  });

  test("passes AWS_ROOT_PATH to the upload provider without surrounding slashes", () => {
    for (const value of ["staging", "/staging", "staging/", "/staging//"]) {
      const options = pluginsConfig({ env: fakeEnv({ JWT_SECRET: "x", AWS_ROOT_PATH: value }) })
        .upload.config.providerOptions;
      assert.equal(options.rootPath, "staging", value);
    }
    const nested = pluginsConfig({ env: fakeEnv({ JWT_SECRET: "x", AWS_ROOT_PATH: "a/b" }) });
    assert.equal(nested.upload.config.providerOptions.rootPath, "a/b");
  });

  test("accepts only images in the Media Library", () => {
    const config = pluginsConfig({ env: fakeEnv({ JWT_SECRET: "x" }) });
    assert.deepEqual(config.upload.config.security, { allowedTypes: ["image/*"] });
  });

  test("caps GraphQL page size at 250", () => {
    const config = pluginsConfig({ env: fakeEnv({ JWT_SECRET: "x" }) });
    assert.equal(config.graphql.config.maxLimit, 250);
  });
});

describe("config/database.js and config/middlewares.js", () => {
  test("keeps no idle Postgres connection unless asked to", () => {
    const config = databaseConfig({ env: fakeEnv({ DATABASE_CLIENT: "postgres" }) });
    assert.equal(config.connection.pool.min, 0);
    const pinned = databaseConfig({ env: fakeEnv({ DATABASE_CLIENT: "postgres", DATABASE_POOL_MIN: "2" }) });
    assert.equal(pinned.connection.pool.min, 2);
  });

  test("does not send X-Powered-By", () => {
    assert.ok(!middlewaresConfig.includes("strapi::poweredBy"));
  });
});

describe("config/server.js", () => {
  test("trusts the proxy by default and allows turning it off", () => {
    assert.equal(serverConfig({ env: fakeEnv({}) }).proxy.koa, true);
    assert.equal(serverConfig({ env: fakeEnv({ IS_PROXIED: "false" }) }).proxy.koa, false);
  });
});

describe("publish-orders-without-published-at script", { skip: SKIP_REASON }, () => {
  const run = promisify(execFile);
  const script = join(APP_DIR, "scripts/publish-orders-without-published-at.js");
  const database = `prestep_test_${process.pid}_${Date.now()}`;
  let client;
  let databaseUrl;

  const adminQuery = async (sql) => {
    const { Client } = require("pg");
    const admin = new Client({ connectionString: TEST_PG_URL });
    await admin.connect();
    try {
      await admin.query(sql);
    } finally {
      await admin.end();
    }
  };

  const runScript = (args = []) =>
    run(process.execPath, [script, ...args], {
      cwd: APP_DIR,
      env: {
        PATH: process.env.PATH,
        DATABASE_CLIENT: "postgres",
        DATABASE_URL: databaseUrl,
        DATABASE_SSL: "false",
      },
    }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      ({ code, stdout, stderr }) => ({ code, stdout, stderr })
    );

  before(async () => {
    await adminQuery(`create database "${database}"`);
    const url = new URL(TEST_PG_URL);
    url.pathname = `/${database}`;
    url.username = url.username || "postgres";
    url.password = "never-print-this";
    databaseUrl = url.toString();
    const { Client } = require("pg");
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    await client.query(
      "create table orders (id serial primary key, created_at timestamp, updated_at timestamp, published_at timestamp)"
    );
    await client.query(
      "insert into orders (created_at, updated_at, published_at) values (now(), now(), null), (null, now(), null), (now(), now(), now())"
    );
  });

  after(async () => {
    await client?.end();
    await adminQuery(`drop database if exists "${database}" with (force)`);
  });

  test("publishes orders on a Strapi 4 database and names the target", async () => {
    const result = await runScript();
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`database: [^\\n]+/${database} \\(schema public\\)`));
    assert.doesNotMatch(result.stdout + result.stderr, /never-print-this/);
    assert.match(result.stdout, /orders updated: 2/);
    const { rows } = await client.query("select count(*)::int as n from orders where published_at is null");
    assert.equal(rows[0].n, 0);
  });

  test("refuses a database already on Strapi 5", async () => {
    await client.query("alter table orders add column document_id varchar(255)");
    await client.query("insert into orders (created_at, updated_at, published_at) values (now(), now(), null)");
    const result = await runScript();
    assert.equal(result.code, 1);
    assert.match(result.stderr, /already on Strapi 5/);
    assert.match(result.stdout, new RegExp(`/${database} `));
    const { rows } = await client.query("select count(*)::int as n from orders where published_at is null");
    assert.equal(rows[0].n, 1);
  });
});
