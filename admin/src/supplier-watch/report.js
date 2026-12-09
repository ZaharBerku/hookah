"use strict";

const MESSAGE_LIMIT = 4096;
const LIST_CAP = 15;

const REASON_TEXT = {
  "supplier-not-found": () => "постачальника не знайдено",
  "supplier-disabled": () => "постачальника вимкнено",
  "no-watches": () => "немає увімкнених правил",
  "already-running": () => "інший обхід цього постачальника ще триває",
  "max-change-share": (reason, result) => {
    const blocked = result.apply?.blocked ?? {};
    const share = `${Math.round((blocked.maxChangeShare ?? 0) * 100)}%`;
    const limit = blocked.allowedChanges ?? null;
    const rule = limit === null ? share : `${limit} (${share}, але не менше ${blocked.minChangeFloor})`;
    return `змінилось би ${blocked.changedProducts} з ${blocked.linkedProducts} прив'язаних товарів, ліміт ${rule}`;
  },
  "too-many-failed-watches": (reason, result) => {
    const blocked = result.apply?.blocked ?? {};
    return `не вдалося обійти ${blocked.failedWatches} з ${blocked.watches} правил`;
  },
  "apply-error": (reason) => `помилка під час запису змін: ${reason.message}`,
  "unexpected-error": (reason) => `неочікувана помилка: ${reason.message}`,
};

