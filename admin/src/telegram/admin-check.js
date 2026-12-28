"use strict";

const ADMIN_STATUSES = new Set(["creator", "administrator"]);
const NON_ADMIN_STATUSES = new Set(["member", "restricted", "left", "kicked"]);

const setSenderExpiry = (deadlines, key, at, ttlMs) => {
  // Each map has a fixed TTL. Move renewed keys to the end to keep expiry order.
  deadlines.delete(key);
  for (const [sender, expires] of deadlines) {
    if (expires > at) break;
    deadlines.delete(sender);
  }
  deadlines.set(key, at + ttlMs);
};

const createAdminCheck = ({ client, now, adminCacheMs = 5 * 60 * 1000 }) => {
  const deniedUntil = new Map();

  return async (chatId, userId, fresh = false) => {
    if (userId == null) return false;
    const key = `${chatId}:${userId}`;
    const until = deniedUntil.get(key);
    if (!fresh && until !== undefined && now().getTime() < until) return false;

    const member = await client.call("getChatMember", { chat_id: chatId, user_id: userId });
    const admin = ADMIN_STATUSES.has(member?.status);
    if (member?.user?.id !== userId || (!admin && !NON_ADMIN_STATUSES.has(member?.status))) {
      throw new Error("Telegram membership could not be verified");
    }
    if (admin) deniedUntil.delete(key);
    else setSenderExpiry(deniedUntil, key, now().getTime(), adminCacheMs);
    return admin;
  };
};

module.exports = { createAdminCheck, setSenderExpiry };
