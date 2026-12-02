"use strict";

const { errors } = require("@strapi/utils");
const { lockDocumentRows, isBusyError } = require("../utils/stock");
const { keyCandidates } = require("../utils/group-key");
const { registerMcpTool } = require("../../../storefront/mcp-tool");

const TOOL_NAME = "set_product_tobacco";
const PRODUCT_UID = "api::product.product";
const TOBACCO_UID = "api::tobacco.tobacco";
const WEIGHT_UID = "api::weight.weight";
const COMPONENT = "products.tobacco";
const UPDATE = "plugin::content-manager.explorer.update";
const PUBLISH = "plugin::content-manager.explorer.publish";
// Same advisory lock and counter as the product document middleware.
const LOCK_KEY = 815_200_401;
const COUNTER = { type: "api", name: "product", key: "last-productOdId" };
const COMPARED_AWAY = new Set([
  "id",
  "documentId",
  "createdAt",
  "updatedAt",
  "publishedAt",
  "createdBy",
  "updatedBy",
  "locale",
  "localizations",
  "productOdId",
  "product",
]);
const PROTECTED = ["odId", "compositeId", "slug", "numberOf", "stockBase", "likes", "price"];
const LOCK_TIMEOUT = "3s";
const BUSY_MESSAGE =
  "Busy: the product or a product of its group is being changed by an order or another save. Nothing was written; try again in a moment.";

class Refusal extends Error {}

const versionKey = (row) => `${row.locale}/${row.publishedAt ? "published" : "draft"}`;

const stableJson = (value) => {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
};

const deepPopulate = (strapi, attributes) => {
  const populate = {};
  for (const [name, attribute] of Object.entries(attributes)) {
    if (COMPARED_AWAY.has(name) && name !== "product") {
      continue;
    }
    if (attribute.type === "relation" || attribute.type === "media") {
      populate[name] = true;
    } else if (attribute.type === "component") {
      const nested = deepPopulate(strapi, strapi.components[attribute.component].attributes);
      populate[name] = Object.keys(nested).length > 0 ? { populate: nested } : true;
    } else if (attribute.type === "dynamiczone") {
      populate[name] = {
        on: Object.fromEntries(
          attribute.components.map((uid) => {
            const nested = deepPopulate(strapi, strapi.components[uid].attributes);
            return [uid, Object.keys(nested).length > 0 ? { populate: nested } : true];
          })
        ),
      };
    }
  }
  return populate;
};

const normalizeValue = (strapi, attribute, value) => {
  switch (attribute.type) {
    case "relation": {
      const ref = (entry) => (entry?.documentId ? (entry.locale ? `${entry.documentId}@${entry.locale}` : entry.documentId) : null);
      return Array.isArray(value) ? value.map(ref) : ref(value);
    }
    case "media":
      return Array.isArray(value) ? value.map((file) => file?.id ?? null) : value?.id ?? null;
    case "component": {
      const attributes = strapi.components[attribute.component].attributes;
      return Array.isArray(value)
        ? value.map((entry) => normalize(strapi, attributes, entry))
        : value
          ? normalize(strapi, attributes, value)
          : null;
    }
    case "dynamiczone":
      return (value ?? []).map((entry) => ({
        __component: entry.__component,
        ...normalize(strapi, strapi.components[entry.__component]?.attributes ?? {}, entry),
      }));
    case "decimal":
    case "float":
    case "integer":
    case "biginteger":
      return value === null || value === undefined ? null : String(Number(value));
    default:
      return value ?? null;
  }
};

const normalize = (strapi, attributes, entry) =>
  Object.fromEntries(
    Object.entries(attributes)
      .filter(([name]) => name !== "id")
      .map(([name, attribute]) => [name, normalizeValue(strapi, attribute, entry?.[name])])
  );

