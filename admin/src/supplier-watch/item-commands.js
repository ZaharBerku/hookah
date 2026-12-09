"use strict";

const { ADAPTER_NAMES, getAdapter } = require("./adapters");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID } = require("./content-types");
const { productsByItem } = require("./links");
const { brandKey, ineligibilityReasons, toList } = require("./rules");

const PRODUCT_UID = "api::product.product";
const MAX_ECHO_LENGTH = 60;
const MAX_BRAND_LENGTH = 60;
const LANGUAGE_PREFIX = /^\/(?:uk|ru)(?=\/|$)/i;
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

const shorten = (text) => (text.length > MAX_ECHO_LENGTH ? `${text.slice(0, MAX_ECHO_LENGTH)}…` : text);

const reasonText = (reason) => REASON_TEXT[reason?.code]?.(reason.value ?? null) ?? reason?.code ?? null;

const hostOf = (baseUrl) => new URL(baseUrl).hostname.replace(/^www\./, "");

const urlArgument = (args) => {
  const token = String(args ?? "").trim().split(/\s+/)[0]?.replace(/^<|>$/g, "") ?? "";
  if (!token) return null;
  return /^https?:\/\//i.test(token) ? token : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(token) ? `https://${token}` : null;
};

const withoutLanguage = (raw) => {
  try {
    const url = new URL(raw);
    if (!LANGUAGE_PREFIX.test(url.pathname)) return null;
    url.pathname = url.pathname.replace(LANGUAGE_PREFIX, "") || "/";
    return url.href;
  } catch {
    return null;
  }
};

const acceptedUrl = (adapter, raw) => {
  for (const candidate of [raw, withoutLanguage(raw)]) {
    if (!candidate) continue;
    try {
      return adapter.normalizeUrl(candidate);
    } catch {}
  }
  return null;
};

const supplierLabel = (supplier) => supplier?.name || supplier?.documentId || "постачальник";

const itemLabel = (item) => `${item.name || item.url || item.externalId} (${supplierLabel(item.supplier)})`;

/** The supplier item a product URL points at, or a reply explaining why there is none. */
const findItemByUrl = async (strapi, args, command) => {
  const raw = urlArgument(args);
  if (!raw) return { reply: `Надішліть посилання на товар постачальника: /${command} https://…` };
  const suppliers = await strapi.db.query(SUPPLIER_UID).findMany({
    select: ["id", "documentId", "name", "adapter"],
    where: { adapter: { $in: ADAPTER_NAMES } },
    orderBy: { id: "asc" },
  });
  const accepted = new Map();
  for (const name of ADAPTER_NAMES) {
    const url = acceptedUrl(getAdapter(name), raw);
    if (url) accepted.set(name, url);
  }
  if (accepted.size === 0) {
    const hosts = ADAPTER_NAMES.map((name) => hostOf(getAdapter(name).baseUrl)).join(", ");
    return { reply: `Це не посилання на товар постачальника: ${shorten(raw)}. Підтримуються сайти: ${hosts}.` };
  }
  const candidates = suppliers.filter((supplier) => accepted.has(supplier.adapter));
  if (candidates.length === 0) return { reply: `Постачальника з сайтом ${new URL(raw).hostname} у моніторингу немає.` };

  const find = (where) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findOne({
      select: ITEM_FIELDS,
      where,
      populate: { supplier: { select: ["id", "documentId", "name"] }, watch: { select: WATCH_FIELDS } },
      orderBy: { id: "asc" },
    });
  for (const supplier of candidates) {
    const item = await find({ supplier: { id: supplier.id }, url: accepted.get(supplier.adapter) });
    if (item) return { item };
  }
  for (const supplier of candidates) {
    const externalId = getAdapter(supplier.adapter).externalIdFromUrl?.(accepted.get(supplier.adapter)) ?? null;
    if (!externalId) continue;
    const item = await find({ supplier: { id: supplier.id }, externalId });
    if (item) return { item };
  }
  return { reply: `Не знайшов такого товару серед товарів постачальників: ${shorten(raw)}. Моніторинг ще не бачив його в лістингах.` };
};

const linkedProducts = async (strapi, item) => {
  const documentIds = [...((await productsByItem(strapi, [item.id])).get(item.id) ?? [])];
  if (documentIds.length === 0) return [];
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["id", "documentId", "locale", "name", "publishedAt"],
    where: { documentId: { $in: documentIds } },
    orderBy: { id: "asc" },
  });
  const products = new Map();
  for (const row of rows) {
    const product = products.get(row.documentId) ?? { documentId: row.documentId, name: null, published: false };
    if (row.name && (!product.name || row.locale === "uk")) product.name = row.name;
    if (row.publishedAt) product.published = true;
    products.set(row.documentId, product);
  }
  return [...products.values()];
};

const productLines = (products) =>
  products.map((product) => `• ${product.name || product.documentId} — ${product.published ? "опубліковано" : "не опубліковано"}`);

const linkedNote = (products) => [
  "Він пов'язаний з нашими товарами, їх я не змінював:",
  ...productLines(products),
  "Зв'язок лишився, тож ціна й наявність цих товарів і далі оновлюються з нього. Якщо їх треба прибрати з магазину, зніміть їх з публікації або приберіть зв'язок в адмінці.",
];

const updateItem = (strapi, item, data) => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data });

const isPersonIgnored = (item) => item.state === "ignored" && item.ignoredBy !== "rule";

