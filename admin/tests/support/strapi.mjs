import { mkdtempSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

export const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const TEST_PG_URL = process.env.STRAPI_TEST_PG_URL;
export const dialect = TEST_PG_URL ? "postgres" : "sqlite";
export const SKIP_REASON = TEST_PG_URL
  ? false
  : "set STRAPI_TEST_PG_URL (a Postgres server URL) to boot Strapi in tests";

const LOCALES = ["uk", "ru"];
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const DATABASE_KEYS = [
  "DATABASE_URL",
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_NAME",
  "DATABASE_USERNAME",
  "DATABASE_PASSWORD",
  "DATABASE_SSL",
  "DATABASE_SCHEMA",
  "DATABASE_FILENAME",
];

/** Throws unless the URL points at a Postgres server on this machine (TCP loopback or a unix socket). */
export function assertLocalPostgres(url, env = process.env) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("STRAPI_TEST_PG_URL must be a postgres:// URL of a local server");
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error(`STRAPI_TEST_PG_URL must use postgres://, got ${parsed.protocol}`);
  }
  const host =
    parsed.searchParams.get("host") ||
    decodeURIComponent(parsed.hostname).replace(/^\[|\]$/g, "") ||
    env.PGHOST ||
    "localhost";
  if (!host.startsWith("/") && !LOCAL_HOSTS.has(host.toLowerCase())) {
    throw new Error(
      `Refusing to run tests against Postgres on "${host}": only localhost, 127.0.0.1, ::1 or a unix socket are allowed`
    );
  }
  return host;
}

const secret = () => randomBytes(16).toString("base64");

const withDatabase = (url, database) => {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
};

async function adminQuery(serverUrl, sql) {
  assertLocalPostgres(serverUrl);
  const { Client } = require("pg");
  const client = new Client({ connectionString: serverUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

const createPostgresDatabase = async (serverUrl, database, databaseUrl) => {
  assertLocalPostgres(databaseUrl);
  await adminQuery(serverUrl, `create database "${database}"`);
  return {
    env: {
      DATABASE_CLIENT: "postgres",
      DATABASE_URL: databaseUrl,
      DATABASE_SSL: "false",
      DATABASE_SCHEMA: "public",
    },
    drop: () => adminQuery(serverUrl, `drop database if exists "${database}" with (force)`),
  };
};

const createSqliteDatabase = (database) => {
  const directory = mkdtempSync(join(tmpdir(), `${database}-`));
  return {
    env: {
      DATABASE_CLIENT: "sqlite",
      DATABASE_FILENAME: relative(APP_DIR, join(directory, "data.db")),
    },
    drop: async () => rmSync(directory, { recursive: true, force: true }),
  };
};

/**
 * Boots this app's Strapi on a fresh database named after the test file: Postgres when a
 * server URL is given (local servers only), SQLite otherwise. One boot per test file; call
 * `stop()` in `after()`. `env` cannot change the database except for a local DATABASE_URL.
 */
export async function startStrapi({ name = "app", listen = false, seedLocalesBeforeBootstrap = false, env = {}, serverUrl = TEST_PG_URL } = {}) {
  const database = `strapi_test_${name}_${process.pid}_${Date.now()}`.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const { DATABASE_URL: databaseUrlOverride, ...appEnv } = env;
  for (const key of DATABASE_KEYS) delete appEnv[key];
  let created;
  if (serverUrl) {
    assertLocalPostgres(serverUrl);
    const databaseUrl = databaseUrlOverride ?? withDatabase(serverUrl, database);
    created = await createPostgresDatabase(serverUrl, database, databaseUrl);
  } else {
    created = createSqliteDatabase(database);
  }

  const previousPassSecret = process.env.ADMIN_PASS_SECRET;
  const restorePassSecret = () => {
    if (previousPassSecret === undefined) delete process.env.ADMIN_PASS_SECRET;
    else process.env.ADMIN_PASS_SECRET = previousPassSecret;
  };
  for (const key of DATABASE_KEYS) process.env[key] = "";
  Object.assign(process.env, {
    ENV_PATH: "/dev/null",
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: "0",
    APP_KEYS: `${secret()},${secret()}`,
    API_TOKEN_SALT: secret(),
    ADMIN_JWT_SECRET: secret(),
    TRANSFER_TOKEN_SALT: secret(),
    JWT_SECRET: secret(),
    ENCRYPTION_KEY: secret(),
    AWS_REGION: "us-east-1",
    AWS_BUCKET: "test-bucket",
    STRAPI_TELEMETRY_DISABLED: "true",
    STRAPI_PLUGIN_I18N_INIT_LOCALE_CODE: LOCALES[0],
    MCP_ENABLED: "false",
    BROWSER: "false",
    ADMIN_PASS_SECRET: "",
    ...appEnv,
    ...created.env,
  });

  const { createStrapi } = require("@strapi/strapi");
  const strapi = createStrapi({ appDir: APP_DIR, distDir: APP_DIR });
  strapi.log.level = process.env.STRAPI_TEST_LOG_LEVEL || "error";
  let url;
  try {
    const seedLocales = async () => {
      const locales = strapi.plugin("i18n").service("locales");
      await locales.initDefaultLocale();
      for (const code of LOCALES) {
        if (!(await locales.findByCode(code))) await locales.create({ code, name: code });
      }
    };
    if (seedLocalesBeforeBootstrap) {
      await strapi.register();
      strapi.hook("strapi::content-types.afterSync").register(seedLocales);
      await strapi.bootstrap();
      strapi.isLoaded = true;
    } else {
      await strapi.load();
      await seedLocales();
    }
    if (listen) {
      strapi.server.mount();
      await new Promise((done) => strapi.server.httpServer.listen(0, "127.0.0.1", done));
      url = `http://127.0.0.1:${strapi.server.httpServer.address().port}`;
    }
  } catch (error) {
    restorePassSecret();
    await strapi.destroy().catch(() => {});
    await created.drop();
    throw error;
  }

  const stop = async () => {
    restorePassSecret();
    try {
      await strapi.destroy();
    } finally {
      await created.drop();
    }
  };

  return { strapi, dialect: serverUrl ? "postgres" : "sqlite", url, stop };
}

/** Creates a super admin and returns a fetch helper for the admin API; `pass` is the admin pass to send, if it is on. */
export async function adminClient(strapi, url, { role, pass } = {}) {
  const passHeaders = pass ? { "x-admin-pass": pass } : {};
  const email = `admin-${Date.now()}-${randomBytes(4).toString("hex")}@example.com`;
  const password = "Test-password-1";
  const roleId = role ?? (await strapi.service("admin::role").getSuperAdmin()).id;
  await strapi.service("admin::user").create({
    email,
    firstname: "Test",
    lastname: "Admin",
    password,
    isActive: true,
    roles: [roleId],
  });
  const login = await fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json", ...passHeaders },
    body: JSON.stringify({ email, password }),
  });
  const { data } = await login.json();
  const token = data.token;

  return async (method, path, body) => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...passHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
}

/** An image row with a provider Strapi does not know, so deleting it never reaches a storage provider. */
export const createTestImage = (strapi, name = "test.png") =>
  strapi.db.query("plugin::upload.file").create({
    data: {
      name,
      hash: `test_${randomBytes(8).toString("hex")}`,
      ext: ".png",
      mime: "image/png",
      size: 0.1,
      url: `/uploads/${name}`,
      provider: "test-none",
    },
  });