/** Fields whose content differs between the draft and the published version, besides the ones this tool writes. */
const pendingFields = (strapi, draft, published) => {
  const attributes = Object.fromEntries(
    Object.entries(strapi.contentType(PRODUCT_UID).attributes).filter(([name]) => !COMPARED_AWAY.has(name))
  );
  const a = normalize(strapi, attributes, draft);
  const b = normalize(strapi, attributes, published);
  return Object.keys(attributes).filter((name) => stableJson(a[name]) !== stableJson(b[name]));
};

const versionOf = (strapi, documentId, locale, status) =>
  strapi.documents(PRODUCT_UID).findOne({
    documentId,
    locale,
    status,
    populate: deepPopulate(strapi, strapi.contentType(PRODUCT_UID).attributes),
  });

const stateOf = (version) => {
  const component = version?.product?.[0];
  return {
    tobacco: component?.tobacco?.documentId ?? null,
    weightDocumentId: component?.weight?.documentId ?? null,
    weight: component?.weight?.size ?? null,
    productOdId: version?.productOdId ?? null,
  };
};

const isTobaccoOnly = (version) => version?.product?.length === 1 && version.product[0].__component === COMPONENT;

const productRows = (strapi, documentId) =>
  strapi.db.query(PRODUCT_UID).findMany({
    where: { documentId },
    orderBy: [{ locale: "asc" }, { id: "asc" }],
    populate: {
      product: { on: { [COMPONENT]: { populate: { tobacco: { select: ["documentId"] }, weight: { select: ["documentId"] } } } } },
    },
  });

const plan = async (strapi, { productDocumentId, tobaccoDocumentId, weightDocumentId }) => {
  const drafts = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["locale"],
    where: { documentId: productDocumentId, publishedAt: null },
    orderBy: { locale: "asc" },
  });
  if (drafts.length === 0) {
    throw new Refusal(`Product ${productDocumentId} not found.`);
  }
  const locales = [];
  for (const { locale } of drafts) {
    const draft = await versionOf(strapi, productDocumentId, locale, "draft");
    const published = await versionOf(strapi, productDocumentId, locale, "published");
    if (!isTobaccoOnly(draft) || (published && !isTobaccoOnly(published))) {
      throw new Refusal(`Product ${productDocumentId} (${locale}) is not a tobacco product with exactly one tobacco component.`);
    }
    if (published) {
      const pending = pendingFields(strapi, draft, published);
      if (pending.length > 0 || new Date(draft.updatedAt).getTime() > new Date(published.updatedAt).getTime()) {
        throw new Refusal(
          `Product ${productDocumentId} (${locale}) has unpublished changes${pending.length ? ` (${pending.join(", ")})` : ""}. Publish or discard them in the admin first.`
        );
      }
    }
    const before = stateOf(draft);
    const weight = weightDocumentId ?? before.weightDocumentId;
    if (!weight) {
      throw new Refusal(`Product ${productDocumentId} (${locale}) has no weight; pass weightDocumentId.`);
    }
    if (!(await strapi.documents(TOBACCO_UID).findOne({ documentId: tobaccoDocumentId, locale, status: "published" }))) {
      throw new Refusal(`Tobacco ${tobaccoDocumentId} has no published ${locale} version.`);
    }
    if (!(await strapi.documents(WEIGHT_UID).findOne({ documentId: weight, status: "published" }))) {
      throw new Refusal(`Weight ${weight} has no published version.`);
    }
    const unchanged = [draft, published]
      .filter(Boolean)
      .every((version) => {
        const state = stateOf(version);
        return state.tobacco === tobaccoDocumentId && state.weightDocumentId === weight;
      });
    locales.push({ locale, published: Boolean(published), before, weight, unchanged });
  }
  return locales;
};

const tables = (strapi) => {
  const product = strapi.db.metadata.get(PRODUCT_UID);
  const zone = product.attributes.product.joinTable;
  const link = strapi.db.metadata.get(COMPONENT).attributes.tobacco.joinTable;
  const tobacco = strapi.db.metadata.get(TOBACCO_UID);
  return { product, zone, link, tobacco, column: (name) => product.attributes[name].columnName };
};

