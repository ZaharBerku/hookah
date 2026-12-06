"use strict";

const { PRODUCT, SET } = require("./rules");
const { lockDocumentRows } = require("../api/product/utils/stock");
const { lockSet } = require("./set-locks");
const { conflict } = require("./editor-version");

function matchesReview(drafts, expected, documentCount) {
  if (!Array.isArray(expected) || expected.length !== drafts.length) return false;
  if (new Set(drafts.map(row => row.documentId)).size !== documentCount) return false;
  const key = row => JSON.stringify([row?.documentId, row?.locale ?? null]);
  const versions = new Map(expected.map(row => [key(row), row?.updatedAt]));
  return drafts.every(row => versions.get(key(row)) === new Date(row.updatedAt).toISOString());
}

function installBulkVersionCheck(plugin) {
  const original = plugin.services["document-manager"];
  plugin.services["document-manager"] = (...args) => {
    const manager = original(...args);
    const publish = manager.publishMany;
    manager.publishMany = async function (model, ids, locale) {
      const ctx = strapi.requestContext.get();
      const expected = ctx?.state.compatibilityBulkVersions;
      if (expected === undefined || (model !== PRODUCT && model !== SET)) return publish.call(this, model, ids, locale);
      return strapi.db.transaction(async ({ trx }) => {
        const lock = model === PRODUCT ? lockDocumentRows : lockSet;
        const documents = [...new Set(ids)].sort();
        for (const documentId of documents) await lock(strapi, trx, documentId);
        const where = { documentId: { $in: documents }, publishedAt: null };
        if (model === PRODUCT && locale !== "*") {
          where.locale = { $in: [].concat(locale ?? await strapi.localization.getDefaultLocale()) };
        }
        const drafts = await strapi.db.query(model).findMany({ where, select: ["documentId", "locale", "updatedAt"] });
        if (!matchesReview(drafts, expected, documents.length)) conflict(ctx);
        return publish.call(this, model, ids, locale);
      });
    };
    return manager;
  };
}

module.exports = { installBulkVersionCheck };
