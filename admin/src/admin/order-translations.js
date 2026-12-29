const en = {
  "order.title": "Checkout details",
  "order.proposal": "Proposed change",
  "order.proposal.reconcile": "Check the shipment against the agreed items with the buyer",
  "order.proposal.pending": "Waiting for the buyer’s approval",
  "order.proposal.accepted": "The buyer approved the change",
  "order.proposal.declined": "The buyer declined the change",
  "order.proposal.superseded": "This proposal is no longer valid",
  "order.proposal.unavailable": "The change is no longer available",
  "order.recipient": "Other recipient",
  "order.payment": "Payment method",
  "order.cod": "Cash on delivery",
  "order.transfer": "Bank transfer",
  "order.contact": "Confirmation",
  "order.call": "Call the buyer",
  "order.noCall": "No call requested",
  "order.comment": "Buyer’s comment",
};

const uk = {
  "order.title": "Дані оформлення",
  "order.proposal": "Зміна замовлення",
  "order.proposal.reconcile": "Звірте з покупцем склад відправлення",
  "order.proposal.pending": "Чекаємо згоди покупця",
  "order.proposal.accepted": "Покупець погодив зміну",
  "order.proposal.declined": "Покупець відхилив зміну",
  "order.proposal.superseded": "Пропозиція застаріла",
  "order.proposal.unavailable": "Зміна більше недоступна",
  "order.recipient": "Інший отримувач",
  "order.payment": "Спосіб оплати",
  "order.cod": "Післяплата",
  "order.transfer": "Банківський переказ",
  "order.contact": "Підтвердження",
  "order.call": "Зателефонувати покупцеві",
  "order.noCall": "Без дзвінка",
  "order.comment": "Коментар покупця",
};

for (const key of Object.keys(en).filter((key) => key.startsWith("order.proposal."))) {
  en[key + "Shortage"] = en[key] + ". Dispatch is on hold because items are missing.";
  uk[key + "Shortage"] = uk[key] + ". Відправлення призупинено, бо бракує товару.";
}

export const orderTranslations = { en, uk };
export const orderMessage = (key) => ({ id: "order." + key, defaultMessage: en["order." + key] });
