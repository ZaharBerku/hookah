"use strict";

const { ADAPTER_NAMES, getAdapter } = require("./adapters");
const { PRODUCT_UID, SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID } = require("./content-types");
const { isPersonIgnored } = require("./freshness");
const { productsByItem } = require("./links");
const { LIST_CAP, capped, shorten } = require("./report");
const { brandKey, findBrand, ineligibilityReasons, toList } = require("./rules");

const MAX_BRAND_LENGTH = 60;
const MIN_BRAND_KEY_LENGTH = 3;
const ID_CHUNK = 500;
const LANGUAGE_PREFIX = /^\/(?:uk|ru)(?=\/|$)/i;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}»"'…]+$/u;
const GENERIC_WORDS = new Set(["hookah", "hookahs", "кальян", "кальяни", "кальяны", "кальянів", "shisha", "shishas"].map(brandKey));
const ITEM_FIELDS = ["id", "documentId", "externalId", "url", "name", "brand", "inStock", "state", "ignoredBy", "stateBeforeGone", "lastChange"];
const WATCH_FIELDS = ["listingUrl", "includeBrands", "excludeBrands", "requireInStock", "trackNew"];

const REASON_TEXT = {
  "banned-brand": (value) => `заборонений бренд ${value}`,
  "brand-in-stock-only": (value) => `бренд ${value} беремо лише в наявності, а товару немає`,
  "banned-category": (value) => `заборонена категорія ${value}`,
  "brand-not-included": (value) => (value ? `бренд ${value} не з тих, за якими стежимо` : "бренд не з тих, за якими стежимо"),
  "brand-excluded": (value) => `бренд ${value} виключено в цьому лістингу`,
  "out-of-stock": () => "немає в наявності, а лістинг бере лише наявні",
  "not-tracking-new": () => "лістинг не стежить за новими товарами",
};

const reasonText = (reason) => REASON_TEXT[reason?.code]?.(reason.value ?? null) ?? reason?.code ?? null;

const hostOf = (baseUrl) => new URL(baseUrl).hostname.replace(/^www\./, "");

const chunks = (values) => {
  const result = [];
  for (let index = 0; index < values.length; index += ID_CHUNK) result.push(values.slice(index, index + ID_CHUNK));
  return result;
};

