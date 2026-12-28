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
export const takeOver = async (strapi, { id, documentId, adapter }) => {
  await strapi.db.query(SUPPLIER_UID).update({ where: { id }, data: { runLeaseUntil: new Date(Date.now() - 1000) } });
  let end;
  let run;
  await new Promise((resolve, reject) => {
    const task = () => {
      resolve();
      return new Promise((done) => (end = () => done({ status: "ok" })));
    };
    run = otherProcess().withSupplierLock({ strapi, supplier: { id, documentId, adapter } }, task);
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
