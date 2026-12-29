"use strict";

const STATUS_TEXT = {
  running: "триває",
  ok: "успішно",
  partial: "частково",
  failed: "помилка",
  blocked: "спрацював запобіжник",
  skipped: "пропущено",
};

const RUN_REASONS = {
  "dealer-sample-running": () => "ще зчитується зразок дилерських цін",
  "run-cancelled": () => "сервер зупиняється",
  "run-lost": () => "цього постачальника вже обходить інший процес, тож цей обхід зупинено",
};

const NO_LAST_RUN = "Останній обхід: ще не було";
const SUPPLIER_DISABLED = "вимкнено";

const runningText = (lastAt) => `Останній обхід: триває${lastAt ? `, почався ${lastAt}` : ""}`;

const runFailedText = (name) => `Перевірка ${name} не вдалася, деталі в логах сервера.`;

const runReportText = (name, status, threadId, link) => {
  const where = threadId == null ? "у загальній темі" : `у темі звітів${link ? `: ${link}` : ""}`;
  const outcome = STATUS_TEXT[status] ?? status ?? "невідомо";
  return `Готово: ${name} — ${outcome}. Звіт ${where}.`;
};

module.exports = { NO_LAST_RUN, RUN_REASONS, STATUS_TEXT, SUPPLIER_DISABLED, runningText, runFailedText, runReportText };
