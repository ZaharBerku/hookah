"use strict";

const { isDeepStrictEqual } = require("node:util");
const { orderAmounts } = require("../api/order/utils/order-item-changes");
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

/** The mark of a part. Every sender writes it on the second line, above anything the buyer has typed. */
const markOf = (orderId, part, total) => `№ ${orderId}${total > 1 ? ` (${part}/${total})` : ""}`;
const markLineOf = (text) => (text.split("\n", 2)[1] ?? "").trim();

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

/**
 * Tells apart the copies of senders that stored no delivery ID. The parts of a copy went out in order, so a part follows
 * the previous one of its copy. A copy is `certain` when it is whole and its posts cannot be divided in another way.
 * A missing part leaves no copy of its size certain, a post without its right mark no copy of several parts.
 */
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
  return rows.filter((post) => post.baseText !== "")
    .map((post) => ({ ...post, channelMessageId: Number(post.channelMessageId), snapshot: parseJson(post.snapshot) }));
};

/** What a whole copy without display data shows. Its texts have to hold every line and total. */
const readCopyText = (copy) => {
  const inOrder = copy.every((post, index) =>
    post.part === index + 1 && (index === 0 || post.channelMessageId > copy[index - 1].channelMessageId));
  return inOrder ? withRightTotals(readTextDisplay(copy.map(baseTextOf))) : null;
};

/**
 * The number of posts in the first copy of an order, 0 when it has no posts. Null when a copy is damaged, misses a part
 * or could be divided in another way, or when two copies show different lines: such posts do not prove what was sent.
 */
const countPostedParts = async (trx, t, orderId) => {
  const originals = await readOriginals(trx, t, orderId);
  if (originals.length === 0) return 0;
  const older = splitCopies(originals.filter((post) => !post.deliveryId), orderId);
  if (older.some(({ certain }) => !certain)) return null;
  const copies = [
    ...copiesOf(originals.filter((post) => post.deliveryId)),
    ...older.map(({ posts }) => posts.map(storedPost)),
  ];
  // A part can show no lines, so only its own mark tells that its text is not lost.
  if (!copies.every((copy) => areAllParts(copy.map(baseTextOf), orderId))) return null;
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
  const { channelId } = readOrderTelegramConfig(strapi);
  if (rows.some((post) => post.channelId != null && Number(post.channelId) !== channelId)) {
    return { posts: [], reference: null, foreignChannel: true };
  }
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
