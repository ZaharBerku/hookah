"use strict";

const { AccountError, LIMIT } = require("./types");
const { fingerprint } = require("./email");

const WINDOW = 15 * 60_000;

async function count(strapi, lane, key, max) {
  const window = Math.floor(Date.now() / WINDOW);
  const bucket = fingerprint(strapi, "limit", lane, key, window);
  const db = strapi.db.connection;
  const table = strapi.db.metadata.get(LIMIT).tableName;
  const [result] = await db(table)
    .insert({ bucket, hits: 1, expires_at: (window + 1) * WINDOW })
    .onConflict("bucket")
    .merge({ hits: db.raw("??.hits + 1", [table]) })
    .where(table + ".hits", "<", max)
    .returning("hits");
  if (!result) throw new AccountError(429, "RATE_LIMITED");
}

const limitIp = (strapi, lane, ip) => count(strapi, lane + ":ip", ip, lane === "mail" ? 30 : 60);
const limitAddress = (strapi, lane, email) => count(strapi, lane + ":address", email, lane === "mail" ? 6 : 10);
const limitOrderReadIp = (strapi, ip) => count(strapi, "portalQuery:aggregate", ip, 1200);
const limitOrderReader = (strapi, kind, session) => count(strapi, "portalQuery:" + kind, session, 120);

async function lockEmail(trx, email) {
  if (trx.client.dialect === "postgresql") {
    await trx.raw("select pg_advisory_xact_lock(?, hashtext(?))", [815_200_519, email]);
  }
}

module.exports = { limitAddress, limitIp, limitOrderReadIp, limitOrderReader, lockEmail };