/** Product rows with exactly one dynamic zone component, a tobacco one, whose own tobacco is `tobaccoDocumentId`. */
const groupRows = async (strapi, trx, tobaccoDocumentId) => {
  const { product, zone, link, tobacco, column } = tables(strapi);
  const rows = await strapi.db
    .connection(`${product.tableName} as p`)
    .transacting(trx)
    .join(`${zone.name} as z`, `z.${zone.joinColumn.name}`, "p.id")
    .join(`${link.name} as l`, `l.${link.joinColumn.name}`, `z.${zone.morphColumn.idColumn.name}`)
    .join(`${tobacco.tableName} as t`, "t.id", `l.${link.inverseJoinColumn.name}`)
    .where("z.field", "product")
    .where(`z.${zone.morphColumn.typeColumn.name}`, COMPONENT)
    .where(`t.${tobacco.attributes.documentId.columnName}`, tobaccoDocumentId)
    .whereRaw("(select count(*) from ?? as z2 where z2.?? = p.id and z2.field = 'product') = 1", [
      zone.name,
      zone.joinColumn.name,
    ])
    .select({
      id: "p.id",
      documentId: `p.${column("documentId")}`,
      locale: `p.${column("locale")}`,
      key: `p.${column("productOdId")}`,
    });
  return rows.map((row) => ({ ...row, key: row.key === null ? null : Number(row.key) }));
};

const lockDocuments = async (strapi, trx, documentIds) => {
  const { product, column } = tables(strapi);
  const documents = await strapi.db
    .connection(product.tableName)
    .transacting(trx)
    .whereIn(column("documentId"), documentIds)
    .distinct({ documentId: column("documentId"), compositeId: column("compositeId") });
  const order = [...new Map(documents.map((row) => [row.documentId, row.compositeId ?? ""])).entries()].sort(
    ([a, x], [b, y]) => (x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0)
  );
  for (const [documentId] of order) {
    await lockDocumentRows(strapi, trx, documentId);
  }
};

const nextKey = async (strapi) => {
  const [latest] = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["productOdId"],
    where: { productOdId: { $notNull: true } },
    orderBy: { productOdId: "desc" },
    limit: 1,
  });
  const issued = Number(await strapi.store.get(COUNTER)) || 0;
  const next = Math.max(issued, Number(latest?.productOdId) || 0) + 1;
  await strapi.store.set({ ...COUNTER, value: next });
  return next;
};

/** Gives every row on the tobacco one key per locale; a key held by rows on anything else is never taken. */
const regroup = async (strapi, trx, tobaccoDocumentId) => {
  const { product, column } = tables(strapi);
  const rows = await groupRows(strapi, trx, tobaccoDocumentId);
  const result = new Map();
  for (const locale of [...new Set(rows.map((row) => row.locale))].sort()) {
    const members = rows.filter((row) => row.locale === locale);
    const candidates = keyCandidates(members.map((row) => row.key));
    const taken = new Set(
      candidates.length === 0
        ? []
        : (
            await strapi.db
              .connection(product.tableName)
              .transacting(trx)
              .where(column("locale"), locale)
              .whereIn(column("productOdId"), candidates)
              .whereNotIn(
                "id",
                members.map((row) => row.id)
              )
              .distinct({ key: column("productOdId") })
          ).map((row) => Number(row.key))
    );
    const key = candidates.find((candidate) => !taken.has(candidate)) ?? (await nextKey(strapi));
    const stale = members.filter((row) => row.key !== key);
    if (stale.length > 0) {
      await strapi.db.query(PRODUCT_UID).updateMany({
        where: { id: { $in: stale.map((row) => row.id) } },
        data: { productOdId: key },
      });
    }
    result.set(locale, { key, members, changed: [...new Set(stale.map((row) => row.documentId))] });
  }
  return result;
};

