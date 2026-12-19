"use strict";

const { LIST_CAP, amount, capped, collect, isReportOnly, itemLine, knownWatchReasonText, reasonText, shorten, watchesOf, withOption } = require("./report-format");

const MESSAGE_LIMIT = 4096;

const plurals = new Intl.PluralRules("uk");
const CHANGE_WORD = { one: "зміна", few: "зміни", many: "змін" };

const section = (title, lines) => lines.length > 0 ? ["", `${title} (${lines.length}):`, ...capped(lines)] : [];
const shortDetail = (text) => shorten(String(text).replace(/\s+/g, " ").trim(), 160);

const WATCH_FAILURE_TEXT = {
  "invalid-listing-url": "некоректна адреса правила",
  "pagination-loop": "сторінка лістингу повторюється",
  "too-many-pages": "у лістингу забагато сторінок",
  "listing-error": "не вдалося прочитати лістинг",
  "product-page-error": "не вдалося відкрити картку товару",
  "banned-listing-error": "не вдалося прочитати заборонену категорію",
};

const failedWatchText = (reason) => {
  const why = knownWatchReasonText(reason) ?? WATCH_FAILURE_TEXT[reason?.code] ?? "не вдалося обійти правила";
  return Number.isInteger(reason?.status) ? `${why} (HTTP ${reason.status})` : why;
};

const statusLines = (result) => {
  const lines = [];
  if (result.status === "partial") {
    const watches = watchesOf(result);
    const failed = watches.filter((watch) => watch.status === "failed").length;
    lines.push(`Обхід: частково, не вдалося обійти ${failed} з ${watches.length} правил`);
  } else if (result.status === "failed") {
    const watchReason = watchesOf(result).find((watch) => watch.status === "failed" && watch.reason)?.reason;
    const why = result.reason ? reasonText(result.reason, result) : failedWatchText(watchReason);
    lines.push(`Обхід: помилка — ${shortDetail(why)}`);
  } else if (result.status === "skipped") {
    lines.push(`Обхід пропущено: ${shortDetail(reasonText(result.reason, result))}`);
  } else if (result.status === "blocked") {
    lines.push(`Спрацював запобіжник: ${shortDetail(reasonText(result.reason, result))}`);
  }
  if (result.refresh?.ok === false) lines.push("Сайт не оновлено: оновіть вітрину в адмінці");
  return lines;
};

const changeLine = (change) => {
  const name = withOption(change.productName ?? change.itemName, change.option);
  const prefix = change.field === "purchasePrice" ? "закупка " : "";
  const unit = change.field === "numberOf" ? "шт." : "грн";
  return `• ${name}: ${prefix}${amount(change.from)} → ${amount(change.to)} ${unit}`;
};

const SKIP_TEXT = {
  "max-change-share": "спрацював запобіжник",
  "supplier-item-changed": "змінилась прив'язка",
  "product-changed": "товар змінився під час обходу",
  "product-busy": "товар зайнятий",
  "product-missing": "товару вже немає",
};

const unwrittenLine = (change) => {
  const why = SKIP_TEXT[change.skipCode] ?? (change.status === "not-applied" ? "помилка запису" : "пропущено");
  return `${changeLine(change)} — ${why}`;
};

const errorLines = (result) =>
  watchesOf(result).flatMap((watch) => watch.errors.map((error) => {
    const name = watch.watch.title || watch.watch.documentId;
    const where = error.url ? ` — ${error.url}` : "";
    return `• ${name}: ${shortDetail(error.message ?? error.code)}${where}`;
  }));

const DEALER_FAILURE_TEXT = {
  "dealer-credentials-missing": () => "не задано дані для входу в дилерський кабінет",
  "dealer-login-failed": () => "не вдалося увійти в дилерський кабінет",
  "dealer-costs-failed": () => "помилка під час читання дилерських цін",
  "dealer-listing-failed": (warning) => {
    const count = warning.detail?.split(", ").filter(Boolean).length;
    return count ? `збій у лістингах (${count})` : "не вдалося прочитати дилерські лістинги";
  },
};

