import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const pluginsConfig = require("../config/plugins.js");
const serverConfig = require("../config/server.js");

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

  test("passes JWT_SECRET through and has no fallback secret", () => {
    const withSecret = pluginsConfig({
      env: fakeEnv({ NODE_ENV: "production", JWT_SECRET: "from-env" }),
    });
    assert.equal(withSecret["users-permissions"].config.jwtSecret, "from-env");

    const withoutSecret = pluginsConfig({ env: fakeEnv({ NODE_ENV: "development" }) });
    assert.equal(withoutSecret["users-permissions"].config.jwtSecret, undefined);
  });

  test("caps GraphQL page size at 250", () => {
    const config = pluginsConfig({ env: fakeEnv({ JWT_SECRET: "x" }) });
    assert.equal(config.graphql.config.maxLimit, 250);
  });
});

describe("config/server.js", () => {
  test("trusts the proxy by default and allows turning it off", () => {
    assert.equal(serverConfig({ env: fakeEnv({}) }).proxy.koa, true);
    assert.equal(serverConfig({ env: fakeEnv({ IS_PROXIED: "false" }) }).proxy.koa, false);
  });
});
