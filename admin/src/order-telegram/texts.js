"use strict";

const STATUS = {
  processing: "В обробці",
  shipped: "Відправлено",
  done: "Виконано",
  cancelled: "Скасовано",
};

const EMOJI_BY_STATUS = {
  [STATUS.processing]: "🔄",
  [STATUS.shipped]: "📦",
  [STATUS.done]: "✅",
  [STATUS.cancelled]: "❌",
};

const STATUS_BY_EMOJI = Object.fromEntries(
  Object.entries(EMOJI_BY_STATUS).map(([status, emoji]) => [emoji, status])
);

const REASON = { clientRefused: "client_refused", supplierOut: "supplier_out" };

const REASON_LABEL = {
  [REASON.clientRefused]: "➖ клієнт відмовився",
  [REASON.supplierOut]: "🚫 немає у постачальника",
};

const REASON_HEADER = {
  [REASON.clientRefused]: "клієнт відмовився",
  [REASON.supplierOut]: "немає у постачальника",
};

const REPLIES = {
  notAdmin: "Статус можуть міняти лише адміни групи.",
  outOfStock: "Статус не змінено: бракує товару на складі.",
  failed: "Статус не змінено: помилка на сервері, деталі в логах.",
  headerFailed: "Статус змінено, але шапку поста не оновлено.",
};

const ANONYMOUS_ADMIN = "анонімний адмін";
const ADMIN_PANEL = "адмінка";

module.exports = {
  STATUS,
  EMOJI_BY_STATUS,
  STATUS_BY_EMOJI,
  REASON,
  REASON_LABEL,
  REASON_HEADER,
  REPLIES,
  ANONYMOUS_ADMIN,
  ADMIN_PANEL,
};
