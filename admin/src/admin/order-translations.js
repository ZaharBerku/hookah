const en = {
  "order.title": "Checkout details",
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
  "order.recipient": "Інший отримувач",
  "order.payment": "Спосіб оплати",
  "order.cod": "Післяплата",
  "order.transfer": "Банківський переказ",
  "order.contact": "Підтвердження",
  "order.call": "Зателефонувати покупцеві",
  "order.noCall": "Без дзвінка",
  "order.comment": "Коментар покупця",
};

export const orderTranslations = { en, uk };
export const orderMessage = (key) => ({ id: "order." + key, defaultMessage: en["order." + key] });
