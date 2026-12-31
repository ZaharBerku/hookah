"use strict";

const STATUS = {
  processing: "В обробці",
  confirmed: "Підтверджено",
  shipped: "Відправлено",
  done: "Виконано",
  cancelled: "Скасовано",
};

const REASON_HEADER = {
  client_refused: "клієнт відмовився",
  supplier_out: "немає у постачальника",
};

const ACTION_LABELS = { removed: "прибрано", restored: "повернено", added: "додано" };

const PAYMENT_SET = {
  paid: "Оплачено",
  unpaid: "Не оплачено",
  refund: "Повернення",
  unrefund: "Без повернення",
};

const LOSS_SET = { loss: "Доставка назад", unloss: "Без доставки назад" };

const ADMIN_PANEL = "адмінка";
const PACKING = "Пакування";
const PRICE_LABELS = {
  agreed: "Погоджено", goods: "Товари",
  packing: PACKING, pendingPacking: "Пакування уточнюється, враховано", reservedGoods: "Зарезервовані товари", payable: "До сплати",
  price: "Ціна", discount: "Знижка", total: "Сума", currency: "грн", before: "було" };

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Kyiv",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatTime(at) {
  const parts = Object.fromEntries(timeFormat.formatToParts(at).map((part) => [part.type, part.value]));
  return `${parts.day}.${parts.month} ${parts.hour}:${parts.minute}`;
}

module.exports = {
  STATUS, REASON_HEADER, ACTION_LABELS, PAYMENT_SET, LOSS_SET, ADMIN_PANEL, PACKING, PRICE_LABELS, formatTime,
};
