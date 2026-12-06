"use strict";

const { decodeCloneChoice } = require("../../compatibility/clone-choice.mjs");
const { DRAFT_VERSION } = require("../../compatibility/draft-version.mjs");
const { assignmentChecker, ASSIGNMENT_FIELD } = require("../../compatibility/assignment-permissions");
const { editorReader } = require("../../compatibility/editor-read");
const { PRODUCT, SET } = require("../../compatibility/rules");

const hasRevision = (model) => model === PRODUCT || model === SET;

module.exports = (plugin) => {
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
            visible: false,
            configurable: false,
            pluginOptions: { i18n: { localized: true } },
          },
        };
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
  for (const action of ["findOne", "create", "update", "clone", "autoClone", "publish", "bulkPublish", "discard"]) {
    const handle = handlers[action];
    handlers[action] = async function (ctx) {
      if (!hasRevision(ctx.params.model)) return handle.call(this, ctx);
      if (action !== "findOne") {
        ctx.state.compatibilityEditor = true;
        const body = ctx.request.body;
        if (body) {
          if (action === "update" || action === "publish") {
            const revision = body[DRAFT_VERSION];
            ctx.state.compatibilityDraftVersion = revision?.updatedAt ?? revision;
          }
          delete body[DRAFT_VERSION];
        }
      }
      const result = await handle.call(this, ctx);
      const draft = ctx.body?.data;
      if (draft?.updatedAt && draft.publishedAt === null) {
        draft[DRAFT_VERSION] = { updatedAt: draft.updatedAt };
      }
      return result;
    };
  }
  return plugin;
};