const verify = async (strapi, trx, args, locales, before, groups) => {
  const problems = [];
  const after = await productRows(strapi, args.productDocumentId);
  const expected = new Map(locales.map((entry) => [entry.locale, entry.weight]));
  const beforeByVersion = new Map(before.map((row) => [versionKey(row), row]));
  const afterVersions = after.map(versionKey).sort();
  if (stableJson(afterVersions) !== stableJson([...beforeByVersion.keys()].sort())) {
    problems.push(`versions changed: ${afterVersions.join(", ")}`);
  }
  for (const row of after) {
    const component = row.product?.[0];
    if (row.product?.length !== 1 || component?.tobacco?.documentId !== args.tobaccoDocumentId) {
      problems.push(`${versionKey(row)} does not point at tobacco ${args.tobaccoDocumentId}`);
    }
    if (component?.weight?.documentId !== expected.get(row.locale)) {
      problems.push(`${versionKey(row)} does not have weight ${expected.get(row.locale)}`);
    }
    const old = beforeByVersion.get(versionKey(row));
    for (const field of PROTECTED) {
      if (old && String(old[field] ?? "") !== String(row[field] ?? "")) {
        problems.push(`${versionKey(row)}: ${field} changed`);
      }
    }
  }
  const now = new Map((await groupRows(strapi, trx, args.tobaccoDocumentId)).map((row) => [row.id, row.key]));
  const { product, column } = tables(strapi);
  for (const [locale, { key, members }] of groups) {
    for (const member of members) {
      if (now.get(member.id) !== key) {
        problems.push(`row ${member.id} (${locale}) does not have group key ${key}`);
      }
    }
    const [{ total }] = await strapi.db
      .connection(product.tableName)
      .transacting(trx)
      .where(column("locale"), locale)
      .where(column("productOdId"), key)
      .whereNotIn(
        "id",
        members.map((member) => member.id)
      )
      .count({ total: "*" });
    if (Number(total) > 0) {
      problems.push(`${total} product row(s) outside the group hold key ${key} in ${locale}`);
    }
  }
  return problems;
};

