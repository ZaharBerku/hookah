"use strict";

const { env } = require("@strapi/utils");
const knex = require("knex");
const databaseConfig = require("../config/database");
const portalConfig = require("../config/order-portal");
const { scanOrders } = require("../src/customer-account/order-index");

async function main(args) {
  const { connection } = databaseConfig({ env });
  const config = portalConfig({ env });
  const page = args.find((arg) => /^--page-size=\d+$/.test(arg));
  const pageSize = page ? Number(page.split("=")[1]) : 50;
  const mode = args.filter((arg) => arg !== page);
  if (mode.length > 1 || ![undefined, "--apply", "--dry-run"].includes(mode[0]) || pageSize < 1 || pageSize > 500 ||
    connection.client !== "postgres" || config.indexSecret.length < 32 ||
    config.indexSecret === env("CUSTOMER_ACCOUNT_SECRET")) throw new Error("Invalid settings");
  const db = knex({ ...connection, searchPath: [connection.connection.schema] });
  try {
    const apply = mode[0] === "--apply";
    const summary = await scanOrders(db, config, { apply, pageSize });
    console.log(JSON.stringify({ apply, ...summary }));
  } finally {
    await db.destroy();
  }
}

main(process.argv.slice(2)).catch(() => {
  console.error("Order index unavailable. Check the database, index key and --dry-run or --apply options.");
  process.exitCode = 1;
});
