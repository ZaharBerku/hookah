import { useLayoutEffect } from "react";
import { adminApi, useForm } from "@strapi/strapi/admin";
import { orderPatch } from "./order-form.mjs";

const ORDER_UID = "api::order.order";
const forms = new Set();

function OrderSave({ model, documentId }) {
  const initial = useForm("OrderSave", (state) => state.initialValues);
  useLayoutEffect(() => {
    if (model !== ORDER_UID || !documentId) return;
    const view = { documentId, initial };
    forms.add(view);
    return () => forms.delete(view);
  }, [model, documentId, initial]);
  return null;
}
OrderSave.position = ["header", "relation-modal"];

export function installOrderSave(app) {
  app.getPlugin("content-manager").apis.addDocumentAction([OrderSave]);
  adminApi.enhanceEndpoints({ endpoints: {
    updateDocument(definition) {
      const build = definition.query;
      definition.query = (args) => {
        const request = build(args);
        if (args.model !== ORDER_UID) return request;
        const view = [...forms].findLast((entry) => entry.documentId === args.documentId);
        if (view) request.data = orderPatch(view.initial, request.data);
        return request;
      };
    },
  } });
}