const urlArgument = (args) => {
  const first = String(args ?? "").trim().split(/\s+/)[0] ?? "";
  const token = first.replace(/^[<(\[«"']+/u, "").replace(TRAILING_PUNCTUATION, "").replace(/>$/, "").replace(TRAILING_PUNCTUATION, "");
  if (!token) return null;
  return /^https?:\/\//i.test(token) ? token : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(token) ? `https://${token}` : null;
};

/** The URLs a stored item may have for this link: without the language prefix, with and without the query. */
const lookupUrls = (adapter, raw) => {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return [];
  }
  url.hash = "";
  url.pathname = url.pathname.replace(LANGUAGE_PREFIX, "") || "/";
  const withQuery = url.href;
  url.search = "";
  const urls = [];
  for (const candidate of [url.href, withQuery]) {
    try {
      const normalized = adapter.normalizeUrl(candidate);
      if (!urls.includes(normalized)) urls.push(normalized);
    } catch {}
  }
  return urls;
};

const supplierLabel = (supplier) => supplier?.name || supplier?.documentId || "постачальник";

const itemLabel = (item) => `${item.name || item.url || item.externalId} (${supplierLabel(item.supplier)})`;

/**
 * The supplier items a product URL points at, or a reply explaining why there are none. Items that are not
 * gone win over gone ones; several items with the same URL are all returned.
 */
const findItemsByUrl = async (strapi, args, command) => {
  const raw = urlArgument(args);
  if (!raw) return { reply: `Надішліть посилання на товар постачальника: /${command} https://…` };
  const accepted = new Map();
  for (const name of ADAPTER_NAMES) {
    const urls = lookupUrls(getAdapter(name), raw);
    if (urls.length > 0) accepted.set(name, urls);
  }
  if (accepted.size === 0) {
    const hosts = ADAPTER_NAMES.map((name) => hostOf(getAdapter(name).baseUrl)).join(", ");
    return { reply: `Це не посилання на товар постачальника: ${shorten(raw)}. Підтримуються сайти: ${hosts}.` };
  }
  const suppliers = await strapi.db.query(SUPPLIER_UID).findMany({
    select: ["id", "documentId", "name", "adapter"],
    where: { adapter: { $in: [...accepted.keys()] } },
    orderBy: { id: "asc" },
  });
  if (suppliers.length === 0) return { reply: `Постачальника з сайтом ${new URL(raw).hostname} у моніторингу немає.` };

  const find = (supplier, where) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findMany({
      select: ITEM_FIELDS,
      where: { supplier: { id: supplier.id }, ...where },
      populate: { supplier: { select: ["id", "documentId", "name"] }, watch: { select: WATCH_FIELDS } },
      orderBy: { id: "asc" },
    });
  let items = [];
  for (const supplier of suppliers) items.push(...(await find(supplier, { url: { $in: accepted.get(supplier.adapter) } })));
  if (items.length === 0) {
    for (const supplier of suppliers) {
      const externalId = getAdapter(supplier.adapter).externalIdFromUrl?.(accepted.get(supplier.adapter)[0]) ?? null;
      if (externalId) items.push(...(await find(supplier, { externalId })));
    }
  }
  if (items.length === 0) return { reply: `Не знайшов товар з таким посиланням: ${shorten(raw)}.` };
  const live = items.filter((item) => item.state !== "gone");
  return { items: live.length > 0 ? live : items };
};

const linkedProducts = async (strapi, items) => {
  const byItem = await productsByItem(strapi, items.map((item) => item.id));
  const documentIds = [...new Set([...byItem.values()].flatMap((set) => [...set]))];
  const products = new Map();
  for (const ids of chunks(documentIds)) {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["id", "documentId", "locale", "name", "publishedAt"],
      where: { documentId: { $in: ids } },
      orderBy: { id: "asc" },
    });
    for (const row of rows) {
      const product = products.get(row.documentId) ?? { documentId: row.documentId, name: null, published: false, firstId: row.id };
      if (row.name && (!product.name || row.locale === "uk")) product.name = row.name;
      if (row.publishedAt) product.published = true;
      products.set(row.documentId, product);
    }
  }
  return [...products.values()].sort((a, b) => a.firstId - b.firstId);
};

const productLines = (products) =>
  capped(products.map((product) => `• ${product.name || product.documentId} — ${product.published ? "опубліковано" : "не опубліковано"}`));

const ignoredLinkNote = (products) => [
  "Він пов'язаний з нашими товарами:",
  ...productLines(products),
  "Тепер цей товар постачальника не впливає на ціну й наявність наших товарів. Якщо наш товар прив'язаний ще й до іншого постачальника, з наступної перевірки ціну й наявність визначає той постачальник; товари без інших прив'язок лишаються як є. Самі товари я не змінював і з публікації не знімав; якщо їх треба прибрати, зніміть їх з публікації в адмінці.",
];

const updateItem = (strapi, item, data) => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data });

const manyHeader = (items) =>
  items.length > 1 ? [`Цьому посиланню відповідає кілька товарів постачальників (${items.length}), виконую для кожного:`] : [];

const ignoreOne = async (strapi, item) => {
  const label = itemLabel(item);
  if (isPersonIgnored(item)) return `Вже в ігнорі: ${label}. Нічого не змінював.`;
  if (item.state === "gone") {
    await updateItem(strapi, item, { stateBeforeGone: "ignored" });
    return `Проігнорував: ${label}. Зараз його немає в лістингах постачальника; коли повернеться, лишиться в ігнорі.`;
  }
  await updateItem(strapi, item, { state: "ignored", ignoredBy: "person" });
  if (item.state === "ignored") {
    return `Проігнорував: ${label}. Раніше його ігнорувало правило, тепер ігнор ручний і лишиться, навіть якщо правило зміниться.`;
  }
  return `Проігнорував: ${label}. Як новий товар у магазин він більше не потрапить.`;
};

