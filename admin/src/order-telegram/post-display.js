"use strict";

const { isDeepStrictEqual } = require("node:util");
const { lineAmountsKop, packingKopOf } = require("../api/order/utils/order-amounts");
const { MAX_COMPOSITE_ID_LENGTH, MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } = require("../api/order/utils/order-limits");
const { TEXT_MAX } = require("./texts");

const MAX_SNAPSHOT_POSTS = MAX_ORDER_ITEMS + 2;
const TOTAL_VALUE = / (\d+) \D+$/;
const MONEY_VALUE = / (\d+(?:\.\d{1,2})?) \D+$/;
const exactAmount = (value) => {
  const kop = Math.round(value * 100);
  return Number.isSafeInteger(kop) && kop >= 0 && kop / 100 === value;
};
const formatAmount = (value) => Number.isInteger(value) ? String(value) : value.toFixed(2);
const readAmount = (row, pattern) => Number(row?.match(pattern)?.[1]);

const keycap = (number) =>
  String(number)
    .split("")
    .map((digit) => `${digit}️⃣`)
    .join("");

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

const escapeName = (name) =>
  String(name ?? "").replace(/[&<>]/g, (char) => HTML_ESCAPES[char]);

const record = (value, size) => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).length === size;
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const productId = (value) => value === null || (positive(value) && value <= 2147483647);
const validPromo = ({ promoPricing: promo, price, discount }) => {
  if (!record(promo, 2)) return false;
  const { status, packingKop } = promo;
  if (status !== "cost") return (status === "regular" || status === "fallback") && packingKop === 0;
  return discount === 0 && price > 0 && exactAmount(price) && Number.isSafeInteger(packingKop) && packingKop >= 0;
};
const validPrice = ({ salePricing, promoPricing, price, discount }) =>
  record(salePricing, 3) && typeof salePricing.exact === "boolean" &&
  [salePricing.unitKop, salePricing.baseKop].every((value) => Number.isSafeInteger(value) && value >= 0) &&
  (promoPricing?.status !== "cost" || (salePricing.exact && discount === 0 && salePricing.unitKop === Math.round(price * 100)));

const validLine = (line, position, costMode, priced) =>
  record(line, 9 + Number(costMode) + Number(priced)) && line.position === position && positive(line.titleLine) &&
  productId(line.id) && (productId(line.odId) || (line.odId === 0 && line.compositeId !== null)) &&
  (line.compositeId === null || (typeof line.compositeId === "string" &&
    line.compositeId.length <= MAX_COMPOSITE_ID_LENGTH && line.compositeId.trim() !== "")) &&
  (line.compositeId !== null || line.odId !== null || line.id !== null) &&
  typeof line.name === "string" && line.name.length <= TEXT_MAX && line.name.trim() !== "" &&
  positive(line.quantity) && line.quantity <= MAX_ITEM_QUANTITY &&
  Number.isFinite(line.price) && line.price >= 0 && line.price <= Number.MAX_SAFE_INTEGER &&
  Number.isFinite(line.discount) && line.discount >= 0 && line.discount <= 100 &&
  (costMode ? validPromo(line) : line.promoPricing === undefined) &&
  (priced ? validPrice(line) : line.salePricing === undefined);

const hasValue = (row, value) => row?.replace(/[^0-9]+$/, "").endsWith(" " + value);

const checkLayout = (rows, line) => {
  const { titleLine, name, position, quantity, price, discount } = line;
  const quantityLine = titleLine + name.split("\n").length;
  const title = rows.slice(titleLine, quantityLine).join("\n");
  const detail = rows[quantityLine + 2];
  const validDetail = line.salePricing
    ? readAmount(detail, MONEY_VALUE) === lineAmountsKop(line).totalKop / 100 &&
      Number(detail?.match(/ (\d+(?:\.\d+)?)%/)?.[1]) === discount
    : line.promoPricing?.status === "cost"
    ? readAmount(detail, MONEY_VALUE) === lineAmountsKop(line).totalKop / 100
    : hasValue(detail, discount);
  const validUnit = line.salePricing
    ? readAmount(rows[quantityLine + 1], MONEY_VALUE) === line.salePricing.unitKop / 100
    : hasValue(rows[quantityLine + 1], price);
  if (!title.trimStart().startsWith(keycap(position) + " ") || !title.endsWith("</b> " + escapeName(name)) ||
      !rows[quantityLine]?.endsWith(" " + quantity) || !validUnit ||
      !validDetail) return null;
  return { ...line, quantityLine };
};

