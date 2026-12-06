"use strict";

const { decodeCloneChoice } = require("../../compatibility/clone-choice.mjs");
const { assignmentChecker, ASSIGNMENT_FIELD } = require("../../compatibility/assignment-permissions");
const { PRODUCT } = require("../../compatibility/rules");

module.exports = (plugin) => {
  const controller = plugin.controllers["collection-types"];
  plugin.controllers["collection-types"] = {
    ...controller,
    async clone(ctx) {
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
  return plugin;
};