const ignore = async (strapi, args) => {
  const { items, reply } = await findItemsByUrl(strapi, args, "ignore");
  if (!items) return [reply];
  const lines = manyHeader(items);
  for (const item of items) lines.push(await ignoreOne(strapi, item));
  const products = await linkedProducts(strapi, items);
  if (products.length > 0) lines.push(...ignoredLinkNote(products));
  return lines;
};

const ruleReasons = (item) => (Array.isArray(item.lastChange?.ignoredReasons) ? item.lastChange.ignoredReasons : []);

const unignoreOne = async (strapi, item, settings) => {
  const label = itemLabel(item);
  if (item.state === "ignored" && item.ignoredBy === "rule") {
    const reasons = ruleReasons(item).map(reasonText).filter(Boolean);
    const why = reasons.length > 0 ? `: ${reasons.join("; ")}` : "";
    return [`${label} ігнорує правило${why}. Нічого не змінював; щоб повернути товар, змініть правило в налаштуваннях моніторингу.`];
  }
  if (!isPersonIgnored(item)) return [`${label} не в ігнорі. Нічого не змінював.`];

  const linked = (await productsByItem(strapi, [item.id])).has(item.id);
  const next = linked ? "linked" : "new";
  if (item.state === "gone") {
    await updateItem(strapi, item, { stateBeforeGone: next });
    return [
      linked
        ? `Зняв ігнор: ${label}. Зараз його немає в лістингах постачальника, тож з наступної перевірки він знову рахується як «немає в наявності»: пов'язані наші товари отримають наявність 0, якщо їх немає в інших постачальників.`
        : `Зняв ігнор: ${label}. Зараз його немає в лістингах постачальника; коли повернеться, буде в роботі.`,
    ];
  }
  await updateItem(strapi, item, { state: next });
  if (linked) {
    return [
      `Зняв ігнор: ${label}. Тепер стан linked (пов'язаний з нашими товарами).`,
      "З наступної перевірки ціна й наявність пов'язаних товарів знову враховують цей товар постачальника.",
    ];
  }
  const lines = [`Зняв ігнор: ${label}. Тепер стан new.`];
  const reasons = ineligibilityReasons(item, { watch: item.watch ?? {}, settings }).map(reasonText).filter(Boolean);
  if (reasons.length > 0) lines.push(`Але під правило він підпадає, тож наступна перевірка знову його проігнорує: ${reasons.join("; ")}.`);
  return lines;
};

const unignore = async (strapi, args) => {
  const { items, reply } = await findItemsByUrl(strapi, args, "unignore");
  if (!items) return [reply];
  const settings = (await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst()) ?? {};
  const lines = manyHeader(items);
  for (const item of items) lines.push(...(await unignoreOne(strapi, item, settings)));
  return lines;
};

const brandArguments = (args) =>
  String(args ?? "")
    .split(/[,;]/)
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter(Boolean);

const loadBannedBrands = async (strapi) => {
  const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
  const raw = settings?.bannedBrands;
  return { settings, entries: Array.isArray(raw) ? raw : toList(raw) };
};

const entryName = (entry) => (typeof entry === "string" ? entry.trim() : typeof entry?.name === "string" ? entry.name.trim() : "");

const entryCount = (entries) => entries.filter((entry) => entryName(entry)).length;

const saveBannedBrands = (strapi, settings, entries) =>
  strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({ documentId: settings.documentId, data: { bannedBrands: entries } });

const listText = (names) => {
  const shown = names.slice(0, LIST_CAP).join(", ");
  return names.length > LIST_CAP ? `${shown} і ще ${names.length - LIST_CAP}` : shown;
};