// Only a batch without metadata can use the old HTML parser. Null means invalid.
const readPostDisplay = (posts, firstPart = 1) => {
  if (posts.some((post) => post.snapshotConflict)) return null;
  if (!posts.some((post) => Object.hasOwn(post, "snapshot"))) return undefined;
  if (firstPart !== 1) return null;
  const version = posts[0].snapshot?.version;
  if (![1, 2, 3].includes(version)) return null;
  const priced = version === 3;
  const costMode = version === 2 || (priced && posts.some(({ snapshot }) =>
    Array.isArray(snapshot?.lines) && snapshot.lines.some((line) => line?.promoPricing !== undefined)));
  const exact = costMode || priced;
  const parts = [];
  const lines = [];
  let messageId = 0;
  for (const [index, post] of posts.entries()) {
    const id = post.messageId ?? post.channelMessageId;
    if (!positive(id) || id <= messageId || (post.part !== undefined && post.part !== index + 1)) return null;
    messageId = id;
    if (post.channelMessageId && post.baseText === "" && !Object.hasOwn(post, "snapshot")) continue;
    const { snapshot } = post;
    const text = post.channelMessageId ? post.baseText ?? post.text : post.text;
    if (index !== parts.length || !record(snapshot, 5) || snapshot.version !== version ||
        snapshot.part !== index + 1 || !positive(snapshot.total) || snapshot.total > MAX_SNAPSHOT_POSTS ||
        snapshot.total !== posts[0].snapshot?.total || !Array.isArray(snapshot.lines) ||
        snapshot.lines.length + lines.length > MAX_ORDER_ITEMS || typeof text !== "string" ||
        text.length < 1 || text.length > TEXT_MAX) return null;
    const rows = text.split("\n");
    const items = [];
    for (const line of snapshot.lines) {
      if (!validLine(line, lines.length + 1, costMode, priced)) return null;
      const item = checkLayout(rows, line);
      if (!item || (items.length && item.titleLine !== items.at(-1).quantityLine + 4)) return null;
      items.push(item);
      lines.push(item);
    }
    const { summary } = snapshot;
    if (snapshot.part === snapshot.total) {
      if (!record(summary, exact ? 3 : 2) || !positive(summary.startLine) || summary.totalsLine !== rows.length - 3 ||
          summary.totalsLine < summary.startLine + 2 ||
          (items.length && summary.startLine !== items.at(-1).quantityLine + 5)) return null;
    } else if (summary !== null || (items.length ? items.at(-1).quantityLine + 4 !== rows.length : index !== 0)) {
      return null;
    }
    parts.push({ rows, items, summary });
  }
  if (!lines.length || parts.length !== posts[0].snapshot?.total) return null;
  const { rows, summary } = parts.at(-1);
  if (exact) {
    const packing = packingKopOf(lines);
    if (summary.packingKop !== packing || readAmount(rows[summary.totalsLine - 1], MONEY_VALUE) !== packing / 100 ||
        lines.some(({ promoPricing }) => promoPricing?.packingKop && promoPricing.packingKop !== packing)) return null;
  }
  const totals = [0, 1].map((offset) => readAmount(rows[summary.totalsLine + offset], exact ? MONEY_VALUE : TOTAL_VALUE));
  return totals.every(exact ? exactAmount : Number.isSafeInteger) ? { parts, lines, totals } : null;
};

const numeric = (value) => typeof value === "number" ||
  (typeof value === "string" && value.trim() !== "") ? Number(value) : NaN;
const idOf = (value) => value == null ? null : numeric(value);

const samePricing = (line, item) =>
  numeric(line.price) === numeric(item.price) && numeric(line.discount ?? 0) === numeric(item.discount ?? 0) &&
  isDeepStrictEqual(line.promoPricing, item.promoPricing) && isDeepStrictEqual(line.salePricing, item.salePricing);

const sameIdentifiers = (line, item) => item != null &&
  (line.compositeId || null) === (item.compositeId || null) &&
  idOf(line.id) === idOf(item.id) && idOf(line.odId) === idOf(item.odId);

const sameItem = (line, item) => sameIdentifiers(line, item) &&
  line.name === item.name && samePricing(line, item);

const matchesDisplay = (display, items) => {
  if (!display || !Array.isArray(items) || items.length < display.lines.length) return false;
  return items.every((item, i) => {
    const line = display.lines[i];
    if (!line) return item?.added === true && item.position === i + 1;
    return item?.added !== true && sameItem(line, item) && line.quantity === numeric(item.quantity);
  });
};

module.exports = {
  MAX_SNAPSHOT_POSTS, TOTAL_VALUE, MONEY_VALUE, exactAmount, formatAmount, keycap, escapeName,
  readPostDisplay, matchesDisplay, sameIdentifiers, samePricing,
};
