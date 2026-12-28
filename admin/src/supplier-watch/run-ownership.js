"use strict";

const { randomUUID } = require("node:crypto");
const { runTransaction } = require("../telegram/transaction");
const { SUPPLIER_UID } = require("./content-types");

class RunLostError extends Error {
  constructor() {
    super("another process took this supplier's run over");
    this.name = "RunLostError";
    this.code = "run-lost";
  }
}

/** One run's hold on its supplier: the row carries the run's token until another run or a reset replaces it. */
const createRunOwnership = (strapi, supplier) => {
  const token = randomUUID();
  let lost = false;

  const assertHeld = () => {
    if (lost) throw new RunLostError();
  };

  /** Requires the token and keeps the row locked until `trx` ends, so no takeover falls in the middle of a write. */
  const hold = async (trx) => {
    const { tableName, attributes } = strapi.db.metadata.get(SUPPLIER_UID);
    const row = strapi.db.getConnection(tableName).transacting(trx).where({ id: supplier.id, [attributes.runOwner.columnName]: token });
    if (strapi.db.dialect.client === "postgres") row.forShare();
    lost = !(await row.first("id"));
    assertHeld();
  };

  return {
    token,
    assertHeld,
    hold,
    /** Runs database changes in one transaction with the check that the run still holds its supplier. */
    write: (change) =>
      runTransaction(strapi, async (trx) => {
        await hold(trx);
        return change(trx);
      }),
    /** Changes the supplier row itself. Resolves false when the run does not hold it any more. */
    update: async (data) => {
      const { count } = await strapi.db.query(SUPPLIER_UID).updateMany({ where: { id: supplier.id, runOwner: token }, data });
      lost = count !== 1;
      return !lost;
    },
  };
};

module.exports = { RunLostError, createRunOwnership };
