"use strict";

const { errors } = require("@strapi/utils");
const { refreshStorefrontCoalesced } = require("../storefront/refresh");
const { COMPANIONS, MAX_COMPANIONS, LIST_TITLE, kindTypeSlug, kindLabel, accessoryTypeNames } = require("./kind");

const writes = new Set(["create", "update", "publish", "unpublish", "delete", "discardDraft"]);

function invalid(path, message) {
  throw new errors.ValidationError(message, { errors: [{ path, message, name: "ValidationError" }] });
}

const accessoryType = (strapi, slug) =>
  strapi.db.query("api::type.type").count({
    where: {
      slugType: slug,
      $or: [{ categories: { name: "accessory" } }, { products: { category: { name: "accessory" } } }],
    },
  });

async function validateRules(strapi, rules) {
  const kinds = new Set();
  for (const [index, rule] of rules.entries()) {
    const slug = kindTypeSlug(rule.kind);
    if (slug === null)
      invalid(["rules", index, "kind"], "Use hookah-full, hookah-shaft, tobacco, coal or accessory:<type slug>.");
    if (kinds.has(rule.kind)) invalid(["rules", index, "kind"], "Use each kind only once.");
    kinds.add(rule.kind);
    if (slug && !(await accessoryType(strapi, slug)))
      invalid(["rules", index, "kind"], `No accessory type has the slug "${slug}".`);
    if ((rule.products ?? []).length > MAX_COMPANIONS)
      invalid(["rules", index, "products"], `Choose at most ${MAX_COMPANIONS} products.`);
  }
}

async function writeTitles(strapi, row) {
  const typeNames = await accessoryTypeNames(strapi);
  for (const rule of row.rules ?? []) {
    const title = kindLabel(rule.kind, typeNames);
    if (rule.title !== title)
      await strapi.db.query("companion.rule").update({ where: { id: rule.id }, data: { title } });
  }
  if (row.title !== LIST_TITLE)
    await strapi.db.query(COMPANIONS).update({ where: { id: row.id }, data: { title: LIST_TITLE } });
}

const companionMiddleware = (strapi) => async (context, next) => {
  const { uid, action } = context;
  if (uid !== COMPANIONS || !writes.has(action)) return next();
  return strapi.db.transaction(async ({ onCommit }) => {
    const refresh = () =>
      onCommit(() => refreshStorefrontCoalesced(strapi, { reason: "a companion list change" }));
    const removing = action === "unpublish" || action === "delete";
    const live = removing && await strapi.db.query(COMPANIONS).findOne({
      where: { publishedAt: { $notNull: true } },
      select: ["id"],
    });
    const result = await next();
    if (removing) {
      if (live) refresh();
      return result;
    }
    const entries = result?.entries ?? (result ? [result] : []);
    let published = false;
    for (const entry of entries) {
      const row = await strapi.db.query(COMPANIONS).findOne({
        where: { id: entry.id },
        populate: { rules: { populate: { products: true } } },
      });
      if (!row) continue;
      await validateRules(strapi, row.rules ?? []);
      await writeTitles(strapi, row);
      if (row.publishedAt) published = true;
    }
    if (published && action !== "discardDraft") refresh();
    return result;
  });
};

module.exports = { companionMiddleware };
