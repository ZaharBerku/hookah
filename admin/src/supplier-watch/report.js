"use strict";

const MESSAGE_LIMIT = 4096;
const LIST_CAP = 15;
const MAX_ECHO_LENGTH = 60;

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

const STOCK_REASON_TEXT = {
  "supplier-out-of-stock": "немає в постачальника",
  "supplier-in-stock": "є в постачальника",
  "option-in-stock": "колір є в постачальника",
  "option-not-listed": "кольору немає в постачальника",
  "supplier-gone": "зник у постачальника",
  "all-suppliers-out": "немає в жодного прив'язаного постачальника",
};

const SOURCE_TEXT = {
  "supplier-out-of-stock": "немає",
  "option-not-listed": "кольору немає",
  "supplier-gone": "зник",
};

const STALE_TEXT = {
  "supplier-disabled": "постачальника вимкнено",
  "no-successful-full-run": "останній повний обхід не вдався",
  "full-run-too-old": "останній повний обхід давно",
  "not-seen-this-run": "товару не було в останньому обході",
  "page-error": "картку не вдалося відкрити",
  "page-not-read-this-run": "картку не прочитано в останньому обході",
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

const fullSection = (title, lines) => (lines.length === 0 ? [] : ["", `${title} (${lines.length}):`, ...lines]);

const section = (title, lines, first = []) => {
  const total = lines.length + first.length;
  return total === 0 ? [] : ["", `${title} (${total}):`, ...first, ...capped(lines, Math.max(0, LIST_CAP - first.length))];
};

const watchesOf = (result) => result.crawl?.watches ?? [];
const collect = (result, list) => watchesOf(result).flatMap((watch) => watch[list] ?? []);

const statusLines = (result) => {
  const crawl = result.crawl;
  const lines = [];
  if (result.status === "ok") lines.push("Обхід: успішно");
  else if (result.status === "partial") {
    const failed = watchesOf(result).filter((watch) => watch.status === "failed").length;
    lines.push(`Обхід: частково, не вдалося обійти ${failed} з ${watchesOf(result).length} правил`);
  } else if (result.status === "failed") {
    lines.push(`Обхід: помилка — ${reasonText(result.reason, result)}`);
    if (result.reason?.code === "apply-error") {
      lines.push(`До помилки записано зміни ${result.apply?.written ?? 0} товарів; решту не записано, вони в розділі «Не змінено»`);
    }
  } else if (result.status === "skipped") lines.push(`Обхід пропущено: ${reasonText(result.reason, result)}`);
  else if (result.status === "blocked") {
    const written = result.apply?.written ?? 0;
    const what = written > 0 ? `Записано зміни ${written} товарів, решту зупинив запобіжник` : "Зміни не застосовано, спрацював запобіжник";
    lines.push(`${what}: ${reasonText(result.reason, result)}`);
  }
  if (result.refresh && result.refresh.ok === false) {
    lines.push("Сайт не оновлено: вітрина показує старі ціни й наявність, доки її не оновити (кнопка в адмінці або refresh_storefront)");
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
  if (reason.incomplete) return `${now}, минулого разу було ${reason.previous}. Не вдалося прочитати весь лістинг`;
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

const UNWRITTEN_TEXT = {
  skipped: "пропущено, див. попередження",
  "not-applied": "не записано через помилку",
};

const supplierName = (source) => source?.supplierName || source?.supplierDocumentId || "постачальник";

// Only a product linked to several items names the supplier that decided the change.
const sourceText = (change) => {
  const sources = change.sources ?? [];
  if ((change.linkCount ?? 1) <= 1 || sources.length === 0) return "";
  if (change.reason === "all-suppliers-out") {
    return ` (${sources.map((source) => `${supplierName(source)}: ${SOURCE_TEXT[source.reason] ?? source.reason}`).join("; ")})`;
  }
  return `, за даними ${supplierName(sources[0])}`;
};

const signed = (value) => (Number(value) < 0 ? `-${amount(Math.abs(Number(value)))}` : `+${amount(value)}`);

const ROUNDING_TEXT = { none: "з копійками", up5: "вгору до 5 грн", up10: "вгору до 10 грн" };

const ruleText = (rule, supplierPrice) => {
  if (rule.kind === "fixed") return "фіксована ціна";
  const parts = [supplierPrice ? `постачальник ${amount(supplierPrice)} грн` : null];
  if (rule.markupPercent !== null && rule.markupPercent !== undefined) parts.push(`${signed(rule.markupPercent)}%`);
  if (rule.markupAmount !== null && rule.markupAmount !== undefined) parts.push(`${signed(rule.markupAmount)} грн`);
  if (ROUNDING_TEXT[rule.rounding]) parts.push(ROUNDING_TEXT[rule.rounding]);
  return parts.filter(Boolean).join(", ");
};

const percent = (value) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? "—" : String(Number(value)));

const marginText = (change) => {
  const parts = [
    change.cost === undefined ? null : `закупка ${amount(change.cost)} грн`,
    change.marginPercent === undefined ? null : `маржа ${percent(change.marginPercent)}%`,
    `мінімум ${percent(change.minMarginPercent)}%`,
  ].filter(Boolean);
  if (change.targetPrice) parts.push(`${change.priceRule ? "за правилом" : "за постачальником"} було б ${amount(change.targetPrice)} грн`);
  return parts.join(", ");
};

const changeText = (change) => {
  const name = withOption(change.productName ?? change.itemName, change.option);
  if (change.field === "price" && change.reason === "min-margin") {
    return `${name}: ${amount(change.from)} → ${amount(change.to)} грн (${marginText(change)})${sourceText(change)}`;
  }
  if (change.field === "purchasePrice") return `${name}: ${amount(change.from)} → ${amount(change.to)} грн${sourceText(change)}`;
  if (change.field === "price" && change.priceRule) {
    return `${name}: ${amount(change.from)} → ${amount(change.to)} грн (${ruleText(change.priceRule, change.supplierPrice)})${sourceText(change)}`;
  }
  if (change.field === "price") return `${name}: ${amount(change.from)} → ${amount(change.to)} грн${sourceText(change)}`;
  const why = STOCK_REASON_TEXT[change.reason] ?? change.reason;
  return `${name}: ${amount(change.from)} → ${amount(change.to)} шт., ${why}${sourceText(change)}`;
};

const changeLines = (changes, field, filter = () => true) =>
  changes.filter((change) => change.field === field && filter(change)).map((change) => `• ${changeText(change)}`);

const isRuleChange = (change) => change.reason === "price-rule";
const isMarginChange = (change) => change.reason === "min-margin";

const FIELD_TEXT = { price: "ціна", numberOf: "наявність", purchasePrice: "закупка" };

const unwrittenLines = (changes) =>
  changes.map((change) => {
    const what = FIELD_TEXT[change.field] ?? change.field;
    const why = change.skipCode === "max-change-share" ? "не записано через запобіжник" : UNWRITTEN_TEXT[change.status] ?? "не записано";
    return `• ${what}, ${changeText(change)} — ${why}`;
  });

const GONE_STOCK_TEXT = {
  applied: "наявність наших товарів обнулено",
  skipped: "наявність наших товарів не обнулено, див. попередження",
  "not-applied": "наявність наших товарів не обнулено через помилку",
};

const goneMarker = (item, result, wouldChange) => {
  const zeroing = (result.apply?.changes ?? []).filter(
    (change) =>
      change.field === "numberOf" &&
      change.to === 0 &&
      (change.sources ?? []).some((source) => source.supplierItemDocumentId === item.documentId && source.reason === "supplier-gone")
  );
  if (zeroing.length > 0) {
    if (wouldChange) return "наявність наших товарів було б обнулено";
    const status = ["not-applied", "skipped", "applied"].find((candidate) => zeroing.some((change) => change.status === candidate));
    return GONE_STOCK_TEXT[status] ?? "наявність наших товарів не обнулено";
  }
  if (item.ownStockOnly) return "прив'язаний лише до товарів нашого складу, їх не перевіряємо";
  if ((item.linkedProducts?.length ?? 0) > 0) return "прив'язаний до наших товарів, наявність не змінено";
  if (item.previousState === "ignored") return "був у проігнорованих, наших товарів не стосується";
  return "не прив'язаний до наших товарів";
};

const itemLine = (item, { price = false } = {}) => {
  const parts = [item.name || item.externalId || "без назви"];
  if (price) parts.push(item.price ? `${amount(item.price)} грн` : "ціна невідома");
  if (item.url) parts.push(item.url);
  return `• ${parts.join(" — ")}`;
};

const heldUntilText = (until) => {
  const date = new Date(until ?? NaN);
  if (Number.isNaN(date.getTime())) return "?";
  return new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit" }).format(date);
};

const WARNING_TEXT = {
  "options-missing": (warning) =>
    `постачальник не показав жодного кольору, наявність кольору «${warning.option ?? ""}» не змінено`,
  "broken-link": () =>
    "одна з прив'язок товару вказує на товар постачальника чи постачальника, якого вже немає в базі, тож наявність не обнулюється; видаліть цю прив'язку (Supplier link в адмінці)",
  "price-missing": (warning) =>
    `${warning.supplierName ? `у ${warning.supplierName} ` : ""}товар є в наявності, але без ціни, тож ціну не змінено`,
  "price-rule-invalid": (warning) =>
    `правило ціни (${warning.priceRule ? ruleText(warning.priceRule, warning.supplierPrice) : "?"}) дає ціну не більшу за нуль або завелику, тож ціну не змінено; виправте правило`,
  "other-supplier-stale": (warning) => {
    const what = [warning.held?.stock ? "наявність" : null, warning.held?.price ? "ціну" : null].filter(Boolean).join(" і ");
    const who = (warning.staleSources ?? [])
      .map((source) => `${supplierName(source)}${STALE_TEXT[source.reason] ? ` — ${STALE_TEXT[source.reason]}` : ""}`)
      .join("; ");
    return `немає свіжих даних іншого прив'язаного постачальника (${who}), тож ${what || "товар"} не змінено`;
  },
  "supplier-item-changed": () => "прив'язка або ідентифікатор позиції постачальника змінилися під час обходу, товар залишено без змін",
  "product-changed": () => "товар змінився під час обходу (замовлення чи редагування), перевірю наступного разу",
  "product-busy": () => "товар був зайнятий замовленням, перевірю наступного разу",
  "product-missing": () => "товару вже немає в каталозі",
  "restock-held": (warning) =>
    `товар знято з продажу командою 🚫 у замовленні, наявність не повертається до ${heldUntilText(warning.until)}`,
  "min-margin-fixed": (warning) =>
    `фіксована ціна ${amount(warning.fixedPrice)} грн дає маржу ${percent(warning.marginPercent)}% при закупці ${amount(warning.cost)} грн, менше за мінімум ${percent(warning.minMarginPercent)}%; фіксовану ціну не змінюю${warning.floorPrice ? `, мінімальна ціна ${amount(warning.floorPrice)} грн` : ""}`,
  "stock-rows-differ": () => "версії товару (мови, чернетка й опублікований) мають різну наявність, наявність не змінено",
};

const CRAWL_WARNING_TEXT = {
  "dealer-credentials-missing": () =>
    "ціни закупки не прочитано: не задано STORM_DEALER_EMAIL або STORM_DEALER_PASSWORD, закупка лишається попередня",
  "dealer-login-failed": (warning) =>
    `не вдалося увійти в дилерський кабінет постачальника (${warning.detail ?? "кабінет не прийняв вхід"}), закупка лишається попередня`,
  "dealer-listing-failed": (warning) =>
    `ціни закупки прочитано не з усіх лістингів (${warning.detail ?? warning.message}), для решти закупка лишається попередня`,
  "kalyanchik-dealer-listing-incomplete": (warning) =>
    `не вдалося прочитати всі дилерські ціни Kalyanchik${warning.detail ? ` (${warning.detail})` : ""}, для цих товарів лишається попередня закупка`,
  "kalyanchik-retail-price-rejected": (warning) => {
    const names = warning.names.map((name) => shorten(name)).join(", ");
    if (warning.dealerRrpRejected) return `у Kalyanchik дилерські ціни для ${warning.count} товарів (${names}) збіглися з роздрібними або дорівнювали РРЦ чи перевищили її. Закупка лишається попередня. За потреби задайте її вручну`;
    return `у Kalyanchik дилерська ціна збігається з РРЦ для ${warning.count} товарів (${names}). Закупка лишається попередня. За потреби задайте її вручну`;
  },
  "dealer-cost-missing": (warning) =>
    `${warning.count} прив'язаних товарів у наявності цього разу без дилерської ціни, для них лишається попередня закупка`,
  "dealer-costs-failed": (warning) => `ціни закупки не прочитано через помилку (${warning.message}), закупка лишається попередня`,
};

const crawlWarningLines = (result) =>
  (result.crawl?.warnings ?? []).map((warning) =>
    `• ${CRAWL_WARNING_TEXT[warning.code]?.(warning) ?? warning.message ?? warning.code}`
  );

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
    const reason = item.retailInvalid
      ? "роздрібну ціну (РРЦ) не підтверджено, ціну й наявність не змінено"
      : "картку постачальника не вдалося відкрити, ціну й наявність не перевірено";
    lines.push(`• ${item.name || item.externalId}: ${reason}${item.url ? ` — ${item.url}` : ""}`);
  }
  for (const item of excluded.filter((entry) => entry.reason === "page-not-read-this-run" && !stale.has(entry.documentId))) {
    lines.push(`• ${item.name || item.externalId}: дані постачальника цього разу не оновлено (наприклад, товар прив'язали під час обходу), ціну й наявність не змінено, перевірю наступного обходу${item.url ? ` — ${item.url}` : ""}`);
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

const MIGRATION_PROBLEM_TEXT = {
  "different-items": "версії товару (мови, чернетка й опублікований) прив'язані до різних товарів постачальника",
  "different-options": "версії товару (мови, чернетка й опублікований) мають різні кольори постачальника",
};

const migrationLines = (result) =>
  (result.linkMigrationProblems ?? []).map((problem) => {
    const why = MIGRATION_PROBLEM_TEXT[problem.code] ?? `помилка: ${problem.message ?? problem.code}`;
    return `• ${problem.productName || problem.product}: не вдалося перенести прив'язку до постачальника (${why}) — прив'яжіть вручну через supplier_watch_link`;
  });

const UNUSED_TEXT = {
  "supplier-report-mode": "постачальник у режимі звіту",
  "supplier-disabled": "постачальника вимкнено",
};

const unusedLine = (supplier) =>
  supplier.reason === "item-ignored"
    ? `• ${supplierName(supplier)}: товари в ручному ігнорі не враховано для ${supplier.products} прив'язаних товарів`
    : `• ${supplierName(supplier)}: ${UNUSED_TEXT[supplier.reason] ?? supplier.reason}, його дані не враховано для ${supplier.products} прив'язаних товарів`;

const unusedLines = (result) => (result.apply?.unusedSuppliers ?? []).map(unusedLine);

const errorLines = (result) =>
  watchesOf(result).flatMap((watch) =>
    watch.errors.map((error) => {
      const where = error.url ? ` ${error.url}` : "";
      return `• ${watch.watch.title || watch.watch.documentId}:${where} — ${error.message ?? error.code}`;
    })
  );

const ownStockLines = (result) => {
  const count = Number(result.apply?.ownStockProducts) || 0;
  return count > 0 ? [`${count} товарів на нашому складі — не перевіряються`] : [];
};

const purchaseLines = (changes, wouldChange) => {
  const count = new Set(changes.filter((change) => change.field === "purchasePrice").map((change) => change.productDocumentId)).size;
  if (count === 0) return [];
  return [wouldChange ? `Закупку з цін постачальника було б оновлено в ${count} товарів` : `Закупку з цін постачальника оновлено в ${count} товарів`];
};

const BIG_COST_MOVE = 0.3;

const bigCostMoves = (changes) =>
  changes.filter((change) => {
    const from = Number(change.from);
    return change.field === "purchasePrice" && from > 0 && Math.abs(Number(change.to) - from) / from > BIG_COST_MOVE;
  });

const ruleLines = (result) => {
  const count = Number(result.apply?.ruleProducts) || 0;
  return count > 0 ? [`${count} товарів з власним правилом ціни`] : [];
};

const isQuiet = (result, sections) =>
  result.status === "ok" && result.crawl?.missesCounted !== false && sections.every((lines) => lines.length === 0);

const formatRunReport = (result) => {
  const name = result.supplier?.name || result.supplier?.documentId || "постачальник";
  const changes = result.apply?.changes ?? [];
  const wouldChange = result.mode !== "apply" || (result.status === "blocked" && !result.apply?.written);
  const shown = wouldChange ? changes : changes.filter((change) => change.status === "applied");
  const prices = changeLines(shown, "price", (change) => !isRuleChange(change) && !isMarginChange(change));
  const rulePrices = changeLines(shown, "price", isRuleChange);
  const marginPrices = changeLines(shown, "price", isMarginChange);
  const costMoves = bigCostMoves(shown).map((change) => `• ${changeText(change)}`);
  const stocks = changeLines(shown, "numberOf");
  const unwritten = wouldChange ? [] : unwrittenLines(changes.filter((change) => change.status !== "applied"));
  const fresh = collect(result, "newItems").map((item) => itemLine(item, { price: true }));
  const gone = collect(result, "goneItems").map((item) => `${itemLine(item)} — ${goneMarker(item, result, wouldChange)}`);
  const returned = collect(result, "returnedItems").map((item) => itemLine(item));
  const warnings = warningLines(result);
  const crawlWarnings = crawlWarningLines(result);
  const errors = errorLines(result);
  const migration = migrationLines(result);

  if (isQuiet(result, [prices, rulePrices, marginPrices, costMoves, stocks, unwritten, fresh, gone, returned, warnings, crawlWarnings, errors, migration])) {
    const listed = watchesOf(result).reduce((sum, watch) => sum + watch.counts.listed, 0);
    return [`${name}: змін немає, переглянуто ${listed} товарів постачальника.`, ...ownStockLines(result), ...ruleLines(result), ...purchaseLines(shown, wouldChange)];
  }
  return [
    `Моніторинг постачальника: ${name}`,
    `Режим: ${result.mode === "apply" ? "застосування змін" : "лише звіт, у каталозі нічого не змінено"}`,
    ...statusLines(result),
    ...ownStockLines(result),
    ...ruleLines(result),
    ...purchaseLines(shown, wouldChange),
    ...section("Правила", watchLines(result)),
    ...section(wouldChange ? "Ціни, які було б змінено" : "Змінено ціни", prices),
    ...section(wouldChange ? "Ціни за правилами, які було б змінено" : "Змінено ціни за правилами", rulePrices),
    ...fullSection(wouldChange ? "Ціни, які було б піднято до мінімальної маржі" : "Піднято до мінімальної маржі", marginPrices),
    ...section(wouldChange ? "Закупка, яка змінилася б більш ніж на 30%" : "Закупка змінилася більш ніж на 30%", costMoves),
    ...section(wouldChange ? "Наявність, яку було б змінено" : "Змінено наявність", stocks),
    ...section("Не змінено", unwritten),
    ...section("Нові товари", fresh),
    ...section("Зникли в постачальника", gone),
    ...section("Знову з'явились у постачальника", returned),
    ...section("Попередження", warnings, crawlWarnings),
    ...section("Помилки", errors),
    ...section("Не враховано", unusedLines(result)),
    ...fullSection("Прив'язки, які не вдалося перенести", migration),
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
