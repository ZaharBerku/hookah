"use strict";

const { isDeepStrictEqual } = require("node:util");
const { orderAmounts } = require("../api/order/utils/order-item-changes");
const { ORDER_POST_UID } = require("./content-types");
const { postMatchesItems, readTextDisplay } = require("./post-body");
const { matchesDisplay, readPostDisplay } = require("./post-display");
const { parseJson } = require("./post-tables");

const NUMBER_LINE = /^\s*№ (\S+)(?: \((\d+)\/(\d+)\))?\s*$/mu;
const PART_LINE = /^\s*№ \S+ \((\d+)\/(\d+)\)\s*$/mu;

const hasSnapshot = (post) => post.snapshotVersion != null || post.snapshot != null;

const withRightTotals = (display) => {
  if (!display) return display;
  const { amount, amountWithDiscount } = orderAmounts(display.lines);
  return display.totals[0] === amount && display.totals[1] === amountWithDiscount ? display : null;
};

const readOrderDisplay = (posts, firstPart = 1) => withRightTotals(readPostDisplay(posts, firstPart));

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

// Posts of one delivery share its ID. Older ones are told apart only by part and message ID.
const copiesOf = (rows) => {
  const deliveries = new Map();
  const copies = [];
  const counts = new Map();
  for (const post of rows) {
    if (post.deliveryId) {
      if (!deliveries.has(post.deliveryId)) deliveries.set(post.deliveryId, []);
      deliveries.get(post.deliveryId).push(storedPost(post));
      continue;
    }
    const index = counts.get(post.part) ?? 0;
    counts.set(post.part, index + 1);
    (copies[index] ??= []).push(storedPost(post));
  }
  return [...deliveries.values(), ...copies];
};

/** Whether the part numbers written in the texts, if any, are the ones of a whole copy. */
const areAllParts = (texts) =>
  texts.every((text, index) => {
    const [, part, total] = PART_LINE.exec(text) ?? [];
    return part === undefined || (Number(part) === index + 1 && Number(total) === texts.length);
  });

const totalPartsOf = (post) => {
  if (hasSnapshot(post)) return post.snapshot?.total;
  const mark = NUMBER_LINE.exec(baseTextOf(post));
  return mark ? Number(mark[3] ?? 1) : undefined;
};

/**
 * Tells apart the copies of senders that stored no delivery ID. The parts of a copy went out in order, so a part follows
 * the previous one of its copy. A copy is `certain` when the same posts cannot be divided so that it would differ.
 * Without marks in the texts nothing shows which posts went out together, so then only first parts can be certain.
 */
const splitCopies = (posts) => {
  const copies = [];
  for (const post of [...posts].sort((a, b) => a.channelMessageId - b.channelMessageId)) {
    const total = totalPartsOf(post);
    const open = post.part === 1 ? [] :
      copies.filter((copy) => copy.total === total && copy.posts.at(-1).part === post.part - 1);
    if (open.length === 0) {
      copies.push({ total, posts: [post], certain: true });
      continue;
    }
    if (open.length > 1) for (const copy of open) copy.certain = false;
    open[0].posts.push(post);
  }
  const unmarked = copies.filter(({ total }) => total === undefined);
  if (unmarked.some((copy) => copy.posts.some((post) => post.part > 1))) for (const copy of unmarked) copy.certain = false;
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
  return rows.filter((post) => post.baseText !== "")
    .map((post) => ({ ...post, channelMessageId: Number(post.channelMessageId), snapshot: parseJson(post.snapshot) }));
};

/**
 * Whether no text of a copy is lost. A part can show no lines, so only its own text tells. The lines with the number of
 * the order name every part of the copy, or none of the texts has one.
 */
const hasEveryText = (copy, orderId) => {
  const texts = copy.map(baseTextOf);
  if (texts.some((text) => text.trim() === "")) return false;
  const marks = texts.map((text) => NUMBER_LINE.exec(text));
  return marks.every((mark) => mark === null) || marks.every((mark, index) =>
    mark?.[1] === String(orderId) && Number(mark[2] ?? 1) === index + 1 && Number(mark[3] ?? 1) === texts.length);
};

/** What a whole copy without display data shows. Its texts have to hold every line and total. */
const readCopyText = (copy) => {
  const inOrder = copy.every((post, index) =>
    post.part === index + 1 && (index === 0 || post.channelMessageId > copy[index - 1].channelMessageId));
  return inOrder ? withRightTotals(readTextDisplay(copy.map(baseTextOf))) : null;
};

/**
 * The number of posts in the first copy of an order, 0 when it has no posts. Null when a copy is damaged or could be
 * divided in another way, or when two copies show different lines: such posts do not prove what was sent.
 */
const countPostedParts = async (trx, t, orderId) => {
  const originals = await readOriginals(trx, t, orderId);
  if (originals.length === 0) return 0;
  const older = splitCopies(originals.filter((post) => !post.deliveryId));
  if (older.some(({ certain }) => !certain)) return null;
  const copies = [
    ...copiesOf(originals.filter((post) => post.deliveryId)),
    ...older.map(({ posts }) => posts.map(storedPost)),
  ];
  if (!copies.every((copy) => hasEveryText(copy, orderId))) return null;
  const displays = copies.map((copy) => readOrderDisplay(copy));
  const texts = copies.filter((_, index) => displays[index] === undefined).map(readCopyText);
  const agree = !texts.includes(null) && texts.every((text) => isDeepStrictEqual(text, texts[0])) &&
    commonDisplay(copies, displays) !== null;
  return agree ? copies[0].length : null;
};

const readPostedOrder = async (strapi, orderId) => {
  const rows = await strapi.db.query(ORDER_POST_UID).findMany({
    where: { order: { id: orderId }, part: { $notNull: true }, channelMessageId: { $notNull: true } },
    orderBy: [{ part: "asc" }, { channelMessageId: "asc" }],
  });
  const grouped = rows.filter((post) => hasSnapshot(post) || post.deliveryId);
  if (!grouped.length) return { posts: copiesOf(rows)[0] ?? [] };
  const legacy = rows.filter((post) => !grouped.includes(post));
  const copies = [
    ...copiesOf(grouped),
    ...copiesOf(legacy.filter((post) => post.baseText !== "")),
  ].sort(([a], [b]) => a.part - b.part || a.channelMessageId - b.channelMessageId);
  // The oldest copy owns the pin and layout. Any structured copy can supply the product IDs.
  const [posts] = copies;
  posts.push(...legacy.filter((post) => post.baseText === "").map(storedPost));
  const displays = copies.map((copy) => readOrderDisplay(copy));
  const reference = commonDisplay(copies, displays);
  if (reference === null && copies.length > 1) posts[0].snapshotConflict = true;
  return { posts, display: displays[0], reference };
};

const postsOf = async (strapi, orderId) => (await readPostedOrder(strapi, orderId)).posts;

module.exports = {
  areAllParts,
  countPostedParts,
  findPostByThread,
  postsOf,
  readOrderDisplay,
  readOriginals,
  readPostedOrder,
  splitCopies,
};
