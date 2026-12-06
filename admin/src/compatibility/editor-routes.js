"use strict";

const { createHash } = require("node:crypto");
const { errors } = require("@strapi/utils");
const { checkCatalogWrite, ASSIGNMENT_FIELD } = require("./assignment-permissions");
const { lockDocumentRows } = require("../api/product/utils/stock");
const { lockSet, validateAssignment, productVersions } = require("./document-middleware");
const { PRODUCT, SET } = require("./rules");
const { PAGE, editorReader, requireId, groupPopulate, groupIdentity } = require("./editor-read");
const { ownerSnapshots } = require("./owner-review");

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

async function editorContext(strapi, ctx, { allowCompanion = false } = {}) {
  const args = (ctx.method === "GET" ? ctx.query : ctx.request.body) ?? {};
  const companion = allowCompanion && args.context === "companion";
  const locale = args.locale ?? (await strapi.localization.getDefaultLocale());
  if (!["uk", "ru"].includes(locale)) throw new errors.ValidationError("Choose a catalog locale.");
  const products = await editorReader(strapi, ctx.state, PRODUCT, { companion });
  const sets = await editorReader(strapi, ctx.state, SET);
  return { args, locale, products, sets };
}

function lookupLocales({ args, locale }) {
  return args.locale ? [locale] : [locale, locale === "uk" ? "ru" : "uk"];
}

async function search(context) {
  const { args, products, sets } = context;
  const query = { q: args.q, after: args.after };
  if (args.kind === "sets") return sets.search(query);
  const pages = await Promise.all(lookupLocales(context).map((locale) => products.search({ ...query, locale })));
  const unique = new Map();
  for (const { results } of pages) {
    for (const row of results) if (!unique.has(row.documentId)) unique.set(row.documentId, row);
  }
  const ids = [...unique.keys()].sort();
  return {
    results: await products.withRouteIssues(ids.slice(0, PAGE).map((id) => unique.get(id))),
    next: ids.length > PAGE || pages.some((page) => page.next) ? ids[PAGE - 1] : null,
  };
}

async function details(context) {
  const { args, products, sets } = context;
  async function part(id) {
    for (const locale of lookupLocales(context)) {
      const row = await products.one(id, locale);
      if (row) return (await products.cards([row], locale))[0];
    }
    return null;
  }
  if (args.kind !== "sets") {
    const card = await part(args.id);
    return card ? (await products.withRouteIssues([card]))[0] : null;
  }
  const row = await sets.one(args.id, undefined, { items: { fields: ["targetDocumentId"] } });
  if (!row) return null;
  const [card] = await sets.cards([row]);
  if (sets.can(row, "items.targetDocumentId")) {
    const parts = await Promise.all(row.items.map((i) => i.targetDocumentId && part(i.targetDocumentId)));
    card.parts = parts.filter(Boolean);
  }
  return card;
}

async function usage({ args, products, sets }) {
  const set = requireRecord(await sets.one(args.id));
  const [snapshot] = await ownerSnapshots(products, new Map([[set.documentId, set.name]]));
  return snapshot.owners;
}

async function reviewUsage({ args, products, sets }) {
  if (!Array.isArray(args.documentIds)) throw new errors.ValidationError("Select the sets to review.");
  return ownerSnapshots(products, await sets.readableNames(args.documentIds.map(requireId)));
}

async function candidates({ args, locale, products, sets }) {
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
  return products.search({ q: args.q, locale, after: args.after, group, sets, exclude: source.documentId });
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
    const entries = [];
    const changes = [];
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
      entries.push(row);
      changes.push({ overwrite, same, version: token });
    }
    const cards = await products.cards(entries, locale, sets);
    return cards.map((card, index) => ({ ...card, ...changes[index] }));
  });
}

function registerEditorRoutes(strapi) {
  const read = (fn, options) => async (ctx) => {
    ctx.body = { data: await fn(await editorContext(strapi, ctx, options)) };
  };
  const routes = [
    ["GET", "/search", read(search, { allowCompanion: true })],
    ["GET", "/selected", read(details, { allowCompanion: true })],
    ["GET", "/usage", read(usage)],
    ["POST", "/usage", read(reviewUsage)],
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
