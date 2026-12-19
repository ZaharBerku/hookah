"use strict";

const { LIST_CAP, MAX_ECHO_LENGTH, amount, capped, collect, isReportOnly, itemLine, reasonText, shorten, watchesOf, withOption } = require("./report-format");

const MESSAGE_LIMIT = 4096;

const plurals = new Intl.PluralRules("uk");
const CHANGE_WORD = { one: "зміна", few: "зміни", many: "змін" };

const section = (title, lines) => lines.length > 0 ? ["", `${title} (${lines.length}):`, ...capped(lines)] : [];
const shortDetail = (text) => shorten(String(text).replace(/\s+/g, " ").trim(), 160);

const statusLines = (result) => {
  const lines = [];
  if (result.status === "partial") {
    const watches = watchesOf(result);
    const failed = watches.filter((watch) => watch.status === "failed").length;
    lines.push(`Обхід: частково, не вдалося обійти ${failed} з ${watches.length} правил`);
  } else if (result.status === "failed") {
    const reason = result.reason ?? watchesOf(result).find((watch) => watch.status === "failed" && watch.reason)?.reason;
    const why = reason ? reasonText(reason, result) : "не вдалося обійти правила";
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

const formatRunReport = (result) => {
  const name = result.supplier?.name || result.supplier?.documentId || "постачальник";
  const changes = result.apply?.changes ?? [];
  const reportOnly = isReportOnly(result);
  const shown = reportOnly ? changes : changes.filter((change) => change.status === "applied");
  const unwritten = reportOnly ? [] : changes.filter((change) => change.status !== "applied");
  const count = shown.length;
  const countText = count > 0 ? `${count} ${CHANGE_WORD[plurals.select(count)]}` : "без змін";
  const modeText = count > 0 && reportOnly ? " (лише звіт, не застосовано)" : "";
  return [
    `${name}: ${countText}${modeText}`,
    ...statusLines(result),
    ...shown.map(changeLine),
    ...section("Не змінено", unwritten.map(unwrittenLine)),
    ...section("Нові товари", collect(result, "newItems").map((item) => itemLine(item))),
    ...section("Зникли в постачальника", collect(result, "goneItems").map((item) => itemLine(item))),
    ...section("Знову з'явились у постачальника", collect(result, "returnedItems").map((item) => itemLine(item))),
    ...section("Помилки", errorLines(result)),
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

module.exports = { LIST_CAP, MAX_ECHO_LENGTH, MESSAGE_LIMIT, capped, formatRunReport, shorten, splitMessages };
