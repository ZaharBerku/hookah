"use strict";

const TEXT_MAX = 4096;

const continuationTitle = (orderId, part) => `🛒 <b>Замовлення № ${orderId} · частина ${part}</b>`;
const FORWARDED_CONTINUATION = /^🛒 Замовлення № (\d+) · частина (\d+)$/u;

const STATUS = {
  processing: "В обробці",
  confirmed: "Підтверджено",
  shipped: "Відправлено",
  done: "Виконано",
  cancelled: "Скасовано",
};

const EMOJI_BY_STATUS = {
  [STATUS.processing]: "🔄",
  [STATUS.confirmed]: "👌",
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

const ACTION_LABELS = { removed: "прибрано", restored: "повернено", added: "додано" };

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

const PAYMENT_EMOJI = { paid: "💳", refund: "💸" };
const REFUND = { full: "full", partial: "partial" };

const PAYMENT_SET = {
  paid: "Оплачено",
  unpaid: "Не оплачено",
  refund: "Повернення",
  unrefund: "Без повернення",
};

const PAYMENT_HEADER = {
  paid: `${PAYMENT_EMOJI.paid} оплачено`,
  full: `${PAYMENT_EMOJI.refund} гроші повернуто`,
  partial: (amount) => `${PAYMENT_EMOJI.refund} повернено ${amount} грн`,
};

const PAYMENT_REPLIES = {
  notAdmin: "Оплату можуть відмічати лише адміни групи.",
  invalidPaid: "Не зрозумів команду. Оплачено повністю: 💳. Зняти позначку: 💳 ні. Часткової передоплати бот не веде. Примітка не може починатися з числа чи містити «не», «немає».",
  invalidRefund:
    "Не зрозумів команду. Повернули все: 💸. Повернули частину: 💸 200 або 💸 200 грн (цілі гривні). Зняти позначку: 💸 ні. У примітці не може бути інших чисел, «не», «немає».",
  notPaid: "Замовлення ще не оплачене. Спершу 💳, потім 💸 із сумою.",
  cancelled: "Замовлення скасоване: повернути можна лише всю суму, напиши 💸 без цифр.",
  tooMuch: (total) => `Не записано: сума замовлення ${total} грн, більше повернути не можна.`,
  full: (total) => `Записано повне повернення: ${total} грн.`,
  partial: (amount, total) => `Записано повернення ${amount} грн із ${total} грн.`,
  itemsChanged:
    "Якщо гроші повернули за товар, який уже прибрали через ➖ чи 🚫, сума замовлення вже менша. Тоді зніми повернення: 💸 ні.",
  returnMoney: "Замовлення було оплачене. Поверни клієнту гроші й напиши 💸.",
  noStatus: "Записано, але в шапці поста позначки не буде: у замовлення немає статусу.",
  unknown: "Не вдалося перевірити оплату: якщо замовлення оплачене, звір повернення грошей вручну.",
  failed: "Оплату не записано: помилка на сервері, деталі в логах.",
  postFailed: "Оплату записано, але пост не оновлено.",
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

const PRODUCT_PROBLEM = {
  missing: (ids) => `не знайдено товар за посиланням (${ids})`,
  unpublished: (ids) => `товар не опубліковано (${ids})`,
  ambiguous: (ids) => `посилання вказує на кілька товарів (${ids}), дай повне посилання на товар`,
};

const describeProductProblems = (problems) => {
  const descriptions = Object.entries(PRODUCT_PROBLEM).flatMap(([code, describe]) => {
    const ids = problems.filter((problem) => problem.code === code).map(({ compositeId }) => compositeId);
    return ids.length ? [describe(ids.join(", "))] : [];
  });
  return `Нічого не змінено: ${descriptions.join("; ")}.`;
};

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

const describeChange = ({ kind, reason, applied, totals, missingPromocode }) => {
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
  if (missingPromocode) lines.push(`Промокод ${missingPromocode} не знайдено, знижку промокоду не застосовано.`);
  return lines.join("\n");
};

const splitReply = (text) => {
  const messages = [];
  let current = "";
  for (let line of text.split("\n")) {
    if (current && current.length + line.length + 1 > TEXT_MAX) {
      messages.push(current);
      current = "";
    }
    while (line.length > TEXT_MAX) {
      const end = line.codePointAt(TEXT_MAX - 1) > 0xffff ? TEXT_MAX - 1 : TEXT_MAX;
      messages.push(line.slice(0, end));
      line = line.slice(end);
    }
    current = current ? current + "\n" + line : line;
  }
  if (current) messages.push(current);
  return messages;
};

const ANONYMOUS_ADMIN = "анонімний адмін";
const ADMIN_PANEL = "адмінка";

const ACTIVE_LIST = {
  title: (total) => `📋 <b>Активні замовлення · ${total}</b>`,
  pageTitle: (page) => `📋 <b>Активні замовлення</b> · сторінка ${page}`,
  placeholder: "📋 Список активних замовлень",
  retired: "Ця сторінка порожня. Актуальний список у закріпленому дописі.",
  noPost: "без допису",
  noTracking: "без ТТН",
  delivered: (count, total) => `видано ${count}/${total}`,
  problems: {
    refused: "Відмова",
    return: "Повернення",
    redirected: "Переадресування",
    deleted: "ТТН видалено",
    old: "Стара ТТН",
    mismatch: "Дані одержувача не збігаються",
    linked: "Уточнити статус у НП",
    slots: "Бракує ТТН",
    verify: "Перевірити одержувача",
    manual: "Пауза · 📦 resume",
    transition: "Не вдалося змінити статус",
    unknown: "Невідомий статус",
    stale: "Застарілі дані",
    retry: "Повтор запиту",
  },
};

module.exports = {
  ACTIVE_LIST,
  TEXT_MAX,
  continuationTitle,
  FORWARDED_CONTINUATION,
  STATUS,
  EMOJI_BY_STATUS,
  STATUS_BY_EMOJI,
  REASON,
  REASON_LABEL,
  REASON_HEADER,
  ACTION_LABELS,
  REPLIES,
  PAYMENT_EMOJI,
  PAYMENT_HEADER,
  PAYMENT_REPLIES,
  PAYMENT_SET,
  REFUND,
  PROBLEM,
  describeProblems,
  describeProductProblems,
  describeUnmatched,
  describeZeroed,
  describeChange,
  splitReply,
  ANONYMOUS_ADMIN,
  ADMIN_PANEL,
};
