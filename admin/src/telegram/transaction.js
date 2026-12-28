"use strict";

/**
 * Runs `change` in a transaction of its own and resolves only when the database confirmed the COMMIT: knex resolves
 * a refused one too, and only `executionPromise` rejects. `isSaved` tells whether the change is there after all when
 * the answer to the COMMIT was lost.
 */
const runTransaction = async (strapi, change, { isSaved = async () => false } = {}) => {
  let transaction;
  let value;
  try {
    await strapi.db.transaction(async ({ trx } = {}) => {
      transaction = trx;
      value = await change(trx);
      return value;
    });
    await transaction?.executionPromise;
  } catch (error) {
    if (!(await isSaved().catch(() => false))) throw error;
  }
  return value;
};

/**
 * Runs `work` once the outermost COMMIT is confirmed. A commit hook alone is not enough: Strapi runs it after a
 * refused COMMIT too.
 */
const afterCommit = ({ trx, onCommit }, work) => {
  let outermost = trx;
  while (outermost.parentTransaction) outermost = outermost.parentTransaction;
  onCommit(() => outermost.executionPromise.then(() => work(), () => {}));
};

module.exports = { afterCommit, runTransaction };
