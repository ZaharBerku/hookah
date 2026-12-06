"use strict";

const { createHash } = require("node:crypto");
const { errors } = require("@strapi/utils");
const { checkCatalogWrite, ASSIGNMENT_FIELD } = require("./assignment-permissions");
const { lockDocumentRows } = require("../api/product/utils/stock");
const { lockSet, validateAssignment, productVersions } = require("./document-middleware");
const { PRODUCT, SET } = require("./rules");
const { editorReader, requireId, groupPopulate, groupIdentity } = require("./editor-read");

function requireRecord(row) {
  if (!row) throw new errors.NotFoundError();
  return row;
}

const version = (rows) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        rows.map((row) => [row.id, row.updatedAt, row.compatibilitySetRef]).sort(([a], [b]) => a - b)
      )
    )
    .digest("hex");

async function editorContext(strapi, ctx) {
  const args = (ctx.method === "GET" ? ctx.query : ctx.request.body) ?? {};
  const locale = args.locale ?? (await strapi.localization.getDefaultLocale());
  if (!["uk", "ru"].includes(locale)) throw new errors.ValidationError("Choose a catalog locale.");
  const products = await editorReader(strapi, ctx.state, PRODUCT);
  const sets = await editorReader(strapi, ctx.state, SET);
  return { args, locale, products, sets };
}

async function details({ args, locale, products, sets }) {
  const isSet = args.kind === "sets";
  const reader = isSet ? sets : products;
  const row = await reader.one(args.id, locale, isSet ? { items: { fields: ["targetDocumentId"] } } : {});
  if (!row) return null;
  const [card] = await reader.cards([row], locale);
  if (isSet && sets.can(row, "items.targetDocumentId")) {
    const parts = await Promise.all(
      row.items.map((i) => i.targetDocumentId && products.one(i.targetDocumentId, locale))
    );
    card.parts = await products.cards(parts.filter(Boolean), locale);
  }
  return card;
}

async function usage({ args, products, sets }) {
  const set = requireRecord(await sets.one(args.id));
  const owners = new Map();
  for (const locale of ["uk", "ru"]) {
    const rows = await products.rows({ compatibilitySetRef: set.documentId }, { locale, status: "published" });
    for (const row of rows) {
      if (products.can(row, ASSIGNMENT_FIELD) && products.can(row, "name") && !owners.has(row.documentId)) {
        owners.set(row.documentId, { documentId: row.documentId, name: row.name, locale });
      }
    }
  }
  return [...owners.values()];
}

async function candidates({ args, locale, products }) {
  const source = requireRecord(await products.one(args.source, locale, groupPopulate));
  const group =
    !args.q && source.productOdId && groupIdentity(source) && products.can(source, "productOdId") && source;
  if (!args.q) {
    if (!group) return { results: [], next: null };
    const members = await products.rows(
      { productOdId: group.productOdId },
      {
        locale,
        populate: { ...groupPopulate, category: { fields: ["name"] } },
      }
    );
    const ambiguous = members.some(
      (row) => products.can(row, "productOdId") && groupIdentity(row) !== groupIdentity(source)
    );
    if (ambiguous) return { results: [], next: null };
  }
  return products.search({ q: args.q, locale, after: args.after, group, exclude: source.documentId });
}

async function assignment(strapi, ctx, apply) {
  const { args, products, sets, locale } = await editorContext(strapi, ctx);
  const source = requireId(args.source);
  const ref = requireId(args.set);
  if (!Array.isArray(args.rows) || !args.rows.length || args.rows.length > 50)
    throw new errors.ValidationError("Select between one and fifty variants.");
  const selected = new Map(args.rows.map((row) => [requireId(row?.documentId), row]));
  if (selected.has(source) || selected.size !== args.rows.length)
    throw new errors.ValidationError("Invalid selection.");
  return strapi.db.transaction(async ({ trx }) => {
    for (const id of [source, ...selected.keys()].sort()) await lockDocumentRows(strapi, trx, id);
    await lockSet(strapi, trx, ref);
    requireRecord(await products.one(source, locale));
    requireRecord(await sets.one(ref));
    const setVersions = await strapi.db
      .query(SET)
      .findMany({ where: { documentId: ref }, select: ["id", "updatedAt"] });
    const result = [];
    for (const [id, request] of selected) {
      const row = requireRecord(await products.one(id, locale));
      if (!products.can(row, ASSIGNMENT_FIELD)) throw new errors.ForbiddenError();
      const data = { compatibilitySetRef: ref };
      await checkCatalogWrite(strapi, ctx.state, { documentId: id, locale, data });
      const versions = await productVersions(strapi, id);
      const drafts = versions.filter((v) => !v.publishedAt);
      const token = version([...drafts, ...setVersions]);
      const same = drafts.every((draft) => draft.compatibilitySetRef === ref);
      const overwrite =
        !same && drafts.some((draft) => draft.compatibilitySetRef && draft.compatibilitySetRef !== ref);
      if (apply && !same && (request.version !== token || (overwrite && request.overwrite !== true))) {
        const label =
          products.can(row, "odId") && row.odId != null ? row.name + " (#" + row.odId + ")" : row.name;
        ctx.throw(409, "Review the current assignment for " + label);
      }
      await validateAssignment(strapi, trx, ref, versions);
      if (apply && !same) {
        await strapi
          .documents(PRODUCT)
          .update({ documentId: id, locale, data: { ...data, updatedBy: ctx.state.user.id } });
      }
      const current = row.compatibilitySetRef && (await sets.one(row.compatibilitySetRef));
      result.push({
        documentId: id,
        name: row.name,
        sku: products.can(row, "odId") ? row.odId : null,
        current: current?.name,
        assigned: Boolean(row.compatibilitySetRef),
        overwrite,
        same,
        version: token,
      });
    }
    return result;
  });
}

function registerEditorRoutes(strapi) {
  const read = (fn) => async (ctx) => {
    ctx.body = { data: await fn(await editorContext(strapi, ctx)) };
  };
  const routes = [
    [
      "GET",
      "/search",
      read(({ args, locale, products, sets }) =>
        (args.kind === "sets" ? sets : products).search({ q: args.q, after: args.after, locale })
      ),
    ],
    ["GET", "/selected", read(details)],
    ["GET", "/usage", read(usage)],
    ["GET", "/variants", read(candidates)],
    ...["preview", "apply"].map((action) => [
      "POST",
      "/" + action,
      async (ctx) => {
        ctx.body = { data: await assignment(strapi, ctx, action === "apply") };
      },
    ]),
  ];
  strapi.server.routes({
    type: "admin",
    prefix: "/compatibility",
    routes: routes.map(([method, path, handler]) => ({
      method,
      path,
      handler,
      config: { policies: ["admin::isAuthenticatedAdmin"] },
    })),
  });
}

module.exports = { registerEditorRoutes };
