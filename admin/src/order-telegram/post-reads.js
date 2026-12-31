"use strict";

const { isDeepStrictEqual } = require("node:util");
const { orderAmounts } = require("../api/order/utils/order-amounts");
const { ORDER_POST_UID } = require("./content-types");
const { postMatchesItems, readTextDisplay } = require("./post-body");
const { matchesDisplay, readPostDisplay } = require("./post-display");
const { parseJson } = require("./post-tables");
const { readOrderTelegramConfig } = require("./settings");

const hasSnapshot = (post) => post.snapshotVersion != null || post.snapshot != null;

const withRightTotals = (display) => {
  if (!display) return display;
  const { amount, amountWithDiscount } = orderAmounts(display.lines);
  return display.totals[0] === amount && display.totals[1] === amountWithDiscount ? display : null;
};

const readOrderDisplay = (posts, firstPart = 1) => withRightTotals(readPostDisplay(posts, firstPart));

const hasPricing = (items) => Array.isArray(items) && items.some((item) => item?.promoPricing !== undefined || item?.salePricing !== undefined);

const matchesOrderPricing = (display, baseItems) => {
  if (display === null) return false;
  if (!hasPricing(baseItems) && !hasPricing(display?.lines)) return true;
  return matchesDisplay(display, baseItems);
};

const checkPostPricing = (parts, baseItems) => {
  if (!hasPricing(baseItems) && !parts.some((part) => [2, 3].includes(part.snapshot?.version))) return true;
  const posts = parts.map((part, index) => ({ ...part, messageId: part.messageId ?? index + 1 }));
  return matchesOrderPricing(readOrderDisplay(posts), baseItems);
};

const baseTextOf = (post) => post.baseText ?? post.text ?? "";

const commonDisplay = (copies, displays) => {
  if (displays.includes(null)) return null;
  const reference = displays.find(Boolean);
  if (!reference) return undefined;
  for (const [index, copy] of copies.entries()) {
    const display = displays[index];
    if (display === reference) continue;
    if (display) {
      if (display.lines.length !== reference.lines.length || !matchesDisplay(reference, display.lines)) return null;
    } else {
      if (copy.some((post, i) => post.part !== i + 1)) return null;
      if (!postMatchesItems(copy.map(baseTextOf), reference.lines)) return null;
    }
  }
  return reference;
};

const findPostByThread = async (strapi, threadMessageId) => {
  const post = await strapi.db.query(ORDER_POST_UID).findOne({
    where: { threadMessageId },
    populate: { order: { select: ["id"] } },
  });
  if (!post) return null;
  return {
    id: post.id,
    orderId: post.order ? Number(post.order.id) : null,
    part: post.part ?? null,
  };
};

const storedPost = (post) => ({
  id: post.id,
  part: post.part,
  channelMessageId: Number(post.channelMessageId),
  text: post.text,
  baseText: post.baseText ?? null,
  header: post.header,
  ...(hasSnapshot(post) && {
    snapshot: post.snapshot?.version === post.snapshotVersion ? post.snapshot : null,
  }),
});

/** The mark of a part. Every sender writes it on the second line, above anything the buyer has typed. */
const markOf = (orderId, part, total) => `№ ${orderId}${total > 1 ? ` (${part}/${total})` : ""}`;
const markLineOf = (text) => (text.split("\n", 2)[1] ?? "").trim();
const hasMark = (post) => markLineOf(baseTextOf(post)).startsWith("№");
const isContinuation = (post) => post.baseText === "" && !post.deliveryId && !hasSnapshot(post);

/** Whether the texts are the parts of one whole copy of the order. */
const areAllParts = (texts, orderId) =>
  texts.every((text, index) => markLineOf(text) === markOf(orderId, index + 1, texts.length));

/** The size of the copy a stored post is from, null when its mark is not the one of this order and part. */
const totalPartsOf = (post, orderId) => {
  const line = markLineOf(baseTextOf(post));
  const total = Number(/\/(\d+)\)$/.exec(line)?.[1] ?? 1);
  if (post.part > total || line !== markOf(orderId, post.part, total)) return null;
  const agrees = !hasSnapshot(post) || (post.snapshot?.part === post.part && post.snapshot.total === total);
  return agrees ? total : null;
};

// Without delivery IDs, only complete copies with a unique sequence of parts are certain.
// A missing part affects copies of the same size. An invalid mark makes all multipart copies uncertain.
const splitCopies = (posts, orderId) => {
  const copies = [];
  for (const post of [...posts].sort((a, b) => a.channelMessageId - b.channelMessageId)) {
    const total = totalPartsOf(post, orderId);
    const open = post.part === 1 || total === null ? [] :
      copies.filter((copy) => copy.total === total && copy.posts.at(-1).part === post.part - 1);
    if (open.length > 1) for (const copy of open) copy.certain = false;
    if (open.length > 0) open[0].posts.push(post);
    else copies.push({ total, posts: [post], certain: true });
  }
  const broken = copies.filter((copy) => copy.posts.length !== copy.total);
  for (const copy of copies) {
    if (broken.some(({ total }) => total === copy.total || (total === null && copy.total > 1))) copy.certain = false;
  }
  return copies;
};