const dealerFailureLines = (result) =>
  (result.crawl?.warnings ?? []).flatMap((warning) => {
    const format = DEALER_FAILURE_TEXT[warning.code];
    return format ? [`Закупку не прочитано: ${format(warning)}`] : [];
  });

const MIGRATION_PROBLEM_TEXT = {
  "different-items": "різні товари постачальника у версіях товару",
  "different-options": "різні кольори постачальника у версіях товару",
  "migration-error": "помилка запису",
};

const migrationSection = (result) => {
  const problems = result.linkMigrationProblems ?? [];
  if (problems.length === 0) return [];
  return [
    "",
    `Прив'язки, які не вдалося перенести (${problems.length}):`,
    ...problems.map((problem) => {
      const why = MIGRATION_PROBLEM_TEXT[problem.code] ?? "помилка перенесення";
      return `• ${problem.productName || problem.product}: ${why} — прив'яжіть вручну`;
    }),
  ];
};

const headerText = (result, { count, unwritten, errors, dealerFailures }) => {
  const form = plurals.select(count);
  const changes = `${count} ${CHANGE_WORD[form]}`;
  if (result.status === "failed") return "обхід не вдався";
  if (result.status === "skipped") return "обхід пропущено";
  if (result.status === "blocked") {
    return result.apply?.written
      ? `${changes}, ${unwritten} не застосовано (запобіжник)`
      : `${count} ${form === "one" ? "зміну" : CHANGE_WORD[form]} не застосовано (запобіжник)`;
  }

  const details = [];
  if (result.status === "partial") details.push("обхід частковий");
  if (unwritten > 0) details.push(`${unwritten} не записано`);
  if (result.refresh?.ok === false) details.push("сайт не оновлено");
  if (dealerFailures > 0) details.push(`збоїв читання закупки: ${dealerFailures}`);
  if (errors > 0) details.push(`помилок обходу: ${errors}`);
  const migrations = result.linkMigrationProblems?.length ?? 0;
  if (migrations > 0) details.push(`не перенесено прив'язок: ${migrations}`);

  if (result.status === "ok" && !result.apply?.written && count === 0 && details.length === 0) return "без змін";
  const modeText = count > 0 && result.mode !== "apply" ? " (лише звіт, не застосовано)" : "";
  return [`${changes}${modeText}`, ...details].join(", ");
};

const formatRunReport = (result) => {
  const name = result.supplier?.name || result.supplier?.documentId || "постачальник";
  const changes = result.apply?.changes ?? [];
  const reportOnly = isReportOnly(result);
  const shown = reportOnly ? changes : changes.filter((change) => change.status === "applied");
  const unwritten = reportOnly ? [] : changes.filter((change) => change.status !== "applied");
  const errors = errorLines(result);
  const dealerFailures = dealerFailureLines(result);
  const header = headerText(result, { count: shown.length, unwritten: unwritten.length, errors: errors.length, dealerFailures: dealerFailures.length });
  return [
    `${name}: ${header}`,
    ...statusLines(result),
    ...dealerFailures,
    ...shown.map(changeLine),
    ...section("Не змінено", unwritten.map(unwrittenLine)),
    ...section("Нові товари", collect(result, "newItems").map((item) => itemLine(item))),
    ...section("Зникли в постачальника", collect(result, "goneItems").map((item) => itemLine(item))),
    ...section("Знову з'явились у постачальника", collect(result, "returnedItems").map((item) => itemLine(item))),
    ...section("Помилки", errors),
    ...migrationSection(result),
  ];
};

const splitMessages = (lines, limit = MESSAGE_LIMIT) => {
  const messages = [];
  let current = "";
  const flush = () => {
    if (current.trim() !== "") messages.push(current.replace(/^\n+|\n+$/g, ""));
    current = "";
  };
  for (const raw of lines) {
    let line = raw;
    while (line.length > limit) {
      flush();
      messages.push(line.slice(0, limit));
      line = line.slice(limit);
    }
    const next = current === "" ? line : `${current}\n${line}`;
    if (next.length > limit) {
      flush();
      current = line;
    } else current = next;
  }
  flush();
  return messages;
};

module.exports = { LIST_CAP, MESSAGE_LIMIT, capped, formatRunReport, shorten, splitMessages };