/** How many supplier items that are not gone each brand matches, by brand or name, as the rules match. */
const countItemsByBrand = async (strapi, brands) => {
  const counts = new Map(brands.map((brand) => [brand, 0]));
  let lastId = 0;
  for (;;) {
    const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({
      select: ["id", "brand", "name"],
      where: { id: { $gt: lastId }, state: { $ne: "gone" } },
      orderBy: { id: "asc" },
      limit: ID_CHUNK,
    });
    for (const row of rows) {
      const texts = [row.brand, row.name].filter(Boolean);
      for (const brand of brands) if (findBrand(texts, [brand])) counts.set(brand, counts.get(brand) + 1);
    }
    if (rows.length < ID_CHUNK) return counts;
    lastId = rows.at(-1).id;
  }
};

const ban = async (strapi, args) => {
  const brands = brandArguments(args);
  if (brands.length === 0) return ["Напишіть бренд: /ban назва (кілька — через кому)"];
  const { settings, entries } = await loadBannedBrands(strapi);
  if (!settings) return ["Налаштувань моніторингу ще немає, бренд не додано."];
  const kept = [...entries];
  const added = [];
  const lines = [];
  for (const brand of brands) {
    const key = brandKey(brand);
    if (brand.length > MAX_BRAND_LENGTH) lines.push(`«${shorten(brand)}» не додав: задовга назва, до ${MAX_BRAND_LENGTH} символів.`);
    else if (key.length < MIN_BRAND_KEY_LENGTH) {
      lines.push(`«${brand}» не додав: закоротко, потрібно щонайменше ${MIN_BRAND_KEY_LENGTH} літери чи цифри.`);
    } else if (GENERIC_WORDS.has(key)) {
      lines.push(`«${brand}» не додав: це назва категорії, а не бренд, під неї підпали б усі товари.`);
    } else {
      const existing = kept.map(entryName).find((name) => name && brandKey(name) === key);
      if (existing) lines.push(`«${existing}» вже в заборонених брендах.`);
      else {
        kept.push(brand);
        added.push(brand);
      }
    }
  }
  if (added.length === 0) return [...lines, `Нічого не змінював (заборонених брендів ${entryCount(kept)}).`];
  await saveBannedBrands(strapi, settings, kept);
  const counts = await countItemsByBrand(strapi, added);
  return [
    ...added.map((brand) => `Додав «${brand}» до заборонених брендів; зараз у постачальників товарів цього бренду: ${counts.get(brand)}.`),
    ...lines,
    `Усього заборонених брендів: ${entryCount(kept)}. Діє для всіх постачальників з наступної перевірки: нові товари цих брендів йтимуть в ігнор. Наші товари, вже пов'язані з постачальником, не змінюються.`,
  ];
};

const unban = async (strapi, args) => {
  const brands = brandArguments(args);
  if (brands.length === 0 || brands.every((brand) => !brandKey(brand))) return ["Напишіть бренд: /unban назва (кілька — через кому)"];
  const { settings, entries } = await loadBannedBrands(strapi);
  let kept = [...entries];
  const removed = [];
  const missing = [];
  for (const brand of brands) {
    const key = brandKey(brand);
    const matched = kept.filter((entry) => key && brandKey(entryName(entry)) === key);
    if (matched.length === 0) missing.push(brand);
    else {
      removed.push(...matched.map(entryName));
      kept = kept.filter((entry) => !matched.includes(entry));
    }
  }
  const lines = [];
  if (settings && removed.length > 0) {
    await saveBannedBrands(strapi, settings, kept);
    lines.push(`Прибрав «${removed.join("», «")}» із заборонених брендів (лишилось ${entryCount(kept)}). Діє з наступної перевірки.`);
  }
  if (missing.length > 0 || !settings) {
    const names = kept.map(entryName).filter(Boolean);
    const now = names.length > 0 ? `Зараз там: ${listText(names)}.` : "Список порожній.";
    lines.push(`Немає в заборонених брендах: ${listText((missing.length > 0 ? missing : brands).map((brand) => shorten(brand)))}. ${now}`);
  }
  return lines;
};

module.exports = { ban, findItemsByUrl, ignore, unban, unignore };
