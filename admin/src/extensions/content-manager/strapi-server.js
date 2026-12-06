"use strict";

const { decodeCloneChoice } = require("../../compatibility/clone-choice.mjs");
const { assignmentChecker, ASSIGNMENT_FIELD } = require("../../compatibility/assignment-permissions");
const { editorReader } = require("../../compatibility/editor-read");
const { PRODUCT, SET } = require("../../compatibility/rules");

module.exports = (plugin) => {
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
  for (const action of ["create", "update", "clone", "autoClone", "publish", "bulkPublish", "discard"]) {
    const handlers = plugin.controllers["collection-types"];
    const handle = handlers[action];
    handlers[action] = function (ctx) {
      const { model } = ctx.params;
      if (model === PRODUCT || model === SET) {
        ctx.state.compatibilityEditor = true;
        const body = ctx.request.body;
        if (body && ["update", "publish"].includes(action)) {
          ctx.state.compatibilityDraftVersion = body.compatibilityDraftVersion;
          delete body.compatibilityDraftVersion;
        }
      }
      return handle.call(this, ctx);
    };
  }
  return plugin;
};
