import { useLayoutEffect } from "react";
import { Flex, Typography } from "@strapi/design-system";
import { useIntl } from "react-intl";
import { orderMessage } from "./order-translations";
import { adminApi, useForm } from "@strapi/strapi/admin";
import { OrderMoney } from "./OrderMoney";
import { orderPatch } from "./order-form.mjs";

const ORDER_UID = "api::order.order";
const forms = new Set();

function OrderSave({ model, documentId, document }) {
  const initial = useForm("OrderSave", (state) => state.initialValues);
  useLayoutEffect(() => {
    if (model !== ORDER_UID || !documentId || document?.documentId !== documentId) return;
    const view = { documentId, initial, document };
    forms.add(view);
    return () => forms.delete(view);
  }, [model, documentId, initial, document]);
  return null;
}
OrderSave.position = ["header", "relation-modal"];

function CheckoutDetails({ model, document }) {
  const { formatMessage } = useIntl();
  if (model !== ORDER_UID || (document?.checkoutVersion !== 2 && !document?.proposalState)) return null;
  const { otherRecipient, contactMode, paymentMethod, comment, proposalState } = document;
  const label = (key) => formatMessage(orderMessage(key));
  const details = [
    ["proposal", proposalState && label("proposal." + proposalState)],
    ["recipient", otherRecipient && [otherRecipient.name, otherRecipient.lastName, otherRecipient.phone].join(" ")],
    ["payment", paymentMethod && label(paymentMethod)],
    ["contact", contactMode && label(contactMode)],
    ["comment", comment],
  ].filter(([, value]) => value);
  const priced = Array.isArray(document.order) && document.order.some((item) => item?.salePricing);
  if (!details.length && !priced) return null;
  return {
    title: label("title"),
    content: (
      <Flex direction="column" alignItems="stretch" gap={5}>
        <Flex tag="dl" direction="column" alignItems="stretch" gap={3}>
          {details.map(([key, value]) => (
            <div key={key}>
              <Typography tag="dt" variant="pi" textColor="neutral600">{label(key)}</Typography>
              <Typography tag="dd" style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{value}</Typography>
            </div>
          ))}
        </Flex>
        {priced && <OrderMoney key={document.documentId} documentId={document.documentId} revision={document.revision} />}
      </Flex>
    ),
  };
}

export function installOrderSave(app) {
  const manager = app.getPlugin("content-manager").apis;
  manager.addDocumentAction([OrderSave]);
  manager.addEditViewSidePanel([CheckoutDetails]);
  adminApi.enhanceEndpoints({ endpoints: {
    updateDocument(definition) {
      const build = definition.query;
      definition.query = (args) => {
        const request = build(args);
        if (args.model !== ORDER_UID) return request;
        const view = [...forms].findLast((entry) => entry.documentId === args.documentId);
        if (view) request.data = orderPatch(view.initial, request.data, view.document);
        return request;
      };
    },
  } });
}
