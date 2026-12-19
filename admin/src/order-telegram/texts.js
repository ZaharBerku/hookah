"use strict";

const TEXT_MAX = 4096;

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
  bodyFailed: "Статус змінено, але склад у пості не оновлено.",
  noPositions:
    "Не зрозумів команду. Додати товар: ➕ посилання на товар. Прибрати позицію: ➖ 3 або 🚫 2 х1. Скасувати все замовлення: 🚫 без цифр у коментарі.",
  orderCancelled: "Замовлення скасоване. Спершу поверни статус (🔄), потім міняй склад.",
  itemsEdited: "Склад цього замовлення міняли в адмінці, команди для нього не працюють.",
  itemsFailed: "Склад не змінено: помилка на сервері, деталі в логах.",
  restoreShortage: "Не повернуто: бракує товару на складі.",
  addShortage: "Не додано: бракує товару на складі.",
  postFailed: "Склад змінено, але пост не оновлено.",
  emptied: "Прибрано все, що лишалось: замовлення скасовано.",
  reasonOnly: "Причину скасування змінено. Залишки не змінювались.",
};

const PROBLEM = {
  unknown: (n) => `позиції ${n} немає в замовленні`,
  gone: (n) => `позицію ${n} вже прибрано`,
  "too-many": (n) => `у позиції ${n} лишилось менше`,
  "nothing-removed": (n) => `з позиції ${n} стільки не прибирали`,
  duplicate: (n) => `позиція ${n} вказана двічі`,
};

const describeProblems = (problems) =>
  `Нічого не змінено: ${problems.map(({ position, code }) => PROBLEM[code](position)).join("; ")}.`;

const describeMissingProducts = (ids) =>
  `Нічого не змінено: не знайдено товар за посиланням (${ids.join(", ")}).`;

const describeUnmatched = (names) => `Залишок не змінено, поправ вручну: ${names.join(", ")}`;

const describeZeroed = (zeroed) => {
  const listed = zeroed.filter((entry) => entry.stockBefore > 0);
  if (listed.length === 0) return null;
  return `Залишок на сайті обнулено: ${listed.map((entry) => `${entry.name} (було ${entry.stockBefore})`).join(", ")}`;
};

const positionsOf = (applied) => {
  const byPosition = new Map();
  for (const entry of applied) {
    const known = byPosition.get(entry.position);
    if (known) {
      known.quantity += entry.quantity;
      known.unmatched ||= entry.stockEffect === "unmatched";
    } else {
      byPosition.set(entry.position, { ...entry, unmatched: entry.stockEffect === "unmatched" });
    }
  }
  return [...byPosition.values()].sort((a, b) => a.position - b.position);
};

const describeChange = ({ kind, reason, applied, totals }) => {
  const positions = positionsOf(applied);
  const label = (entry) => `${entry.position}. ${entry.name ?? "без назви"}`;
  const lines = [
    kind === "remove" ? `Прибрано (${REASON_LABEL[reason]}):` : kind === "add" ? "Додано:" : "Повернено:",
    ...positions.map((entry) => {
      const left = kind === "remove" && entry.left > 0 ? `, лишилось ${entry.left}` : "";
      const wiped =
        kind === "remove" && entry.stockEffect === "consumed" && entry.stockBefore > 0
          ? ` (на сайті було ${entry.stockBefore})`
          : "";
      const amount = kind === "add" ? ` — ${entry.amount} грн` : "";
      return `${label(entry)} × ${entry.quantity}${left}${wiped}${amount}`;
    }),
    `Нова сума: ${totals.amountWithDiscount} грн`,
  ];
  const unmatched = positions.filter((entry) => entry.unmatched).map(label);
  if (unmatched.length) lines.push(describeUnmatched(unmatched));
  return lines.join("\n");
};

const splitReply = (text) => {
  const messages = [];
  let current = "";
  for (const line of text.split("\n")) {
    if (current && current.length + line.length + 1 > TEXT_MAX) {
      messages.push(current);
      current = "";
    }
    current = current ? current + "\n" + line : line;
  }
  if (current) messages.push(current);
  return messages;
};

const ANONYMOUS_ADMIN = "анонімний адмін";
const ADMIN_PANEL = "адмінка";

module.exports = {
  TEXT_MAX,
  STATUS,
  EMOJI_BY_STATUS,
  STATUS_BY_EMOJI,
  REASON,
  REASON_LABEL,
  REASON_HEADER,
  REPLIES,
  PROBLEM,
  describeProblems,
  describeMissingProducts,
  describeUnmatched,
  describeZeroed,
  describeChange,
  splitReply,
  ANONYMOUS_ADMIN,
  ADMIN_PANEL,
};
