"use strict";

const { isEqual } = require("lodash");
const { errors } = require("@strapi/utils");
const { PRODUCT } = require("./rules");

const ASSIGNMENT_FIELD = "compatibilitySetRef";

function assignmentChecker(strapi, userAbility) {
  return strapi
    .plugin("content-manager")
    .service("permission-checker")
    .create({ userAbility, model: PRODUCT });
}

async function catalogDrafts(strapi, documentId, checker, action) {
  const manager = strapi.plugin("content-manager");
  const query = await checker.sanitizedQuery[action]({});
  const populate = await manager.service("populate-builder")(PRODUCT).populateFromQuery(query).build();
  return manager
    .service("document-manager")
    .findLocales(documentId, PRODUCT, { isPublished: false, populate });
}

async function checkCatalogWrite(strapi, context, { documentId, locale, data }, { changesAssignment } = {}) {
  const checker = assignmentChecker(strapi, context.userAbility);
  const drafts = documentId ? await catalogDrafts(strapi, documentId, checker, "update") : [];
  if (documentId && !drafts.length) throw new errors.NotFoundError();
  const requested = locale ?? (await strapi.localization.getDefaultLocale());
  const target = drafts.find((draft) => draft.locale === requested);
  const action = target ? "update" : "create";
  const subject = target ?? { locale: requested, createdBy: context.user };
  if (!checker.can[action](subject)) throw new errors.ForbiddenError();
  const permissions = strapi.service("admin::permission").createPermissionsManager({
    ability: context.userAbility,
    model: PRODUCT,
    action: "plugin::content-manager.explorer." + action,
  });
  const sanitized = await permissions.sanitizeInput(data, { subject: permissions.toSubject(subject) });
  if (!isEqual(sanitized, data)) throw new errors.ForbiddenError();

  const ref = data[ASSIGNMENT_FIELD] || null;
  const changesShared = changesAssignment ??
    (drafts.length ? drafts.some(row => row[ASSIGNMENT_FIELD] !== ref) : Boolean(ref));
  if (Object.hasOwn(data, ASSIGNMENT_FIELD) && changesShared) {
    const locales = new Set(["uk", "ru", requested, ...drafts.map((draft) => draft.locale)]);
    for (const code of locales) {
      const draft = drafts.find((entry) => entry.locale === code);
      const existing = draft ?? (target && { ...target, locale: code });
      const allowed = existing
        ? checker.can.update(existing, ASSIGNMENT_FIELD)
        : checker.can.create({ locale: code, createdBy: context.user }, ASSIGNMENT_FIELD);
      if (!allowed) throw new errors.ForbiddenError();
    }
  }
  return { checker, requested };
}

module.exports = { ASSIGNMENT_FIELD, assignmentChecker, checkCatalogWrite, catalogDrafts };
