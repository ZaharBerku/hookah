"use strict";

const SET_LOCK_KEY = 815_200_402;

async function lockSet(strapi, trx, ref) {
  if (strapi.db.dialect.client === "postgres") {
    await trx.raw("select pg_advisory_xact_lock(?, hashtext(?))", [SET_LOCK_KEY, ref]);
  }
}

async function lockPublicationOwnerSets(strapi, trx, action, params, before) {
  if (params.status !== "published" && !["publish", "unpublish", "delete"].includes(action)) return;
  const refs = before.map((row) => row.compatibilitySetRef);
  refs.push(params.data?.compatibilitySetRef);
  for (const ref of [...new Set(refs.filter(Boolean))].sort()) await lockSet(strapi, trx, ref);
}

module.exports = { SET_LOCK_KEY, lockSet, lockPublicationOwnerSets };
