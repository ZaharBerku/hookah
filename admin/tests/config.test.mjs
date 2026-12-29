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
const supplierWatchConfig = require("../config/supplier-watch.js");

const fakeEnv = (values) => {
  const env = (key, fallback) => values[key] ?? fallback;
  env.bool = (key, fallback) => (key in values ? values[key] === "true" : fallback);
  env.int = (key, fallback) => (key in values ? parseInt(values[key], 10) : fallback);
  env.array = (key, fallback) => (key in values ? values[key].split(",") : fallback);
  return env;
};

describe("config/supplier-watch.js", () => {
  const switches = (values) => {
    const { schedulerEnabled, commandsEnabled } = supplierWatchConfig({ env: fakeEnv(values) });
    return { schedulerEnabled, commandsEnabled };
  };

  test("the schedule and the Telegram commands run in production only, unless asked for", () => {
    assert.deepEqual(switches({ NODE_ENV: "production" }), { schedulerEnabled: true, commandsEnabled: true });
    for (const NODE_ENV of ["development", "test"]) {
      assert.deepEqual(switches({ NODE_ENV }), { schedulerEnabled: false, commandsEnabled: false });
      assert.deepEqual(switches({ NODE_ENV, SUPPLIER_WATCH_SCHEDULER: "true" }), { schedulerEnabled: true, commandsEnabled: true });
    }
  });

  test("the commands and the schedule are switched off separately", () => {
    const NODE_ENV = "production";
    assert.deepEqual(switches({ NODE_ENV, SUPPLIER_WATCH_SCHEDULER: "false" }), { schedulerEnabled: false, commandsEnabled: true });
    assert.deepEqual(switches({ NODE_ENV, SUPPLIER_WATCH_COMMANDS: "false" }), { schedulerEnabled: true, commandsEnabled: false });
  });
});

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

describe("the GraphQL limits in config/plugins.js", () => {
  const { bodyParserConfig, parseOptions, validationRules } = pluginsConfig({ env: fakeEnv({ JWT_SECRET: "x" }) })
    .graphql.config.apolloServer;

  test("a document has at most 4400 tokens and passes the cost rule", () => {
    assert.deepEqual(parseOptions, { maxTokens: 4400 });
    assert.equal(validationRules.length, 1);
  });

  test("a body is at most 256 KB of JSON and a larger one is answered as too large", () => {
    assert.equal(bodyParserConfig.jsonLimit, "256kb");
    assert.throws(
      () => bodyParserConfig.onerror(Object.assign(new Error("too large"), { status: 413 })),
      { name: "PayloadTooLargeError" },
    );
    const malformed = Object.assign(new Error("invalid JSON"), { status: 400 });
    assert.throws(() => bodyParserConfig.onerror(malformed), malformed);
  });
});

describe("config/database.js and config/middlewares.js", () => {
  test("keeps no idle Postgres connection unless asked to", () => {
    const config = databaseConfig({ env: fakeEnv({ DATABASE_CLIENT: "postgres" }) });
    assert.equal(config.connection.pool.min, 0);
    const pinned = databaseConfig({ env: fakeEnv({ DATABASE_CLIENT: "postgres", DATABASE_POOL_MIN: "2" }) });
    assert.equal(pinned.connection.pool.min, 2);
  });

  test("a request waits 10 seconds for a connection unless told otherwise", () => {
    const timeout = (values) => databaseConfig({ env: fakeEnv(values) }).connection.acquireConnectionTimeout;
    assert.equal(timeout({ DATABASE_CLIENT: "postgres" }), 10_000);
    assert.equal(timeout({ DATABASE_CLIENT: "postgres", DATABASE_CONNECTION_TIMEOUT: "2500" }), 2500);
    for (const empty of ["", "  "]) {
      assert.equal(timeout({ DATABASE_CLIENT: "postgres", DATABASE_CONNECTION_TIMEOUT: empty }), 10_000);
    }
  });

  describe("the statement timeout of a Postgres connection", () => {
    const open = (values, failure = null) => {
      const { pool } = databaseConfig({ env: fakeEnv({ DATABASE_CLIENT: "postgres", ...values }) }).connection;
      const statements = [];
      const connection = {
        query: (sql, done) => {
          statements.push(sql);
          done(failure);
        },
      };
      let answer;
      pool.afterCreate(connection, (...args) => {
        answer = args;
      });
      return { statements, answer, connection };
    };

    test("is a minute unless told otherwise", () => {
      const { statements, answer, connection } = open({});
      assert.deepEqual(statements, ["SET statement_timeout = 60000"]);
      assert.deepEqual(answer, [null, connection]);
      assert.deepEqual(open({ DATABASE_STATEMENT_TIMEOUT_MS: "1500" }).statements, ["SET statement_timeout = 1500"]);
      for (const empty of ["", "  "]) {
        assert.deepEqual(open({ DATABASE_STATEMENT_TIMEOUT_MS: empty }).statements, ["SET statement_timeout = 60000"]);
      }
    });

    test("can be as long as Postgres allows", () => {
      const longest = open({ DATABASE_STATEMENT_TIMEOUT_MS: "2147483647" });
      assert.deepEqual(longest.statements, ["SET statement_timeout = 2147483647"]);
    });

    test("that cannot be set fails the connection", () => {
      const failure = new Error("connection lost");
      const { answer, connection } = open({}, failure);
      assert.deepEqual(answer, [failure, connection]);
    });

    test("that is not a number of milliseconds stops the start", () => {
      for (const value of ["soon", "0", "-1", "1.5", "60s", "0; DROP TABLE orders", "2147483648"]) {
        assert.throws(() => open({ DATABASE_STATEMENT_TIMEOUT_MS: value }), /DATABASE_STATEMENT_TIMEOUT_MS/, value);
      }
    });

    test("belongs to Postgres only", () => {
      const poolOf = (client) => databaseConfig({ env: fakeEnv({ DATABASE_CLIENT: client }) }).connection.pool;
      assert.equal(poolOf("sqlite"), undefined);
      assert.deepEqual(poolOf("mysql"), { min: 2, max: 10 });
      assert.deepEqual(poolOf("mysql2"), { min: 2, max: 10 });
    });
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
