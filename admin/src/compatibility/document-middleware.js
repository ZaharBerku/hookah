"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT, SET, MAX_ITEMS, eligibleProduct, eligiblePair } = require("./rules");

const writes = new Set(["create", "update", "clone", "publish", "discardDraft"]);
const productFields = {
  select: ["documentId", "odId", "compatibilitySetRef", "publishedAt"],
  populate: { category: { select: ["name"] } },
};

function invalid(path, message) {
  throw new errors.ValidationError(message, { errors: [{ path, message, name: "ValidationError" }] });
}

async function validateSet(strapi, set, owners) {
  const items = set.items ?? [];
  if ((set.publishedAt && !items.length) || items.length > MAX_ITEMS) {
    invalid(["items"], "Choose one to four parts before publishing.");
  }
  const ids = items.map((item) => item.targetDocumentId).filter(Boolean);
  const targets = ids.length
    ? await strapi.db.query(PRODUCT).findMany({
        where: { documentId: { $in: ids } },
        ...productFields,
      })
    : [];
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    for (const field of ["fitUk", "fitRu", "verificationNote"]) {
      if (set.publishedAt && !item[field]?.trim())
        invalid(["items", index, field], "Provide a fit and verification note.");
      if (field !== "verificationNote" && item[field]?.length > 100)
        invalid(["items", index, field], "Use at most 100 characters.");
    }
    if (!item.targetDocumentId && !set.publishedAt) continue;
    const path = ["items", index, "targetDocumentId"];
    const versions = targets.filter((target) => target.documentId === item.targetDocumentId);
    if (!versions.length || !versions.every(eligibleProduct))
      invalid(path, "Choose an existing technical product.");
    if (owners.some((owner) => versions.some((target) => !eligiblePair(owner, target)))) {
      invalid(path, "This part cannot be assigned to one of the source products.");
    }
    const key = versions[0].odId ?? item.targetDocumentId;
    if (seen.has(key)) invalid(path, "Choose each SKU only once.");
    seen.add(key);
  }
}

// A set edit and a simultaneous owner assignment must validate against each other's committed state.
async function lockSet(strapi, trx, ref) {
  if (strapi.db.dialect.client === "postgres") {
    await trx.raw("select pg_advisory_xact_lock(815200402, hashtext(?))", [ref]);
  }
}

async function validateAssignment(strapi, trx, ref, owners) {
  await lockSet(strapi, trx, ref);
  if (!owners.every(eligibleProduct))
    invalid(["compatibilitySetRef"], "Choose a technical source product.");
  const sets = await strapi.db.query(SET).findMany({ where: { documentId: ref }, populate: ["items"] });
  if (!sets.length) invalid(["compatibilitySetRef"], "Choose an existing compatibility set.");
  for (const set of sets) await validateSet(strapi, set, owners);
}

const compatibilityMiddleware =
  (strapi) =>
  async ({ uid, action, params }, next) => {
    if ((uid !== PRODUCT && uid !== SET) || !writes.has(action)) return next();
    if (uid === PRODUCT && params.data?.compatibilitySetRef === "")
      params.data.compatibilitySetRef = null;
    const run = () =>
      strapi.db.transaction(async ({ trx }) => {
        const result = await next();
        const documentId = result?.documentId ?? result?.entries?.[0]?.documentId;
        if (!documentId) return result;
        if (uid === SET) {
          await lockSet(strapi, trx, documentId);
          const owners = await strapi.db.query(PRODUCT).findMany({
            where: { compatibilitySetRef: documentId },
            ...productFields,
          });
          const set = await strapi.db.query(SET).findOne({
            where: {
              documentId,
              publishedAt:
                params.status === "published" || action === "publish" ? { $notNull: true } : null,
            },
            populate: ["items"],
          });
          if (set) await validateSet(strapi, set, owners);
        } else {
          // A combined update can write a draft and inherit different shared fields on first publish.
          const statusFilter =
            params.status === "published"
              ? {}
              : {
                  publishedAt: action === "publish" ? { $notNull: true } : null,
                };
          const owners = await strapi.db.query(PRODUCT).findMany({
            where: { documentId, compatibilitySetRef: { $notNull: true }, ...statusFilter },
            ...productFields,
          });
          for (const ref of [...new Set(owners.map((owner) => owner.compatibilitySetRef))].sort()) {
            await validateAssignment(
              strapi,
              trx,
              ref,
              owners.filter((owner) => owner.compatibilitySetRef === ref)
            );
          }
        }
        return result;
      });
    return strapi.db.inTransaction() ? strapi.db.savepoint(run) : run();
  };

module.exports = { compatibilityMiddleware };
