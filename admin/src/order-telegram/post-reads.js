"use strict";

const { ORDER_POST_UID } = require("./content-types");
const { sameItem } = require("./post-display");

const hasSnapshot = (post) => post.snapshotVersion != null || post.snapshot != null;

const samePositions = (first, other) => {
  if (!hasSnapshot(first) && !hasSnapshot(other)) return true;
  const a = first.snapshot;
  const b = other.snapshot;
  return first.snapshotVersion === 1 && other.snapshotVersion === 1 &&
    a?.version === 1 && b?.version === 1 && a.part === b.part && a.total === b.total &&
    Array.isArray(a.lines) && Array.isArray(b.lines) && a.lines.length === b.lines.length &&
    a.lines.every((line, i) => line && line.position === b.lines[i]?.position &&
      line.quantity === b.lines[i]?.quantity && sameItem(line, b.lines[i]));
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

const postsOf = async (strapi, orderId) => {
  const rows = await strapi.db.query(ORDER_POST_UID).findMany({
    where: { order: { id: orderId }, part: { $notNull: true }, channelMessageId: { $notNull: true } },
    orderBy: [{ part: "asc" }, { channelMessageId: "asc" }],
  });
  const earliest = new Map();
  const conflicts = new Set();
  for (const row of rows) {
    const first = earliest.get(row.part);
    if (!first) earliest.set(row.part, row);
    else if (!samePositions(first, row)) conflicts.add(row.part);
  }
  return [...earliest.values()].map((post) => ({
    id: post.id,
    part: post.part,
    channelMessageId: Number(post.channelMessageId),
    text: post.text,
    baseText: post.baseText ?? null,
    header: post.header,
    ...(conflicts.has(post.part) && { snapshotConflict: true }),
    ...(hasSnapshot(post) && {
      snapshot: post.snapshot?.version === post.snapshotVersion ? post.snapshot : null,
    }),
  }));
};

module.exports = { findPostByThread, postsOf };
