"use strict";

const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { BOT_COMMAND_UID, BOT_CURSOR_UID } = require("./content-types");
const { runTransaction } = require("../database/transaction");

const LEASE_MS = 60 * 1000;
const RENEW_MS = 20 * 1000;
// Telegram keeps an unconfirmed update for a day, so no redelivery outlives the record of it.
const RETENTION_MS = 24 * 60 * 60 * 1000;

// Lease renewal can race with a takeover, so every worker write checks the command owner.
const createCommandStore = ({ strapi, botId, now = () => new Date(), canApply }) => {
  const bot = botId ?? "unknown";
  const query = () => strapi.db.query(BOT_COMMAND_UID);
  const cursors = () => strapi.db.query(BOT_CURSOR_UID);
  const held = new Map();

  const keyOf = (updateId) => `${bot}:${updateId}`;

  const readCursor = () => cursors().findOne({ where: { botId: bot } });

  /** The next update to ask Telegram for, null when this bot has not received any. */
  const nextUpdateId = async () => {
    const value = Number((await readCursor())?.nextUpdateId);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  };

  const ensureCursor = async () => {
    if (await readCursor()) return;
    try {
      await cursors().create({ data: { botId: bot } });
    } catch (error) {
      if (!(await readCursor())) throw error;
    }
  };

  const addCommands = async (updates) => {
    if (updates.length === 0) return;
    const rows = updates.map(({ updateId, message }) => ({ updateKey: keyOf(updateId), botId: bot, message, receivedAt: now() }));
    const known = await query().findMany({ select: ["updateKey"], where: { updateKey: { $in: rows.map((row) => row.updateKey) } } });
    const keys = new Set(known.map((row) => row.updateKey));
    const fresh = rows.filter((row) => !keys.has(row.updateKey));
    if (fresh.length > 0) await query().createMany({ data: fresh });
  };

  // Lock the cursor first to serialize pollers saving the same updates. Only a reset of update IDs can move it back.
  const save = async (selectUpdates, { next, restarted = false }) => {
    await ensureCursor();
    const behind = { $or: [{ nextUpdateId: { $null: true } }, { nextUpdateId: { $lt: next } }] };
    return runTransaction(strapi, async () => {
      await cursors().updateMany({ where: { botId: bot, ...(restarted ? {} : behind) }, data: { nextUpdateId: next } });
      const updates = await selectUpdates();
      await addCommands(updates);
      return updates;
    });
  };

  /** The unfinished commands of this bot in the order they were received. */
  const unfinished = () => query().findMany({ where: { botId: bot, finishedAt: { $null: true } }, orderBy: { id: "asc" } });

  const createWork = (row, owner) => {
    let state = "held";
    const saved = () => query().findOne({ where: { id: row.id, owner } });
    const writeOwned = async (data) =>
      (await query().updateMany({ where: { id: row.id, owner, finishedAt: { $null: true } }, data })).count === 1;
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
    const done = () => ({ finishedAt: now(), message: null, waiting: null, applied: null, leaseUntil: null });

    const reviseFollowing = async (revise) => {
      const following = await query().findMany({
        select: ["id", "message"],
        where: { botId: bot, id: { $gt: row.id }, finishedAt: { $null: true } },
        orderBy: { id: "asc" },
      });
      for (const next of following) {
        const message = revise(next.message);
        if (message) await query().updateMany({ where: { id: next.id, finishedAt: { $null: true } }, data: { message } });
      }
    };

    // Retire a superseded command under the same locks as a real decision.
    const change = async (run, outcome) => {
      let receipt;
      const result = await runTransaction(
        strapi,
        async () => {
          if (!(await writeOwned({ leaseUntil: lease() }))) return { committed: false };
          const allowed = await canApply(row.message);
          const value = allowed ? await run() : undefined;
          const data = allowed ? outcome(value) : done();
          if (data && !(await writeOwned(data))) throw new Error("another process continues this command");
          receipt = data;
          return { committed: allowed, value, finished: Boolean(data?.finishedAt) };
        },
        {
          isSaved: async () => {
            if (!receipt) return false;
            const current = await saved();
            if (receipt.finishedAt) return Boolean(current?.finishedAt);
            if (receipt.applied) return isDeepStrictEqual(current?.applied, receipt.applied);
            return isDeepStrictEqual(current?.waiting, receipt.waiting);
          },
        }
      );
      if (result.finished) letGo("finished");
      else if (!result.committed) letGo("lost");
      return result;
    };

    const saveWaiting = async (waiting, take) => {
      const result = await change(take, (started) => started ? { waiting, leaseUntil: lease() } : null);
      if (result.value) row.waiting = waiting;
      return result.committed && result.value;
    };

    const work = {
      updateKey: row.updateKey,
      message: row.message,
      attempts: row.attempts,
      get waiting() {
        return Array.isArray(row.waiting) ? row.waiting : null;
      },
      /** What `apply` saved, here or in the process that had the command before. */
      get applied() {
        return row.applied ?? null;
      },
      get held() {
        return state === "held";
      },
      saveWaiting: (waiting) => saveWaiting(waiting, () => true),
      // Taking the lock and saving the remaining work must commit together or a retry could start the same run twice.
      startNext: saveWaiting,
      /** Runs database changes in one transaction with the end of the command, so they happen once or not at all. */
      commit: (run) => change(() => run(reviseFollowing), done),
      /** The same, but the command stays unfinished: what has to follow the change is resumed from `applied`. */
      apply: async (run) => {
        const result = await change(run, (value) => ({ applied: value }));
        if (result.committed) row.applied = result.value;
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

  // Claim against the stored attempt count because the list of unfinished commands may be stale.
  const claim = async ({ id }) => {
    if (held.has(id)) return null;
    const unfinishedRow = { id, finishedAt: { $null: true } };
    const current = await query().findOne({ select: ["id", "attempts"], where: unfinishedRow });
    if (!current) return null;
    const at = now();
    const owner = randomUUID();
    const { count } = await query().updateMany({
      where: {
        ...unfinishedRow,
        attempts: current.attempts ?? { $null: true },
        $or: [{ leaseUntil: { $null: true } }, { leaseUntil: { $lt: at } }],
      },
      data: { owner, leaseUntil: new Date(at.getTime() + LEASE_MS), attempts: (Number(current.attempts) || 0) + 1 },
    });
    if (count !== 1) return null;
    const claimed = await query().findOne({ where: { id, owner } });
    return claimed ? createWork(claimed, owner) : null;
  };

  const releaseHeld = () => Promise.all([...held.values()].map((work) => work.release()));

  const deleteOld = () => query().deleteMany({ where: { receivedAt: { $lt: new Date(now().getTime() - RETENTION_MS) } } });

  return { claim, deleteOld, keyOf, nextUpdateId, releaseHeld, save, unfinished };
};

module.exports = { LEASE_MS, RETENTION_MS, createCommandStore };
