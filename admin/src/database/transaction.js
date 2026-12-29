"use strict";

// Knex can resolve a refused COMMIT. Check the execution promise and recover a lost acknowledgement via isSaved.
const runTransaction = async (strapi, change, { isSaved = async () => false } = {}) => {
  let transaction;
  let value;
  try {
    await strapi.db.transaction(async ({ trx, onCommit } = {}) => {
      transaction = trx;
      value = await change(trx, onCommit);
      return value;
    });
    await transaction?.executionPromise;
  } catch (error) {
    if (!(await isSaved().catch(() => false))) throw error;
  }
  return value;
};

// Strapi can run commit hooks even when the database refused the outer COMMIT.
const afterCommit = ({ trx, onCommit }, work) => {
  let outermost = trx;
  while (outermost.parentTransaction) outermost = outermost.parentTransaction;
  onCommit(() => outermost.executionPromise.then(() => work(), () => {}));
};

// Keep the caller's outer transaction, including its commit and rollback hooks.
const withTransaction = (strapi, work) => strapi.db.inTransaction()
  ? strapi.db.savepoint(() => strapi.db.transaction(({ trx, onCommit }) => work(trx, onCommit)))
  : runTransaction(strapi, work);

module.exports = { afterCommit, runTransaction, withTransaction };
