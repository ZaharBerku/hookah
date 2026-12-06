"use strict";

const { z } = require("@strapi/utils");
const {
  ASSIGNMENT_FIELD,
  assignmentChecker,
  checkAssignmentPermissions,
} = require("./assignment-permissions");
const { lockDocumentRows } = require("../api/product/utils/stock");

function registerCatalogAssignmentInput(strapi) {
  const mcp = strapi.ai?.mcp;
  if (!mcp?.isEnabled()) return;
  const register = mcp.registerTool.bind(mcp);
  // Content Manager derives these tools during bootstrap and omits private fields from their inputs.
  mcp.registerTool = (tool) => {
    if (tool.name !== "create_product" && tool.name !== "update_product") return register(tool);
    return register({
      ...tool,
      resolveInputSchema(context) {
        const schema = tool.resolveInputSchema(context);
        const checker = assignmentChecker(strapi, context.userAbility);
        const canAssign =
          checker.can.create(undefined, ASSIGNMENT_FIELD) ||
          (tool.name === "update_product" && checker.can.update(undefined, ASSIGNMENT_FIELD));
        if (!canAssign) return schema;
        return schema.extend({
          data: schema.shape.data.extend({ [ASSIGNMENT_FIELD]: z.string().nullish() }),
        });
      },
      createHandler(instance, context) {
        const handle = tool.createHandler(instance, context);
        return async (request) => {
          const { documentId, data } = request.args;
          if (!Object.hasOwn(data, ASSIGNMENT_FIELD)) return handle(request);
          return instance.db.transaction(async ({ trx }) => {
            if (documentId) await lockDocumentRows(instance, trx, documentId);
            await checkAssignmentPermissions(instance, context, request.args);
            return handle(request);
          });
        };
      },
    });
  };
}

module.exports = { registerCatalogAssignmentInput };
