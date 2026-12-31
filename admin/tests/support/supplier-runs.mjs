import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { SUPPLIER_UID } = require("../../src/supplier-watch/content-types.js");

/** The lock code as another process has it: the same database, nothing shared in memory. */
export const otherProcess = () => {
  const path = require.resolve("../../src/supplier-watch/crawl.js");
  const own = require.cache[path];
  delete require.cache[path];
  try {
    return require(path);
  } finally {
    require.cache[path] = own;
  }
};

/** Ends the lease of the run in progress and lets another process start its own. Resolves with what ends that run. */
export const takeOver = async (strapi, { id, documentId, adapter }, { startedAt } = {}) => {
  await strapi.db.query(SUPPLIER_UID).update({ where: { id }, data: { runLeaseUntil: new Date(Date.now() - 1000) } });
  let end;
  let run;
  await new Promise((resolve, reject) => {
    const task = () => {
      resolve();
      return new Promise((done) => (end = () => done({ status: "ok" })));
    };
    run = otherProcess().withSupplierLock({ strapi, supplier: { id, documentId, adapter }, ...(startedAt ? { startedAt } : {}) }, task);
    run.then(({ locked }) => locked || reject(new Error("the lock was not free")), reject);
  });
  return async () => {
    end();
    await run;
  };
};

/** Runs `act` and calls `then` once, right after the first COMMIT that makes `reached` true. */
export const afterCommit = async (strapi, reached, then, act) => {
  const { transaction } = strapi.db;
  let called = false;
  strapi.db.transaction = async (...args) => {
    const outer = Boolean(args[0]) && !strapi.db.inTransaction();
    const value = await transaction.apply(strapi.db, args);
    if (outer && !called && (await reached())) {
      called = true;
      await then();
    }
    return value;
  };
  try {
    return await act();
  } finally {
    strapi.db.transaction = transaction;
  }
};

/** While `act` runs, Postgres accepts every statement of a transaction and refuses the COMMIT if a row matches. */
export const refusingCommits = async (strapi, { table, when }, act) => {
  const knex = strapi.db.connection;
  await knex.raw(`create function refuse_commit() returns trigger language plpgsql as
    $$ begin raise exception 'refused at commit'; end $$`);
  await knex.raw(`create constraint trigger refuse_commit after insert or update on ${table}
    deferrable initially deferred for each row when (${when}) execute function refuse_commit()`);
  try {
    return await act();
  } finally {
    await knex.raw(`drop trigger refuse_commit on ${table}`);
    await knex.raw("drop function refuse_commit()");
  }
};
