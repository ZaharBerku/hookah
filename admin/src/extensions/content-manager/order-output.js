"use strict";

const { contentTypes, traverseEntity } = require("@strapi/utils");
const { ORDER_UID } = require("../../api/order/utils/order-domain");
const { statusToken } = require("../../api/order/utils/order-status");
const { protectedFields } = require("../../order-portal/events");
const { staffProposalStates } = require("../../order-portal/changes");

const internalFields = new Set([...protectedFields, "idempotencyKey", "requestHash", "notifyClaimedAt", "notifyDelivery"]);
const hasOrder = (model) => model === ORDER_UID || strapi.contentTypes[model]?.attributes?.order?.target === ORDER_UID;

function orderProjection(checker) {
  const fields = new Set(contentTypes.getVisibleAttributes(strapi.getModel(ORDER_UID)));
  return (document, data, editor = false) => {
    const canRead = (field) => checker.can.read(document, field);
    if (!canRead()) return { id: data.id, documentId: data.documentId };

    // Strapi includes invisible attributes even when a role can only read the status.
    const allowed = new Set(["revision"]);
    if (editor && document.checkoutVersion === 2) {
      if (canRead("phoneNumber")) {
        allowed.add("contactMode");
        if (canRead("name") && canRead("lastName")) {
          allowed.add("otherRecipient");
          allowed.add("comment");
        }
      }
      if (canRead("paid")) allowed.add("paymentMethod");
      if (allowed.has("contactMode") || allowed.has("paymentMethod")) allowed.add("checkoutVersion");
    }
    const result = Object.fromEntries(Object.entries(data).filter(([field]) => {
      if (internalFields.has(field)) return allowed.has(field);
      return !fields.has(field) || canRead(field);
    }));
    if (editor && Object.hasOwn(result, "orderStatus") && checker.can.update(document, "orderStatus") &&
        (!canRead("statusChangedAt") || !canRead("cancelReason"))) {
      result.statusToken = statusToken(strapi, document.id, document);
    }
    return result;
  };
}

function installOrderOutput(plugin) {
  const original = plugin.services["permission-checker"];
  plugin.services["permission-checker"] = (...args) => {
    const service = original(...args);
    const { create } = service;
    service.create = (options) => {
      const checker = create(options);
      const { model } = options;
      if (!hasOrder(model)) return checker;
      const project = orderProjection(model === ORDER_UID ? checker : create({ ...options, model: ORDER_UID }));
      const related = traverseEntity(({ attribute, key, value }, { set }) => {
        if (attribute?.target === ORDER_UID && (value?.id || value?.documentId)) set(key, project(value, value));
      }, { schema: strapi.getModel(model), getModel: strapi.getModel.bind(strapi) });
      const sanitize = checker.sanitizeOutput;
      checker.sanitizeOutput = async (document, ...rest) => {
        const data = await sanitize(document, ...rest);
        if (model !== ORDER_UID) return related(data);
        const params = strapi.requestContext.get()?.params;
        const editor = params?.model === ORDER_UID && params.id && params.id === document.documentId && !params.targetField;
        const result = project(document, data, editor);
        if (editor && document.checkoutVersion === 2 && Object.hasOwn(result, "order") && Object.hasOwn(result, "orderStatus")) {
          const state = (await staffProposalStates(strapi, [document])).get(document.documentId);
          if (state) result.proposalState = state;
        }
        return related(result);
      };
      return checker;
    };
    return service;
  };

  // The relation picker serializes database rows without calling sanitizeOutput.
  const relations = plugin.controllers.relations;
  for (const action of ["findAvailable", "findExisting"]) {
    const handle = relations[action];
    relations[action] = async function (ctx) {
      const result = await handle.call(this, ctx);
      const model = strapi.getModel(ctx.params.model).attributes[ctx.params.targetField].target;
      if (hasOrder(model)) {
        const checker = strapi.plugin("content-manager").service("permission-checker")
          .create({ model, userAbility: ctx.state.userAbility });
        ctx.body.results = await Promise.all(ctx.body.results.map((entry) => checker.sanitizeOutput(entry)));
      }
      return result;
    };
  }
}

module.exports = { installOrderOutput, internalFields, hasOrder };
