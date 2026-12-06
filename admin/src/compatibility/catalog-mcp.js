"use strict";

const { z } = require("@strapi/utils");
const { PRODUCT } = require("./rules");

function registerCatalogAssignmentInput(strapi) {
  const mcp = strapi.ai?.mcp;
  if (!mcp?.isEnabled()) return;
  const register = mcp.registerTool.bind(mcp);
  // Content Manager derives these tools during bootstrap and omits private fields from their inputs.
  mcp.registerTool = (tool) => {
    if (tool.name !== "create_product" && tool.name !== "update_product") return register(tool);
    const action =
      "plugin::content-manager.explorer." + (tool.name === "create_product" ? "create" : "update");
    return register({
      ...tool,
      resolveInputSchema(context) {
        const schema = tool.resolveInputSchema(context);
        const checker = strapi
          .plugin("content-manager")
          .service("permission-checker")
          .create({ userAbility: context.userAbility, model: PRODUCT });
        if (!["uk", "ru"].every((locale) => checker.can(action, { locale }, "compatibilitySetRef")))
          return schema;
        return schema.extend({
          data: schema.shape.data.extend({ compatibilitySetRef: z.string().nullish() }),
        });
      },
    });
  };
}

module.exports = { registerCatalogAssignmentInput };
