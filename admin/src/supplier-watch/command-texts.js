"use strict";

const COMMANDS = [
  { command: "check", description: "Перевірити постачальників зараз: /check або /check назва" },
  { command: "status", description: "Стан моніторингу постачальників" },
  { command: "ignore", description: "Ігнорувати товар постачальника: /ignore посилання" },
  { command: "unignore", description: "Зняти ігнор з товару: /unignore посилання" },
  { command: "ban", description: "Заборонити бренд для всіх постачальників: /ban бренд" },
  { command: "unban", description: "Прибрати бренд із заборонених: /unban бренд" },
  { command: "reviews", description: "Надсилати нові відгуки в цю тему" },
  { command: "help", description: "Список команд" },
];

const HELP_TEXT = [
  "Команди моніторингу постачальників (лише для адміністраторів групи):",
  "/check — перевірити зараз усіх увімкнених постачальників, кожного в його режимі",
  "/check назва — перевірити одного постачальника",
  "/status — стан кожного постачальника і наступна нічна перевірка",
  "/ignore посилання — ігнорувати товар постачальника: він не потрапить у магазин як новий і не впливатиме на ціну й наявність наших товарів",
  "/unignore посилання — зняти ручний ігнор з товару",
  "/ban бренд — заборонити бренд (кілька — через кому) для всіх постачальників з наступної перевірки",
  "/unban бренд — прибрати бренд із заборонених",
  "/reviews — надсилати нові відгуки покупців у тему, де написано команду",
  "/help — цей список",
  "",
  "Ручна перевірка не зсуває нічний розклад. Звіт приходить у тему звітів.",
  "Публікацію наших товарів ці команди не змінюють.",
].join("\n");

const REVIEW_COMMANDS = COMMANDS.filter(({ command }) => command === "reviews" || command === "help");

const REVIEW_HELP_TEXT = [
  "Команди для відгуків (лише для адміністраторів групи):",
  "/reviews — надсилати нові відгуки покупців у тему, де написано команду",
  "🙈 у відповідь на відгук — приховати його, 👁 — повернути",
  "/help — цей список",
  "",
  "Моніторинг постачальників на сервері вимкнено, його команди не працюють.",
].join("\n");

const REFUSAL_TEXT = "Ця команда лише для адміністраторів групи.";

const MONITORING_OFF_TEXT = "Моніторинг постачальників на сервері вимкнено, працюють лише команди для відгуків: /help.";

const interruptedText = (names) =>
  `Перевірку перервав перезапуск сервера, не запущено: ${names.join(", ")}. Надішліть /check ще раз.`;

const notStartedText = (names) => `Не вдалося запустити перевірку: ${names.join(", ")}. Надішліть /check ще раз.`;

const SUPPLIER_GONE = "його вже немає";

const refusedRunText = (name, reason) => `${name} не запущено: ${reason}.`;

const failedText = (command) => `Не вдалося виконати /${command}, деталі в логах сервера.`;

const reviewsTopicText = (threadId) => `Готово: нові відгуки приходитимуть у ${threadId === null ? "загальну тему" : "цю тему"}.`;

module.exports = {
  COMMANDS,
  HELP_TEXT,
  MONITORING_OFF_TEXT,
  REFUSAL_TEXT,
  REVIEW_COMMANDS,
  REVIEW_HELP_TEXT,
  SUPPLIER_GONE,
  failedText,
  interruptedText,
  notStartedText,
  refusedRunText,
  reviewsTopicText,
};