const STOCK_REASON_TEXT = {
  "supplier-out-of-stock": "немає в постачальника",
  "supplier-in-stock": "є в постачальника",
  "option-in-stock": "колір є в постачальника",
  "option-not-listed": "кольору немає в постачальника",
  "supplier-gone": "зник у постачальника",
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

const capped = (lines, cap = LIST_CAP) =>
  lines.length > cap ? [...lines.slice(0, cap), `… і ще ${lines.length - cap}`] : lines;

const section = (title, lines) => (lines.length === 0 ? [] : ["", `${title} (${lines.length}):`, ...capped(lines)]);

const watchesOf = (result) => result.crawl?.watches ?? [];
const collect = (result, list) => watchesOf(result).flatMap((watch) => watch[list] ?? []);

const statusLines = (result) => {
  const crawl = result.crawl;
  const lines = [];
  if (result.status === "ok") lines.push("Обхід: успішно");
  else if (result.status === "partial") {
    const failed = watchesOf(result).filter((watch) => watch.status === "failed").length;
    lines.push(`Обхід: частково, не вдалося обійти ${failed} з ${watchesOf(result).length} правил`);
  } else if (result.status === "failed") lines.push(`Обхід: помилка — ${reasonText(result.reason, result)}`);
  else if (result.status === "skipped") lines.push(`Обхід пропущено: ${reasonText(result.reason, result)}`);
  else if (result.status === "blocked") {
    lines.push(`Зміни не застосовано, спрацював запобіжник: ${reasonText(result.reason, result)}`);
  }
  if (crawl && crawl.status !== "failed" && crawl.status !== "skipped" && !crawl.missesCounted) {
    const why = crawl.partialRun ? "обійдено лише частину правил" : "не всі правила обійдено успішно";
    lines.push(`Зниклі товари цього разу не рахувались: ${why}`);
  }
  return lines;
};

const shrinkText = (reason) => {
  if (!Number.isInteger(reason.listed) || !Number.isInteger(reason.previous)) return null;
  const now = reason.listed === 0 ? "лістинг порожній" : `у лістингу ${reason.listed} товарів`;
  const when = reason.runsLeft === 1 ? "на наступному обході" : `у ${reason.runsLeft} наступних обходах поспіль`;
  return `${now}, минулого разу було ${reason.previous}. Якщо стільки ж буде ${when}, це число стане новою базою; щоб прийняти його одразу, очистіть lastListedCount у правилі`;
};

const WATCH_REASON_TEXT = {
  "listing-shrank": shrinkText,
  "banned-url-invalid": (reason) => `заборонену категорію ${reason.url ?? ""} не вдалося розібрати, тож її товари неможливо відсіяти`,
};

const watchReasonText = (reason) =>
  WATCH_REASON_TEXT[reason?.code]?.(reason) ?? reason?.message ?? reason?.code ?? "помилка";

const watchLines = (result) =>
  watchesOf(result).map((watch) => {
    const title = watch.watch.title || watch.watch.listingUrl || watch.watch.documentId;
    if (watch.status === "failed") return `• ${title}: не вдалося обійти — ${watchReasonText(watch.reason)}`;
    const parts = [`у лістингу ${watch.counts.listed}`, `нових ${watch.newItems.length}`, `зникло ${watch.goneItems.length}`];
    if (watch.errors.length > 0) parts.push(`помилок ${watch.errors.length}`);
    return `• ${title}: ${parts.join(", ")}`;
  });

const changeSuffix = (change) => (change.status === "skipped" ? " — не змінено, див. попередження" : "");

const priceLines = (changes) =>
  changes
    .filter((change) => change.field === "price")
    .map((change) => `• ${withOption(change.productName ?? change.itemName, change.option)}: ${amount(change.from)} → ${amount(change.to)} грн${changeSuffix(change)}`);

const stockLines = (changes) =>
  changes
    .filter((change) => change.field === "numberOf")
    .map((change) => {
      const why = STOCK_REASON_TEXT[change.reason] ?? change.reason;
      return `• ${withOption(change.productName ?? change.itemName, change.option)}: ${amount(change.from)} → ${amount(change.to)} шт., ${why}${changeSuffix(change)}`;
    });

const itemLine = (item, { price = false } = {}) => {
  const parts = [item.name || item.externalId || "без назви"];
  if (price) parts.push(item.price ? `${amount(item.price)} грн` : "ціна невідома");
  if (item.url) parts.push(item.url);
  return `• ${parts.join(" — ")}`;
};

const WARNING_TEXT = {
  "options-missing": (warning) =>
    `постачальник не показав жодного кольору, наявність кольору «${warning.option ?? ""}» не змінено`,
  "several-items": () => "прив'язаний до кількох товарів постачальника, застосовано лише першу зміну",
  "product-changed": () => "товар змінився під час обходу (замовлення чи редагування), перевірю наступного разу",
  "product-busy": () => "товар був зайнятий замовленням, перевірю наступного разу",
  "product-missing": () => "товару вже немає в каталозі",
  "stock-rows-differ": () => "версії товару (мови, чернетка й опублікований) мають різну наявність, наявність не змінено",
};

const warningLines = (result) => {
  const lines = [];
  for (const warning of result.apply?.warnings ?? []) {
    const text = WARNING_TEXT[warning.code]?.(warning) ?? warning.message ?? warning.code;
    lines.push(`• ${warning.productName || warning.itemName || warning.productDocumentId}: ${text}`);
  }
  const excluded = result.apply?.excluded ?? [];
  const stale = new Map();
  for (const item of collect(result, "linkedItems")) if (item.stale) stale.set(item.documentId, item);
  for (const item of excluded) if (item.reason === "page-error" && !stale.has(item.documentId)) stale.set(item.documentId, item);
  for (const item of stale.values()) {
    lines.push(`• ${item.name || item.externalId}: картку постачальника не вдалося відкрити, ціну й наявність не перевірено${item.url ? ` — ${item.url}` : ""}`);
  }
  const okWatches = new Set(watchesOf(result).filter((watch) => watch.status === "ok").map((watch) => watch.watch.documentId));
  const unseen = excluded.filter((item) => item.reason === "not-seen-this-run");
  for (const item of unseen.filter((entry) => okWatches.has(entry.watchDocumentId))) {
    lines.push(`• ${item.name || item.externalId}: цього разу немає в лістингу постачальника, ціну й наявність не змінено${item.url ? ` — ${item.url}` : ""}`);
  }
  for (const listing of result.crawl?.bannedListings ?? []) {
    if (listing.status !== "failed") continue;
    if (listing.reason?.code === "banned-url-invalid") {
      lines.push(`• заборонену категорію ${listing.url} не вдалося розібрати адаптером цього постачальника, правила, яких вона може стосуватись, не обійдено; виправте адресу в налаштуваннях`);
    } else lines.push(`• заборонену категорію ${listing.url} не вдалося прочитати, правила під нею не обійдено`);
  }
  for (const watch of watchesOf(result)) {
    if (!watch.acceptedShrink) continue;
    const { from, to } = watch.acceptedShrink;
    lines.push(`• ${watch.watch.title || watch.watch.documentId}: лістинг кілька обходів поспіль має ${to} товарів замість ${from}, це число прийнято як нову базу`);
  }
  const heldBack = (result.apply?.heldBack?.length ?? 0) + unseen.filter((entry) => !okWatches.has(entry.watchDocumentId)).length;
  if (heldBack > 0) lines.push(`• ${heldBack} прив'язаних товарів постачальника не перевірено: їхні правила не обійдено`);
  return lines;
};

const errorLines = (result) =>
  watchesOf(result).flatMap((watch) =>
    watch.errors.map((error) => {
      const where = error.url ? ` ${error.url}` : "";
      return `• ${watch.watch.title || watch.watch.documentId}:${where} — ${error.message ?? error.code}`;
    })
  );

const isQuiet = (result, sections) =>
  result.status === "ok" && result.crawl?.missesCounted !== false && sections.every((lines) => lines.length === 0);

/** The Telegram report of one run, as plain text lines; a quiet run is one line. */
const formatRunReport = (result) => {
  const name = result.supplier?.name || result.supplier?.documentId || "постачальник";
  const changes = result.apply?.changes ?? [];
  const wouldChange = result.mode !== "apply" || result.status === "blocked";
  const prices = priceLines(changes);
  const stocks = stockLines(changes);
  const fresh = collect(result, "newItems").map((item) => itemLine(item, { price: true }));
  const gone = collect(result, "goneItems").map((item) => itemLine(item));
  const returned = collect(result, "returnedItems").map((item) => itemLine(item));
  const warnings = warningLines(result);
  const errors = errorLines(result);

  if (isQuiet(result, [prices, stocks, fresh, gone, returned, warnings, errors])) {
    const listed = watchesOf(result).reduce((sum, watch) => sum + watch.counts.listed, 0);
    return [`${name}: змін немає, переглянуто ${listed} товарів постачальника.`];
  }
  return [
    `Моніторинг постачальника: ${name}`,
    `Режим: ${result.mode === "apply" ? "застосування змін" : "лише звіт, у каталозі нічого не змінено"}`,
    ...statusLines(result),
    ...section("Правила", watchLines(result)),
    ...section(wouldChange ? "Ціни, які було б змінено" : "Змінено ціни", prices),
    ...section(wouldChange ? "Наявність, яку було б змінено" : "Змінено наявність", stocks),
    ...section("Нові товари", fresh),
    ...section("Зникли в постачальника", gone),
    ...section("Знову з'явились у постачальника", returned),
    ...section("Попередження", warnings),
    ...section("Помилки", errors),
  ];
};

/** Packs lines into messages of at most `limit` characters, breaking only between lines when it can. */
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

module.exports = { LIST_CAP, MESSAGE_LIMIT, formatRunReport, splitMessages };
