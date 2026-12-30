"use strict";

const { contentTypes, errors } = require("@strapi/utils");
const { ORDER_UID } = require("../../api/order/utils/order-domain");
const { hasOrder, internalFields } = require("./order-output");

const read = "plugin::content-manager.explorer.read";
const metadata = new Set(["id", "documentId", "createdAt", "updatedAt", "publishedAt"]);
const authorFields = new Set(["id", "firstname", "lastname", "username", "email", "isActive"]);
const deny = () => { throw new errors.ForbiddenError(); };

function queryFields(ability, model) {
  const schema = strapi.getModel(model);
  const rules = ability.rulesFor(read, model);
  const visible = contentTypes.getVisibleAttributes(schema);
  // A conditional grant for one row cannot authorize a predicate over the entire list.
  const fields = visible.filter((key) => {
    if (model === ORDER_UID && internalFields.has(key)) return false;
    const attribute = schema.attributes[key];
    if (attribute.private || attribute.pluginOptions?.["content-manager"]?.visible === false) return false;
    const applicable = rules.filter((rule) => !rule.fields || rule.fields.includes(key));
    return applicable.some((rule) => !rule.inverted && !rule.conditions) && !applicable.some((rule) => rule.inverted);
  });
  if (ability.can("admin::users.read")) fields.push("createdBy", "updatedBy");
  return new Set([...metadata, ...fields]);
}

function search(query, schema, fields) {
  const value = query._q;
  delete query._q;
  if (!value) return;
  if (typeof value !== "string") deny();
  const conditions = [];
  const numeric = Number.isFinite(Number(value));
  for (const key of fields) {
    const attribute = schema.attributes[key];
    if (!attribute || attribute.searchable === false) continue;
    if (["string", "text", "enumeration", "uid", "email"].includes(attribute.type) ||
      (numeric && ["integer", "biginteger", "decimal", "float"].includes(attribute.type))) {
      conditions.push({ [key]: { $containsi: value } });
    }
  }
  if (/^\d+$/.test(value)) conditions.push({ id: { $containsi: value } });
  const clause = conditions.length ? { $or: conditions } : { id: { $eq: -1 } };
  query.filters = query.filters ? { $and: [query.filters, clause] } : clause;
}

function scopeQuery(ctx, model, query) {
  if (!hasOrder(model) || !query || typeof query !== "object") return;
  const cache = new Map();
  const fields = (uid) => {
    if (!cache.has(uid)) cache.set(uid, queryFields(ctx.state.userAbility, uid));
    return cache.get(uid);
  };
  const resolvePath = (uid, path) => {
    for (const key of path.split(".")) {
      if (!uid || (hasOrder(uid) && !fields(uid).has(key))) return false;
      if (uid === "admin::user" && !authorFields.has(key)) return false;
      uid = strapi.getModel(uid)?.attributes[key]?.target;
    }
    return uid;
  };
  const checkPath = (uid, path) => {
    const target = resolvePath(uid, path);
    if (target === false) deny();
    return target;
  };
  function checkFilters(uid, value) {
    if (!uid || value == null) return;
    if (Array.isArray(value)) return value.forEach((part) => checkFilters(uid, part));
    if (typeof value !== "object") return;
    for (const [key, nested] of Object.entries(value)) {
      const next = key.startsWith("$") ? uid : checkPath(uid, key);
      if (next) checkFilters(next, nested);
    }
  }
  function allowedSort(uid, value) {
    if (typeof value === "string") {
      return value.split(",").filter((part) => resolvePath(uid, part.split(":")[0].trim()) !== false).join(",");
    }
    if (Array.isArray(value)) {
      const parts = value.map((part) => allowedSort(uid, part)).filter(Boolean);
      return parts.length ? parts : undefined;
    }
    const entries = [];
    for (const [key, nested] of Object.entries(value ?? {})) {
      const target = resolvePath(uid, key);
      if (target === false) continue;
      const sort = target ? allowedSort(target, nested) : nested;
      if (sort) entries.push([key, sort]);
    }
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  function visit(uid, params) {
    if (!uid || !params || typeof params !== "object") return;
    if (params.where || params.orderBy || params.search) deny();
    checkFilters(uid, params.filters);
    if (params.sort) {
      const sort = allowedSort(uid, params.sort);
      if (sort) params.sort = sort;
      else delete params.sort;
    }
    if (hasOrder(uid) && params._q !== undefined) search(params, strapi.getModel(uid), fields(uid));
    if (params.populate && typeof params.populate === "object") {
      for (const [key, child] of Object.entries(params.populate)) {
        if (typeof child === "object") visit(checkPath(uid, key), child);
      }
    }
  }
  visit(model, query);
}

function installOrderQuery(plugin) {
  const collection = plugin.controllers["collection-types"];
  for (const [name, handle] of Object.entries(collection)) {
    if (typeof handle !== "function") continue;
    collection[name] = async function (ctx) {
      scopeQuery(ctx, ctx.params.model, ctx.request.query);
      return handle.call(this, ctx);
    };
  }
  const relations = plugin.controllers.relations;
  const extract = relations.extractAndValidateRequestInfo;
  relations.extractAndValidateRequestInfo = async function (ctx, id) {
    const info = await extract.call(this, ctx, id);
    const target = info.target.schema.uid;
    if (hasOrder(target)) {
      const fields = queryFields(ctx.state.userAbility, target);
      if (!fields.has(info.mainField)) info.mainField = "documentId";
      info.fieldsToSelect = info.fieldsToSelect.filter((field) => fields.has(field));
      scopeQuery(ctx, target, ctx.request.query);
    }
    return info;
  };
}

module.exports = { installOrderQuery };
