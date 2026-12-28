"use strict";

// A released savepoint and even a Strapi commit hook can precede a rejected outer COMMIT.
const afterOrderCommit = ({ trx, onCommit }, work) => {
  while (trx.parentTransaction) trx = trx.parentTransaction;
  onCommit(() => trx.executionPromise.then(() => work(), () => {}));
};

module.exports = { afterOrderCommit };