const ORIGINAL_COLUMNS = ["part", "channelMessageId", "text", "baseText", "header", "snapshotVersion", "snapshot", "deliveryId"];

/** The posts of an order as they were sent, without the continuations added later, as the transaction sees them. */
const readOriginals = async (trx, t, orderId) => {
  const { part, channelMessageId } = t.columns;
  const rows = await t.posts(trx)
    .whereIn("id", t.links(trx).where(t.link.order, orderId).select(t.link.post))
    .whereNotNull(part)
    .whereNotNull(channelMessageId)
    .orderBy([part, channelMessageId])
    .select("id", Object.fromEntries(ORIGINAL_COLUMNS.map((name) => [name, t.columns[name]])));
  return rows.filter((post) => !isContinuation(post))
    .map((post) => ({ ...post, channelMessageId: Number(post.channelMessageId), snapshot: parseJson(post.snapshot) }));
};

const inOrder = (copy) => copy.every((post, index) =>
  post.part === index + 1 && (index === 0 || post.channelMessageId > copy[index - 1].channelMessageId));

const groupCopies = (rows, orderId) => {
  const deliveries = new Map();
  const older = [];
  for (const post of rows) {
    if (!post.deliveryId) older.push(post);
    else {
      if (!deliveries.has(post.deliveryId)) deliveries.set(post.deliveryId, []);
      deliveries.get(post.deliveryId).push(storedPost(post));
    }
  }
  const copies = [...deliveries.values()];
  let certain = true;
  if (older.length && older.every((post) => !hasMark(post) && !hasSnapshot(post))) {
    // A single unmarked layout can still be read, but cannot prove delivery.
    const layout = older.map(storedPost);
    certain = inOrder(layout);
    copies.push(certain ? layout : [layout[0]]);
  } else {
    for (const copy of splitCopies(older, orderId)) {
      if (!copy.certain) certain = false;
      copies.push(copy.posts.map(storedPost));
    }
  }
  copies.sort(([a], [b]) => a.part - b.part || a.channelMessageId - b.channelMessageId);
  return { copies, certain };
};

const readCopies = (rows, orderId, { recovery = false } = {}) => {
  const { copies, certain } = groupCopies(rows, orderId);
  const [posts = []] = copies;
  const displays = copies.map((copy) => readOrderDisplay(copy));
  let reference = certain ? commonDisplay(copies, displays) : null;
  let text;
  for (const [index, copy] of copies.entries()) {
    const marked = recovery || copy.some(hasMark);
    if (marked && (!inOrder(copy) || !areAllParts(copy.map(baseTextOf), orderId))) reference = null;
    if (displays[index] !== undefined || (!marked && copies.length === 1)) continue;
    const parsed = withRightTotals(readTextDisplay(copy.map(baseTextOf)));
    if (!parsed || (text && !isDeepStrictEqual(text, parsed))) reference = null;
    text = parsed;
  }
  if (reference === null && copies.length > 1 && displays.some((display) => display !== undefined)) {
    posts[0].snapshotConflict = true;
  }
  return { posts, display: displays[0], reference };
};

/** Returns the first copy's size, 0 for no posts or null for damaged, ambiguous or conflicting copies. */
const countPostedParts = async (trx, t, orderId, baseItems) => {
  const originals = await readOriginals(trx, t, orderId);
  if (originals.length === 0) return 0;
  const { posts, reference } = readCopies(originals, orderId, { recovery: true });
  return matchesOrderPricing(reference, baseItems) ? posts.length : null;
};

const readPostedOrder = async (strapi, orderId) => {
  const rows = await strapi.db.query(ORDER_POST_UID).findMany({
    where: { order: { id: orderId }, part: { $notNull: true }, channelMessageId: { $notNull: true } },
    orderBy: [{ part: "asc" }, { channelMessageId: "asc" }],
  });
  const { channelId } = readOrderTelegramConfig(strapi);
  if (rows.some((post) => post.channelId != null && Number(post.channelId) !== channelId)) {
    return { posts: [], reference: null, foreignChannel: true };
  }
  // The oldest copy owns the pin and layout. Any structured copy can supply the product IDs.
  const result = readCopies(rows.filter((post) => !isContinuation(post)), orderId);
  const continuations = rows.filter(isContinuation).map(storedPost);
  result.posts.push(...continuations);
  if (continuations.length && !inOrder(result.posts)) result.reference = null;
  return result;
};

const postsOf = async (strapi, orderId) => (await readPostedOrder(strapi, orderId)).posts;

module.exports = {
  areAllParts,
  checkPostPricing,
  countPostedParts,
  findPostByThread,
  hasPricing,
  postsOf,
  readOrderDisplay,
  readOriginals,
  readPostedOrder,
  splitCopies,
};
