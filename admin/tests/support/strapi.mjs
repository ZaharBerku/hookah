import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

export const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const TEST_PG_URL = process.env.STRAPI_TEST_PG_URL;
export const SKIP_REASON = TEST_PG_URL
  ? false
  : "set STRAPI_TEST_PG_URL (a Postgres server URL) to boot Strapi in tests";

const LOCALES = ["uk", "ru"];

const secret = () => randomBytes(16).toString("base64");

const withDatabase = (url, database) => {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
};

async function adminQuery(sql) {
  const { Client } = require("pg");
  const client = new Client({ connectionString: TEST_PG_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/**
 * Boots this app's Strapi on a fresh Postgres database named after the test file.
 * One boot per test file; call `stop()` in `after()`.
 */
export async function startStrapi({ name, listen = false, env = {} }) {
  const database = `strapi_test_${name}_${process.pid}_${Date.now()}`
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_");
  await adminQuery(`create database "${database}"`);

  Object.assign(process.env, {
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: "0",
    DATABASE_CLIENT: "postgres",
    DATABASE_URL: withDatabase(TEST_PG_URL, database),
    DATABASE_SSL: "false",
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
    BROWSER: "false",
    ...env,
  });

  const { createStrapi } = require("@strapi/strapi");
  const strapi = createStrapi({ appDir: APP_DIR, distDir: APP_DIR });
  strapi.log.level = process.env.STRAPI_TEST_LOG_LEVEL || "error";
  await strapi.load();

  const localeService = strapi.plugin("i18n").service("locales");
  for (const code of LOCALES) {
    if (!(await localeService.findByCode(code))) {
      await localeService.create({ code, name: code });
    }
  }

  let url;
  if (listen) {
    strapi.server.mount();
    await new Promise((done) => strapi.server.httpServer.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${strapi.server.httpServer.address().port}`;
  }

  const stop = async () => {
    await strapi.destroy();
    await adminQuery(`drop database if exists "${database}" with (force)`);
  };

  return { strapi, url, stop };
}

/** Creates a super admin and returns a fetch helper for the admin API. */
export async function adminClient(strapi, url) {
  const email = `admin-${Date.now()}@example.com`;
  const password = "Test-password-1";
  const superAdminRole = await strapi.service("admin::role").getSuperAdmin();
  await strapi.service("admin::user").create({
    email,
    firstname: "Test",
    lastname: "Admin",
    password,
    isActive: true,
    roles: [superAdminRole.id],
  });
  const login = await fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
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
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
}
