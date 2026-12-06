"use strict";

const { createHash } = require("node:crypto");
const { ASSIGNMENT_FIELD } = require("./assignment-permissions");
const { lockSet } = require("./set-locks");
const { editorReader, requireId } = require("./editor-read");
const { PRODUCT, SET } = require("./rules");

async function ownerSnapshots(products, setNames) {
  const ownersBySet = new Map([...setNames.keys()].map((id) => [id, new Map()]));
  if (!ownersBySet.size) return [];
  const filters = { [ASSIGNMENT_FIELD]: { $in: [...ownersBySet.keys()] } };
  for (const locale of ["uk", "ru"]) {
    const rows = await products.rows(filters, { locale, status: "published" });
    for (const row of rows) {
      if (!products.can(row, ASSIGNMENT_FIELD) || !products.can(row, "name")) continue;
      const owners = ownersBySet.get(row[ASSIGNMENT_FIELD]);
      if (!owners.has(row.documentId)) {
        owners.set(row.documentId, { documentId: row.documentId, name: row.name, locale });
      }
    }
  }
  return [...ownersBySet].map(([documentId, owners]) => ({
    documentId,
    name: setNames.get(documentId),
    owners: [...owners.values()],
    version: createHash("sha256").update([...owners.keys()].sort().join(",")).digest("hex"),
  }));
}

function installOwnerReview(handlers) {
  for (const action of ["publish", "bulkPublish"]) {
    const publish = handlers[action];
    handlers[action] = async function (ctx) {
      if (ctx.params.model !== SET) return publish.call(this, ctx);
      const body = ctx.request.body;
      const versions = body?.compatibilityOwnerVersions;
      if (body) delete body.compatibilityOwnerVersions;
      const ids = action === "publish" ? [ctx.params.id].filter(Boolean) : body?.documentIds;
      if (!Array.isArray(ids) || !ids.length) return publish.call(this, ctx);
      return strapi.db.transaction(async ({ trx }) => {
        for (const id of [...new Set(ids)].sort()) await lockSet(strapi, trx, requireId(id));
        const sets = await editorReader(strapi, ctx.state, SET);
        const products = await editorReader(strapi, ctx.state, PRODUCT);
        const snapshots = await ownerSnapshots(products, await sets.readableNames(ids));
        const changed = snapshots.some(({ documentId, version, owners }) =>
          versions?.[documentId] === undefined ? owners.length > 0 : versions[documentId] !== version
        );
        if (changed) {
          ctx.status = 409;
          ctx.body = {
            data: null,
            error: {
              status: 409,
              name: "ConflictError",
              message: "Review the affected published products before publishing.",
              details: { code: "COMPATIBILITY_OWNERS_CHANGED", snapshots },
            },
          };
          return;
        }
        return publish.call(this, ctx);
      });
    };
  }
}

module.exports = { installOwnerReview, ownerSnapshots };
