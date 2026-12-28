"use strict";

const { randomUUID } = require("node:crypto");
const { BOT_COMMAND_UID, BOT_CURSOR_UID } = require("./content-types");
const { runTransaction } = require("../database/transaction");

const LEASE_MS = 60 * 1000;
const RENEW_MS = 20 * 1000;
// Telegram keeps an unconfirmed update for a day, so no redelivery outlives the record of it.
const RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * Received commands of one polling bot and its place in the updates. A command is claimed for LEASE_MS and renewed
 * while its owner works; every write of the owner requires the claim.
 */
const createCommandStore = ({ strapi, botId, now = () => new Date() }) => {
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

  /**
   * Adds the commands not received before and moves the cursor to `next`, back only when the ids `restarted`.
   * The cursor goes first: its row lock makes pollers with the same updates save them one after another.
   */
  const save = async (updates, { next, restarted = false }) => {
    await ensureCursor();
    const behind = { $or: [{ nextUpdateId: { $null: true } }, { nextUpdateId: { $lt: next } }] };
    await runTransaction(strapi, async () => {
      await cursors().updateMany({ where: { botId: bot, ...(restarted ? {} : behind) }, data: { nextUpdateId: next } });
      await addCommands(updates);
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

    /** Runs `change` and writes its outcome to the command, both or neither, and only for the owner. */
    const change = (run, outcome) =>
      runTransaction(
        strapi,
        async () => {
          if (!(await writeOwned({ leaseUntil: lease() }))) return { committed: false, value: undefined };
          const value = await run();
          await writeOwned(outcome(value));
          return { committed: true, value };
        },
        {
          isSaved: async () => {
            const current = await saved();
            return Boolean(current?.finishedAt || current?.applied);
          },
        }
      );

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
      /** Saves what is still to be started. Resolves false when another process owns the command now. */
      saveWaiting: async (waiting) => {
        const kept = await writeOwned({ waiting, leaseUntil: lease() });
        if (kept) row.waiting = waiting;
        else letGo("lost");
        return kept;
      },
      /**
       * Leaves `waiting` to be started, in one transaction with `take`, which locks what is being started. Resolves
       * false when `take` did, and rejects with nothing saved when another process owns the command now.
       */
      startNext: async (waiting, take) => {
        const started = await runTransaction(
          strapi,
          async () => {
            if (!(await take())) return false;
            if (await writeOwned({ waiting, leaseUntil: lease() })) return true;
            letGo("lost");
            throw new Error("another process continues this command");
          },
          { isSaved: async () => (await saved())?.waiting?.length === waiting.length }
        );
        if (started) row.waiting = waiting;
        return started;
      },
      /** Runs database changes in one transaction with the end of the command, so they happen once or not at all. */
      commit: async (run) => {
        const result = await change(run, done);
        letGo(result.committed ? "finished" : "lost");
        return result;
      },
      /** The same, but the command stays unfinished: what has to follow the change is resumed from `applied`. */
      apply: async (run) => {
        const result = await change(run, (value) => ({ applied: value }));
        if (result.committed) row.applied = result.value;
        else letGo("lost");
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

  /**
   * Resolves null when the command is finished or another process is working on it. `row` may be from an old list, so
   * the attempts are counted from the stored ones, and the claim fails when they change before it.
   */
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
