"use strict";

const { orderAmounts } = require("../api/order/utils/order-item-changes");
const { ORDER_POST_UID } = require("./content-types");
const { postMatchesItems } = require("./post-body");
const { matchesDisplay, readPostDisplay } = require("./post-display");
const { parseJson } = require("./post-tables");

const PART_LINE = /^\s*№ \S+ \((\d+)\/(\d+)\)\s*$/mu;

const hasSnapshot = (post) => post.snapshotVersion != null || post.snapshot != null;

const readOrderDisplay = (posts, firstPart = 1) => {
  const display = readPostDisplay(posts, firstPart);
  if (!display) return display;
  const { amount, amountWithDiscount } = orderAmounts(display.lines);
  return display.totals[0] === amount && display.totals[1] === amountWithDiscount ? display : null;
};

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
      const bases = copy.map((post) => post.baseText ?? post.text ?? "");
      if (!postMatchesItems(bases, reference.lines)) return null;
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

const isWholeCopy = (copy) => {
  const display = readOrderDisplay(copy);
  if (display !== undefined) return display !== null;
  return copy.every((post, index) => post.part === index + 1) &&
    areAllParts(copy.map((post) => post.baseText ?? post.text ?? ""));
};

const COPY_COLUMNS = ["part", "channelMessageId", "text", "baseText", "header", "snapshotVersion", "snapshot", "deliveryId"];

/** The original posts of an order as the caller's transaction sees them, one list per copy. */
const readOriginalCopies = async (trx, t, orderId) => {
  const { part, channelMessageId } = t.columns;
  const rows = await t.posts(trx)
    .whereIn("id", t.links(trx).where(t.link.order, orderId).select(t.link.post))
    .whereNotNull(part)
    .whereNotNull(channelMessageId)
    .orderBy([part, channelMessageId])
    .select("id", Object.fromEntries(COPY_COLUMNS.map((name) => [name, t.columns[name]])));
  return copiesOf(rows.filter((post) => post.baseText !== "").map((post) => ({ ...post, snapshot: parseJson(post.snapshot) })));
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
  findPostByThread,
  isWholeCopy,
  postsOf,
  readOrderDisplay,
  readOriginalCopies,
  readPostedOrder,
};