const ignore = async (strapi, args) => {
  const { item, reply } = await findItemByUrl(strapi, args, "ignore");
  if (!item) return reply;
  const label = itemLabel(item);
  const lines = [];
  if (isPersonIgnored(item) || (item.state === "gone" && item.stateBeforeGone === "ignored")) {
    lines.push(`Вже в ігнорі: ${label}. Нічого не змінював.`);
  } else if (item.state === "gone") {
    await updateItem(strapi, item, { stateBeforeGone: "ignored" });
    lines.push(`Проігнорував: ${label}. Зараз його немає в лістингах постачальника; коли повернеться, лишиться в ігнорі.`);
  } else if (item.state === "ignored") {
    await updateItem(strapi, item, { state: "ignored", ignoredBy: "person" });
    lines.push(`Проігнорував: ${label}. Раніше його ігнорувало правило, тепер ігнор ручний і лишиться, навіть якщо правило зміниться.`);
  } else {
    await updateItem(strapi, item, { state: "ignored", ignoredBy: "person" });
    lines.push(`Проігнорував: ${label}. Як новий товар у магазин він більше не потрапить.`);
  }
  const products = await linkedProducts(strapi, item);
  if (products.length > 0) lines.push(...linkedNote(products));
  return lines.join("\n");
};

const ruleReasons = (item) => (Array.isArray(item.lastChange?.ignoredReasons) ? item.lastChange.ignoredReasons : []);

const unignore = async (strapi, args) => {
  const { item, reply } = await findItemByUrl(strapi, args, "unignore");
  if (!item) return reply;
  const label = itemLabel(item);
  if (item.state === "ignored" && item.ignoredBy === "rule") {
    const reasons = ruleReasons(item).map(reasonText).filter(Boolean);
    const why = reasons.length > 0 ? `: ${reasons.join("; ")}` : "";
    return `${label} ігнорує правило${why}. Нічого не змінював; щоб повернути товар, змініть правило в налаштуваннях моніторингу.`;
  }
  const goneIgnored = item.state === "gone" && item.stateBeforeGone === "ignored";
  if (!isPersonIgnored(item) && !goneIgnored) return `${label} не в ігнорі. Нічого не змінював.`;

  const products = await linkedProducts(strapi, item);
  const next = products.length > 0 ? "linked" : "new";
  if (goneIgnored) {
    await updateItem(strapi, item, { stateBeforeGone: next });
    return `Зняв ігнор: ${label}. Зараз його немає в лістингах постачальника; коли повернеться, буде в роботі.`;
  }
  await updateItem(strapi, item, { state: next });
  const lines = [`Зняв ігнор: ${label}. Тепер стан ${next === "linked" ? "linked (пов'язаний з нашими товарами)" : "new"}.`];
  const settings = (await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst()) ?? {};
  const reasons = next === "new" ? ineligibilityReasons(item, { watch: item.watch ?? {}, settings }).map(reasonText).filter(Boolean) : [];
  if (reasons.length > 0) lines.push(`Але під правило він підпадає, тож наступна перевірка знову його проігнорує: ${reasons.join("; ")}.`);
  return lines.join("\n");
};

const brandArgument = (args) => String(args ?? "").trim().replace(/\s+/g, " ");

const loadBannedBrands = async (strapi) => {
  const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
  const raw = settings?.bannedBrands;
  return { settings, entries: Array.isArray(raw) ? raw : toList(raw) };
};

const entryName = (entry) => (typeof entry === "string" ? entry.trim() : typeof entry?.name === "string" ? entry.name.trim() : "");

const saveBannedBrands = (strapi, settings, entries) =>
  strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({ documentId: settings.documentId, data: { bannedBrands: entries } });

const ban = async (strapi, args) => {
  const brand = brandArgument(args);
  if (!brandKey(brand)) return "Напишіть бренд: /ban назва";
  if (brand.length > MAX_BRAND_LENGTH) return `Задовга назва бренду, до ${MAX_BRAND_LENGTH} символів.`;
  const { settings, entries } = await loadBannedBrands(strapi);
  if (!settings) return "Налаштувань моніторингу ще немає, бренд не додано.";
  const key = brandKey(brand);
  const existing = entries.map(entryName).find((name) => name && brandKey(name) === key);
  const count = entries.filter((entry) => entryName(entry)).length;
  if (existing) return `«${existing}» вже в заборонених брендах (усього ${count}). Нічого не змінював.`;
  await saveBannedBrands(strapi, settings, [...entries, brand]);
  return [
    `Додав «${brand}» до заборонених брендів (усього ${count + 1}).`,
    "Діє для всіх постачальників з наступної перевірки: товари цього бренду йтимуть в ігнор. Наші товари, вже пов'язані з постачальником, не змінюються.",
  ].join("\n");
};

const unban = async (strapi, args) => {
  const brand = brandArgument(args);
  if (!brandKey(brand)) return "Напишіть бренд: /unban назва";
  const { settings, entries } = await loadBannedBrands(strapi);
  const key = brandKey(brand);
  const kept = entries.filter((entry) => brandKey(entryName(entry)) !== key);
  if (!settings || kept.length === entries.length) {
    const names = entries.map(entryName).filter(Boolean);
    return `«${shorten(brand)}» немає в заборонених брендах. ${names.length > 0 ? `Зараз там: ${names.join(", ")}.` : "Список порожній."}`;
  }
  const removed = entries.map(entryName).filter((name) => name && brandKey(name) === key);
  await saveBannedBrands(strapi, settings, kept);
  const left = kept.filter((entry) => entryName(entry)).length;
  return `Прибрав «${removed.join("», «")}» із заборонених брендів (лишилось ${left}). Діє з наступної перевірки.`;
};

module.exports = { ban, findItemByUrl, ignore, unban, unignore };
