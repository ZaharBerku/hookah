"use strict";

const LIST_CAP = 15;
const MAX_ECHO_LENGTH = 60;

const REASON_TEXT = {
  "supplier-not-found": () => "постачальника не знайдено",
  "supplier-disabled": () => "постачальника вимкнено",
  "no-watches": () => "немає увімкнених правил",
  "already-running": () => "інший обхід цього постачальника ще триває",
  "dealer-sample-running": () => "ще зчитується зразок дилерських цін",
  "run-cancelled": () => "сервер зупиняється",
  "run-lost": () => "цього постачальника вже обходить інший процес, тож цей обхід зупинено",
  "max-change-share": (reason, result) => {
    const blocked = result.apply?.blocked ?? {};
    const share = `${Math.round((blocked.maxChangeShare ?? 0) * 100)}%`;
    const limit = blocked.allowedChanges ?? null;
    const rule = limit === null ? share : `${limit} (${share}, але не менше ${blocked.minChangeFloor})`;
    const exempt = Number(blocked.valveExemptProducts) > 0 ? `; ще ${blocked.valveExemptProducts} змінюються лише через нові правила ціни чи мінімальну маржу, їх не враховано` : "";
    return `змінилось би ${blocked.changedProducts} з ${blocked.linkedProducts} прив'язаних товарів, ліміт ${rule}${exempt}`;
  },
  "too-many-failed-watches": (reason, result) => {
    const blocked = result.apply?.blocked ?? {};
    return `не вдалося обійти ${blocked.failedWatches} з ${blocked.watches} правил`;
  },
  "apply-error": (reason) => `помилка під час запису змін: ${reason.message}`,
  "unexpected-error": (reason) => `неочікувана помилка: ${reason.message}`,
};

const reasonText = (reason, result) => {
  if (!reason) return "причина невідома";
  const text = REASON_TEXT[reason.code];
  return text ? text(reason, result) : reason.message || reason.code;
};

const amount = (value) => {
  const number = Number(value);
  if (value === null || value === undefined || !Number.isFinite(number)) return "—";
  return Number.isInteger(number) ? String(number) : number.toFixed(2);
};

const withOption = (name, option) => `${name || "без назви"}${option ? ` (${option})` : ""}`;

const shorten = (text, max = MAX_ECHO_LENGTH) => (text.length > max ? `${text.slice(0, max)}…` : text);

const capped = (lines, cap = LIST_CAP) =>
  lines.length > cap ? [...lines.slice(0, cap), `… і ще ${lines.length - cap}`] : lines;

const watchesOf = (result) => result.crawl?.watches ?? [];
const collect = (result, list) => watchesOf(result).flatMap((watch) => watch[list] ?? []);

const itemLine = (item, { price = false } = {}) => {
  const parts = [item.name || item.externalId || "без назви"];
  if (price) parts.push(item.price ? `${amount(item.price)} грн` : "ціна невідома");
  if (item.url) parts.push(item.url);
  return `• ${parts.join(" — ")}`;
};

const isReportOnly = (result) => result.mode !== "apply" || (result.status === "blocked" && !result.apply?.written);

const shrinkText = (reason) => {
  if (!Number.isInteger(reason.listed) || !Number.isInteger(reason.previous)) return null;
  const now = reason.listed === 0 ? "лістинг порожній" : `у лістингу ${reason.listed} товарів`;
  if (reason.incomplete) return `${now}, минулого разу було ${reason.previous}. Не вдалося прочитати весь лістинг`;
  const when = reason.runsLeft === 1 ? "на наступному обході" : `у ${reason.runsLeft} наступних обходах поспіль`;
  return `${now}, минулого разу було ${reason.previous}. Якщо стільки ж буде ${when}, це число стане новою базою; щоб прийняти його одразу, очистіть lastListedCount у правилі`;
};

const WATCH_REASON_TEXT = {
  "listing-shrank": shrinkText,
  "banned-url-invalid": (reason) => `заборонену категорію ${reason.url ?? ""} не вдалося розібрати, тож її товари неможливо відсіяти`,
};

const knownWatchReasonText = (reason) => WATCH_REASON_TEXT[reason?.code]?.(reason);

module.exports = { LIST_CAP, amount, capped, collect, isReportOnly, itemLine, knownWatchReasonText, reasonText, shorten, watchesOf, withOption };
