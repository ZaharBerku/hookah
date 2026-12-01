import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const appDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const PG_URL = process.env.STRAPI_TEST_PG_URL;
export const dialect = PG_URL ? "postgres" : "sqlite";

const TEST_SECRETS = {
  APP_KEYS: "test-app-key-a,test-app-key-b",
  API_TOKEN_SALT: "test-api-token-salt",
  ADMIN_JWT_SECRET: "test-admin-jwt-secret",
  TRANSFER_TOKEN_SALT: "test-transfer-token-salt",
  JWT_SECRET: "test-jwt-secret",
  ENCRYPTION_KEY: "test-encryption-key-0123456789abcdef",
  AWS_REGION: "us-east-1",
  AWS_BUCKET: "test-bucket",
};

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

const withAdminClient = async (work) => {
  const { Client } = require("pg");
  const client = new Client({ connectionString: PG_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

const createDatabase = async (name) => {
  if (dialect === "sqlite") {
    const directory = mkdtempSync(join(tmpdir(), `${name}-`));
    return {
      env: {
        DATABASE_CLIENT: "sqlite",
        DATABASE_FILENAME: relative(appDir, join(directory, "data.db")),
      },
      drop: async () => rmSync(directory, { recursive: true, force: true }),
    };
  }
  const url = new URL(PG_URL);
  await withAdminClient((client) => client.query(`create database "${name}"`));
  return {
    env: {
      DATABASE_CLIENT: "postgres",
      DATABASE_URL: "",
      DATABASE_HOST: url.hostname,
      DATABASE_PORT: url.port || "5432",
      DATABASE_NAME: name,
      DATABASE_USERNAME: decodeURIComponent(url.username),
      DATABASE_PASSWORD: decodeURIComponent(url.password),
      DATABASE_SSL: "false",
      DATABASE_SCHEMA: "public",
    },
    drop: () =>
      withAdminClient((client) =>
        client.query(`drop database if exists "${name}" with (force)`)
      ),
  };
};

export const startStrapi = async ({ env = {} } = {}) => {
  const name = `strapi_test_${process.pid}_${Date.now()}`;
  const database = await createDatabase(name);
  for (const key of DATABASE_KEYS) process.env[key] = "";
  Object.assign(process.env, {
    ENV_PATH: "/dev/null",
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: "0",
    STRAPI_TELEMETRY_DISABLED: "true",
    MCP_ENABLED: "false",
    ...TEST_SECRETS,
    ...database.env,
    ...env,
  });
  const { createStrapi } = require("@strapi/strapi");
  const strapi = createStrapi({ appDir, distDir: appDir });
  strapi.log.level = process.env.STRAPI_TEST_LOG_LEVEL || "error";
  try {
    await strapi.load();
    await new Promise((resolve) =>
      strapi.server.listen(0, "127.0.0.1", resolve)
    );
  } catch (error) {
    await strapi.destroy().catch(() => {});
    await database.drop();
    throw error;
  }
  const { port } = strapi.server.httpServer.address();
  return {
    strapi,
    dialect,
    url: `http://127.0.0.1:${port}`,
    stop: async () => {
      try {
        await strapi.destroy();
      } finally {
        await database.drop();
      }
    },
  };
};
