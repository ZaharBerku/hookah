"use strict";

// Read-only cutover gate: exits 1 when the Public or Authenticated role of the
// users-permissions plugin can do more than the storefront needs, or when sign-ups are open.

const { env } = require("@strapi/utils");
const knex = require("knex");
const databaseConfig = require("../config/database");

const ALLOWED = {
  public: ["plugin::i18n.locales.listLocales"],
  authenticated: [],
};
const ADVANCED_KEY = "plugin_users-permissions_advanced";
const LINK_TABLES = ["up_permissions_role_lnk", "up_permissions_role_links"];

const describeTarget = ({ connectionString, host, port, database, schema } = {}) => {
  if (connectionString) {
    const url = new URL(connectionString);
    host = url.hostname;
    port = url.port || port;
    database = decodeURIComponent(url.pathname.slice(1)) || database;
  }
  return `${host}:${port}/${database} (schema ${schema || "public"})`;
};

const parseJson = (value) => {
  if (value === null || value === undefined) return null;
  try {
    return typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    return null;
  }
};

const checkRoles = async (hasTable, table) => {
  let linkTable;
  for (const name of LINK_TABLES) {
    if (!linkTable && (await hasTable(name))) linkTable = name;
  }
  if (!linkTable) {
    return [`no role link table found (looked for ${LINK_TABLES.join(", ")})`];
  }
  const roles = await table("up_roles").whereIn("type", Object.keys(ALLOWED)).select("id", "type");
  const problems = [];
  for (const type of Object.keys(ALLOWED)) {
    if (!roles.some((role) => role.type === type)) {
      problems.push(`role "${type}" not found`);
    }
  }
  const granted = await table("up_roles as r")
    .join(`${linkTable} as l`, "l.role_id", "r.id")
    .join("up_permissions as p", "p.id", "l.permission_id")
    .whereIn("r.type", Object.keys(ALLOWED))
    .orderBy(["r.type", "p.action"])
    .select({ type: "r.type", action: "p.action" });
  console.log(`  ${granted.length} permission(s) held`);
  for (const { type, action } of granted) {
    if (!ALLOWED[type].includes(action)) {
      problems.push(`role "${type}" holds ${action}`);
    }
  }
  return problems;
};

const checkSignUp = async (table) => {
  const row = await table("strapi_core_store_settings").where("key", ADVANCED_KEY).first("value");
  const advanced = parseJson(row?.value);
  if (!advanced) {
    return [`${ADVANCED_KEY} is missing or unreadable, so sign-ups cannot be proven closed`];
  }
  console.log(`  allow_register: ${advanced.allow_register}`);
  return advanced.allow_register === false ? [] : ["sign-ups are enabled (allow_register is not false)"];
};

const main = async () => {
  const { connection } = databaseConfig({ env });
  if (connection.client !== "postgres") {
    throw new Error(`Only Postgres is supported, got ${connection.client}`);
  }
  const schema = connection.connection?.schema;
  const db = knex(connection);
  console.log(`database: ${describeTarget(connection.connection)}`);
  try {
    const problems = await db.transaction(
      async (trx) => {
        const table = (name) => (schema ? trx.withSchema(schema).from(name) : trx.from(name));
        console.log("permissions of the public and authenticated roles:");
        const hasTable = (name) => (schema ? trx.schema.withSchema(schema) : trx.schema).hasTable(name);
        const roleProblems = await checkRoles(hasTable, table);
        console.log("users-permissions advanced settings:");
        return [...roleProblems, ...(await checkSignUp(table))];
      },
      { readOnly: true }
    );
    if (problems.length > 0) {
      console.error(`FAIL: ${problems.length} problem(s)`);
      for (const problem of problems) console.error(`  - ${problem}`);
      process.exitCode = 1;
      return;
    }
    console.log("PASS: public can only list locales, authenticated has no permissions, sign-ups are closed");
  } finally {
    await db.destroy();
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
