"use strict";

const { randomUUID } = require("node:crypto");
const { BOT_COMMAND_UID } = require("./content-types");

const LEASE_MS = 60 * 1000;
const RENEW_MS = 20 * 1000;
// Telegram keeps an unconfirmed update for a day, so no redelivery outlives the record of it.
const RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * Commands a polling bot has received, one row per bot and update. A row is claimed for LEASE_MS at a time and
 * renewed while its owner works, so another process can take it over only after the owner died. Every write of an
 * owner requires the claim: once it is lost, `commit`, `saveWaiting` and `finish` change nothing.
 */
const createCommandStore = ({ strapi, botId, now = () => new Date() }) => {
  const bot = botId ?? "unknown";
  const query = () => strapi.db.query(BOT_COMMAND_UID);
  const held = new Map();

  /** Adds the commands not received before. Call it in one transaction with the confirmation of the updates. */
  const save = async (updates) => {
    if (updates.length === 0) return;
    const rows = updates.map(({ updateId, message }) => ({ updateKey: `${bot}:${updateId}`, botId: bot, message, receivedAt: now() }));
    const known = await query().findMany({ select: ["updateKey"], where: { updateKey: { $in: rows.map((row) => row.updateKey) } } });
    const keys = new Set(known.map((row) => row.updateKey));
    const fresh = rows.filter((row) => !keys.has(row.updateKey));
    if (fresh.length > 0) await query().createMany({ data: fresh });
  };

  /** The unfinished commands of this bot in the order they were received. */
  const unfinished = () => query().findMany({ where: { botId: bot, finishedAt: { $null: true } }, orderBy: { id: "asc" } });

  const createWork = (row, owner) => {
    let state = "held";
    const writeOwned = async (data) => (await query().updateMany({ where: { id: row.id, owner }, data })).count === 1;
    const lease = () => new Date(now().getTime() + LEASE_MS);
    const timer = setInterval(() => {
      writeOwned({ leaseUntil: lease() }).then((kept) => kept || state !== "held" || letGo("lost"), () => {});
    }, RENEW_MS);
    timer.unref?.();
    const letGo = (next) => {
      state = next;
      clearInterval(timer);
      held.delete(row.id);
    };
    const done = () => ({ finishedAt: now(), message: null, waiting: null, owner: null, leaseUntil: null });

    const work = {
      message: row.message,
      attempts: row.attempts,
      get waiting() {
        return Array.isArray(row.waiting) ? row.waiting : null;
      },
      get held() {
        return state === "held";
      },
      /** Saves what is still to be started. Resolves false when another process owns the command now. */
      saveWaiting: async (waiting) => {
        const kept = await writeOwned({ waiting, leaseUntil: lease() });
        if (kept) row.waiting = waiting;
        else letGo("lost");
        return kept;
      },
      /** Runs database changes in one transaction with the end of the command, so they happen once or not at all. */
      commit: async (change) => {
        const result = await strapi.db.transaction(async () => {
          if (!(await writeOwned(done()))) return { committed: false, value: undefined };
          return { committed: true, value: await change() };
        });
        letGo(result.committed ? "finished" : "lost");
        return result;
      },
      /** Resolves false when another process owns the command now, so it is not known to be done. */
      finish: async () => {
        if (state !== "held") return state === "finished";
        letGo("finished");
        if (!(await writeOwned(done()))) state = "lost";
        return state === "finished";
      },
      release: async () => {
        if (state !== "held") return;
        letGo("released");
        await writeOwned({ owner: null, leaseUntil: null });
      },
    };
    held.set(row.id, work);
    return work;
  };

  /** Resolves null when the command is finished or another process is working on it. */
  const claim = async (row) => {
    if (held.has(row.id)) return null;
    const at = now();
    const owner = randomUUID();
    const { count } = await query().updateMany({
      where: { id: row.id, finishedAt: { $null: true }, $or: [{ leaseUntil: { $null: true } }, { leaseUntil: { $lt: at } }] },
      data: { owner, leaseUntil: new Date(at.getTime() + LEASE_MS), attempts: (Number(row.attempts) || 0) + 1 },
    });
    if (count !== 1) return null;
    const claimed = await query().findOne({ where: { id: row.id } });
    return claimed ? createWork(claimed, owner) : null;
  };

  const releaseHeld = () => Promise.all([...held.values()].map((work) => work.release()));

  const deleteOld = () => query().deleteMany({ where: { receivedAt: { $lt: new Date(now().getTime() - RETENTION_MS) } } });

  return { claim, deleteOld, releaseHeld, save, unfinished };
};

module.exports = { LEASE_MS, RETENTION_MS, createCommandStore };
