"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT, SET } = require("./rules");
const { editorReader } = require("./editor-read");
const {
  ASSIGNMENT_FIELD,
  assignmentChecker,
  catalogDrafts,
  checkCatalogWrite,
} = require("./assignment-permissions");

async function checkProductAction(strapi, state, { action, params }, before) {
  const field = ASSIGNMENT_FIELD;
  const data = params.data ?? {};
  const locale = params.locale ?? (await strapi.localization.getDefaultLocale());
  const drafts = before.filter((row) => !row.publishedAt);
  const live = before.filter((row) => row.publishedAt);
  const pendingPublication = drafts.find(
    (draft) =>
      (locale === "*" || draft.locale === locale) &&
      live.some((row) => row.locale === draft.locale && row[field] !== draft[field])
  );
  const creating = action === "create" || action === "clone";
  if (
    data[field] !== undefined &&
    (creating ? data[field] : !drafts.length || drafts.some((row) => row[field] !== data[field]))
  ) {
    await checkCatalogWrite(strapi, state, {
      documentId: creating ? undefined : params.documentId,
      locale,
      data: { [field]: data[field] },
    });
    if (data[field]) {
      const sets = await editorReader(strapi, state, SET);
      if (!(await sets.one(data[field])))
        throw new errors.ValidationError("Choose an available compatibility set.");
    }
  }
  if (action === "publish" && pendingPublication) {
    const checker = assignmentChecker(strapi, state.userAbility);
    const subjects = await catalogDrafts(strapi, params.documentId, checker, "publish");
    if (subjects.some((row) => !checker.can.publish(row))) throw new errors.ForbiddenError();
    await checkCatalogWrite(strapi, state, {
      documentId: params.documentId,
      locale: pendingPublication.locale,
      data: { [field]: pendingPublication[field] },
    });
  }
}

async function checkPartAccess(strapi, state, parts) {
  if (!parts.length) return;
  const reader = await editorReader(strapi, state, PRODUCT);
  for (const id of new Set(parts.map((item) => item.targetDocumentId).filter(Boolean))) {
    if (!(await reader.one(id, "uk")) && !(await reader.one(id, "ru"))) {
      throw new errors.ValidationError("Choose an available technical product.");
    }
  }
}

module.exports = { checkProductAction, checkPartAccess };
