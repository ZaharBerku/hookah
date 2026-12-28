"use strict";

const ADMIN_STATUSES = new Set(["creator", "administrator"]);
const NON_ADMIN_STATUSES = new Set(["member", "restricted", "left", "kicked"]);

const createAdminCheck = ({ client, now, adminCacheMs = 5 * 60 * 1000 }) => {
  const deniedUntil = new Map();

  return async (chatId, userId, fresh = false) => {
    if (userId == null) return false;
    const key = `${chatId}:${userId}`;
    const until = deniedUntil.get(key);
    if (!fresh && until !== undefined && now().getTime() < until) return false;

    const member = await client.call("getChatMember", { chat_id: chatId, user_id: userId });
    const admin = ADMIN_STATUSES.has(member?.status);
    const wrongUser = member?.user !== undefined && member.user?.id !== userId;
    if (wrongUser || (!admin && !NON_ADMIN_STATUSES.has(member?.status))) {
      throw new Error("Telegram membership could not be verified");
    }
    deniedUntil.delete(key);
    if (!admin) {
      const at = now().getTime();
      for (const [sender, expires] of deniedUntil) {
        if (expires > at) break;
        deniedUntil.delete(sender);
      }
      deniedUntil.set(key, at + adminCacheMs);
    }
    return admin;
  };
};

module.exports = { createAdminCheck };