const setProductTobacco = async (strapi, args, { canUpdate = false, canPublish = false } = {}) => {
  if (!canUpdate || !canPublish) {
    throw new Refusal("This tool needs both the update and the publish permission on products.");
  }
  return strapi.db.transaction(async ({ trx }) => {
    await strapi.db.connection.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`).transacting(trx);
    const current = await groupRows(strapi, trx, args.tobaccoDocumentId);
    await lockDocuments(strapi, trx, [args.productDocumentId, ...current.map((row) => row.documentId)]);
    const locales = await plan(strapi, args);
    const changes = locales.filter((entry) => !entry.unchanged);
    const before = await productRows(strapi, args.productDocumentId);
    const products = strapi.documents(PRODUCT_UID);
    for (const { locale, published, weight } of changes) {
      await products.update({
        documentId: args.productDocumentId,
        locale,
        data: { product: [{ __component: COMPONENT, tobacco: { documentId: args.tobaccoDocumentId, locale }, weight }] },
      });
      if (published) {
        await products.publish({ documentId: args.productDocumentId, locale });
      }
    }
    await strapi.db.connection.raw("select pg_advisory_xact_lock(?)", [LOCK_KEY]).transacting(trx);
    const groups = await regroup(strapi, trx, args.tobaccoDocumentId);
    const problems = await verify(strapi, trx, args, locales, before, groups);
    if (problems.length > 0) {
      throw new Refusal(`Nothing was changed: the result did not check out (${problems.join("; ")}).`);
    }
    const byLocale = new Map(locales.map((entry) => [entry.locale, entry]));
    const result = [];
    for (const locale of [...new Set([...byLocale.keys(), ...groups.keys()])].sort()) {
      const entry = byLocale.get(locale);
      const after = entry ? stateOf(await versionOf(strapi, args.productDocumentId, locale, "draft")) : null;
      const state = (value) => value && { tobacco: value.tobacco, weight: value.weight, productOdId: value.productOdId };
      result.push({
        locale,
        published: entry?.published ?? false,
        before: state(entry?.before ?? null),
        after: state(after),
        groupKey: groups.get(locale)?.key ?? null,
        otherProductsRekeyed: (groups.get(locale)?.changed ?? []).filter((id) => id !== args.productDocumentId),
      });
    }
    const relinked = changes.map((entry) => entry.locale);
    const changed =
      relinked.length > 0 ||
      result.some((entry) => entry.before?.productOdId !== entry.after?.productOdId || entry.otherProductsRekeyed.length > 0);
    return {
      ok: true,
      changed,
      message:
        relinked.length > 0
          ? `Product ${args.productDocumentId} now points at tobacco ${args.tobaccoDocumentId} in ${relinked.join(", ")}.`
          : changed
            ? `Product ${args.productDocumentId} already points at tobacco ${args.tobaccoDocumentId}; its group keys were repaired.`
            : `Product ${args.productDocumentId} already points at tobacco ${args.tobaccoDocumentId} with that weight; nothing changed.`,
      productDocumentId: args.productDocumentId,
      locales: result,
    };
  });
};

const buildTool = (z) => {
  const state = z
    .object({
      tobacco: z.string().nullable(),
      weight: z.number().nullable(),
      productOdId: z.number().nullable(),
    })
    .nullable();
  return {
    name: TOOL_NAME,
    title: "Set product tobacco",
    description:
      "Points a tobacco product at a tobacco entry (one flavour) and optionally a weight, in every locale of the product, publishes the locales that were published, and gives every product on that tobacco one productOdId per locale, so the storefront shows them as weights of one flavour. Refuses products with unpublished changes. For operators with full catalog rights: the token needs both the update and the publish permission on products. Returns, per locale, the tobacco documentId, weight in grams and productOdId before and after, and other products whose key changed.",
    auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
    resolveInputSchema: () =>
      z.object({
        productDocumentId: z.string().min(1).describe("documentId of the product (one weight of a flavour)."),
        tobaccoDocumentId: z.string().min(1).describe("documentId of the tobacco entry (the flavour) to point at."),
        weightDocumentId: z
          .string()
          .min(1)
          .optional()
          .describe("documentId of the weight entry; leave out to keep the product's current weight."),
      }),
    resolveOutputSchema: () =>
      z.object({
        ok: z.boolean(),
        changed: z.boolean(),
        message: z.string(),
        productDocumentId: z.string().optional(),
        locales: z.array(
          z.object({
            locale: z.string(),
            published: z.boolean(),
            before: state,
            after: state,
            groupKey: z.number().nullable(),
            otherProductsRekeyed: z.array(z.string()),
          })
        ),
      }),
    createHandler: (strapi, context) => async ({ args }) => {
      try {
        const can = (action) => typeof context?.userAbility?.can === "function" && context.userAbility.can(action, PRODUCT_UID) === true;
        const result = await setProductTobacco(strapi, args, { canUpdate: can(UPDATE), canPublish: can(PUBLISH) });
        return { content: [{ type: "text", text: result.message }], structuredContent: result };
      } catch (error) {
        const busy = isBusyError(error) || error?.details?.code === "STOCK_BUSY";
        const known = error instanceof Refusal || error instanceof errors.ApplicationError;
        const message = busy
          ? BUSY_MESSAGE
          : known
            ? error.message
            : `Nothing was changed: the update failed (${error?.message ?? error}).`;
        return {
          content: [{ type: "text", text: message }],
          structuredContent: { ok: false, changed: false, message, locales: [] },
          isError: true,
        };
      }
    },
  };
};

const registerSetProductTobaccoTool = (strapi, options = {}) => registerMcpTool(strapi, TOOL_NAME, buildTool, options.zod);

module.exports = { TOOL_NAME, LOCK_KEY, Refusal, buildTool, setProductTobacco, registerSetProductTobaccoTool };
