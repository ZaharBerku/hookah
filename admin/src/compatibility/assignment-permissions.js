"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT } = require("./rules");

const ASSIGNMENT_FIELD = "compatibilitySetRef";

function assignmentChecker(strapi, userAbility) {
  return strapi
    .plugin("content-manager")
    .service("permission-checker")
    .create({ userAbility, model: PRODUCT });
}

async function checkAssignmentPermissions(strapi, context, { documentId, locale, data }) {
  const ref = data[ASSIGNMENT_FIELD];
  const checker = assignmentChecker(strapi, context.userAbility);
  const manager = strapi.plugin("content-manager");
  let drafts = [];
  if (documentId) {
    const query = await checker.sanitizedQuery.update({});
    const populate = await manager.service("populate-builder")(PRODUCT).populateFromQuery(query).build();
    drafts = await manager
      .service("document-manager")
      .findLocales(documentId, PRODUCT, { isPublished: false, populate });
  }
  const requested = locale ?? (await strapi.localization.getDefaultLocale());
  const target = drafts.find((draft) => draft.locale === requested);
  const locales = new Set(["uk", "ru", requested, ...drafts.map((draft) => draft.locale)]);
  for (const code of locales) {
    const draft = drafts.find((entry) => entry.locale === code);
    // An absent sibling is not created by an edit to the requested, existing locale.
    const subject = draft ?? (target && { ...target, locale: code });
    const allowed = subject
      ? checker.can.update(subject, ASSIGNMENT_FIELD)
      : checker.can.create({ locale: code, createdBy: context.user }, ASSIGNMENT_FIELD);
    if (!allowed) throw new errors.ForbiddenError();
    const sanitize = subject ? checker.sanitizeUpdateInput(subject) : checker.sanitizeCreateInput;
    const sanitized = await sanitize({ [ASSIGNMENT_FIELD]: ref });
    if (sanitized[ASSIGNMENT_FIELD] !== ref) throw new errors.ForbiddenError();
  }
}

module.exports = { ASSIGNMENT_FIELD, assignmentChecker, checkAssignmentPermissions };
