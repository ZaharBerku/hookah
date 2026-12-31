"use strict";

const { installOrderOutput } = require("./order-output");
const { installOrderQuery } = require("./order-query");
const { managedOrderFields } = require("../../admin/order-form.mjs");
const { ORDER_UID } = require("../../api/order/utils/order-domain");
const { decodeCloneChoice } = require("../../compatibility/clone-choice.mjs");
const { DRAFT_VERSION, BULK_VERSIONS, INHERITED_ASSIGNMENT_VERSION } = require("../../compatibility/draft-version.mjs");
const { assignmentChecker, ASSIGNMENT_FIELD } = require("../../compatibility/assignment-permissions");
const { editorReader } = require("../../compatibility/editor-read");
const { PRODUCT, SET } = require("../../compatibility/rules");

const { assignmentVersion, productContentVersion } = require("../../compatibility/editor-version");
const { installBulkVersionCheck } = require("../../compatibility/bulk-version");
const { installOwnerReview } = require("../../compatibility/owner-review");

const hasRevision = (model) => model === PRODUCT || model === SET;

module.exports = (plugin) => {
  const types = plugin.controllers["content-types"];
  for (const action of ["findContentTypeConfiguration", "updateContentTypeConfiguration"]) {
    const handle = types[action];
    types[action] = async function (ctx) {
      const result = await handle.call(this, ctx);
      const metadata = ctx.body?.data?.contentType?.metadatas;
      if (ctx.params.uid === ORDER_UID && metadata) {
        for (const name of managedOrderFields) {
          const field = metadata[name];
          if (field?.edit) metadata[name] = { ...field, edit: { ...field.edit, editable: false } };
        }
      }
      return result;
    };
  }
  const init = plugin.controllers.init;
  plugin.controllers.init = {
    ...init,
    async getInitData(ctx) {
      await init.getInitData.call(this, ctx);
      for (const model of ctx.body.data.contentTypes) {
        if (!hasRevision(model.uid)) continue;
        // Content Manager keeps only declared attributes when it builds an edit form.
        model.attributes = {
          ...model.attributes,
          [DRAFT_VERSION]: {
            type: "json",
            default: { missing: true },
            visible: false,
            configurable: false,
            pluginOptions: { i18n: { localized: true } },
          },
        };
        if (model.uid === PRODUCT) {
          model.attributes[INHERITED_ASSIGNMENT_VERSION] = {
            type: "string", visible: false, configurable: false, pluginOptions: { i18n: { localized: false } },
          };
        }
      }
    },
  };
  const controller = plugin.controllers["collection-types"];
  plugin.controllers["collection-types"] = {
    ...controller,
    async clone(ctx) {
      if (ctx.params.model === SET) {
        const reader = await editorReader(strapi, ctx.state, SET);
        const source = await reader.one(ctx.params.sourceId);
        const fields = [
          "name",
          ...Object.keys(strapi.components["compatibility.item"].attributes).map((key) => "items." + key),
        ];
        if (!source || !fields.every((field) => reader.can(source, field))) return ctx.forbidden();
      }
      if (ctx.params.model === PRODUCT && ctx.request.body) {
        const body = ctx.request.body;
        const ref = decodeCloneChoice(body[ASSIGNMENT_FIELD]);
        if (ref) {
          const locale = body.locale || (await strapi.localization.getDefaultLocale());
          const checker = assignmentChecker(strapi, ctx.state.userAbility);
          if (!checker.can.create({ locale, createdBy: ctx.state.user }, ASSIGNMENT_FIELD)) {
            return ctx.forbidden();
          }
        }
        body[ASSIGNMENT_FIELD] = ref;
      }
      return controller.clone.call(this, ctx);
    },
  };
  const handlers = plugin.controllers["collection-types"];
  for (const action of ["findOne", "bulkFindForValidation", "create", "update", "clone", "autoClone", "publish", "bulkPublish", "discard", "unpublish"]) {
    const handle = handlers[action];
    handlers[action] = async function (ctx) {
      if (ctx.params.model === ORDER_UID && action === "update" && ctx.request.body) {
        ctx.state.orderRevision = ctx.request.body.orderRevision;
        delete ctx.request.body.orderRevision;
        ctx.state.orderStatusVersion = ctx.request.body.orderStatusVersion;
        delete ctx.request.body.orderStatusVersion;
      }
      if (!hasRevision(ctx.params.model)) return handle.call(this, ctx);
      const reading = action === "findOne" || action === "bulkFindForValidation";
      if (!reading) {
        ctx.state.compatibilityEditor = true;
        const body = ctx.request.body ?? {};
        if (action === "update" || action === "publish") ctx.state.compatibilityDraftVersion = body[DRAFT_VERSION];
        if (action === "discard" || (action === "unpublish" && body.discardDraft)) {
          ctx.state.compatibilityDraftVersion = body[DRAFT_VERSION] ?? null;
        }
        if (action === "bulkPublish") ctx.state.compatibilityBulkVersions = body[BULK_VERSIONS] ?? null;
        delete body[DRAFT_VERSION];
        delete body[INHERITED_ASSIGNMENT_VERSION];
        delete body[BULK_VERSIONS];
      }
      const snapshot = reading && !strapi.db.inTransaction() && strapi.db.dialect.client === "postgres";
      return strapi.db.transaction(async ({ trx }) => {
        // The form, its component rows and its revision must describe one database snapshot.
        if (snapshot) await trx.raw("set transaction isolation level repeatable read");
        const result = await handle.call(this, ctx);
        const draft = ctx.body?.data;
        if (draft?.updatedAt && draft.publishedAt === null) {
          draft[DRAFT_VERSION] = { updatedAt: draft.updatedAt };
          if (ctx.params.model === PRODUCT) draft[DRAFT_VERSION].content = await productContentVersion(strapi, draft);
        } else if (action === "findOne" && ctx.params.model === PRODUCT && draft && !draft.id) {
          // Strapi inherits initial field values for a new translation from its first available sibling.
          const sibling = ctx.body.meta?.availableLocales?.[0];
          if (sibling) {
            const source = await strapi.db.query(PRODUCT).findOne({
              where: { documentId: ctx.params.id, publishedAt: null, ...(sibling.locale && { locale: sibling.locale }) },
              select: [ASSIGNMENT_FIELD],
            });
            if (source) sibling[INHERITED_ASSIGNMENT_VERSION] = assignmentVersion(strapi, ctx.params.id, source[ASSIGNMENT_FIELD]);
          }
        }
        return result;
      });
    };
  }
  installOrderOutput(plugin);
  installOrderQuery(plugin);
  installBulkVersionCheck(plugin);
  installOwnerReview(handlers);
  return plugin;
};
