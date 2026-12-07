"use strict";

const { mergeChanges, normalizeChange } = require("./catalog-state");
const {
  INTENTS_PER_PASS,
  acknowledgeDelivery,
  deliveryBody,
  loadPending,
  publishForDelivery,
  publishIntents,
} = require("./delivery");

const ERRORS = {
  notConfigured: "NOT_CONFIGURED",
  storefrontNotConfigured: "STOREFRONT_NOT_CONFIGURED",
  unauthorized: "UNAUTHORIZED",
  badStatus: "BAD_STATUS",
  timeout: "TIMEOUT",
  unreachable: "UNREACHABLE",
  publishFailed: "PUBLISH_FAILED",
};

// Settings on either side (missing URL or secret, a storefront without its secret, a wrong secret)
// wait for the next change or restart; anything else is retried.
const RETRYABLE = new Set([ERRORS.badStatus, ERRORS.timeout, ERRORS.unreachable, ERRORS.publishFailed]);
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 120_000, 300_000];
const SETTLE_DELAY_MS = 90_000;
const POLL_MS = 10_000;
const MAX_ANSWER_BYTES = 64 * 1024;

const readSettings = (strapi) => {
  const url = String(strapi.config.get("storefront.revalidateUrl", "") || "").trim();
  const secret = String(strapi.config.get("storefront.revalidateSecret", "") || "").trim();
  const timeoutMs = Number(strapi.config.get("storefront.revalidateTimeoutMs", 8000)) || 8000;
  let parsed = null;
  try {
    parsed = url ? new URL(url) : null;
  } catch {
    parsed = null;
  }
  const configured = Boolean(
    parsed && ["http:", "https:"].includes(parsed.protocol) && secret
  );
  return { configured, url, secret, timeoutMs };
};

const readAnswer = async (response) => {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ANSWER_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
};

const failure = (error, status = null) => ({ ok: false, status, error });

const describeFailure = ({ error, status }) =>
  status === null ? error : `${error} (HTTP ${status})`;

const requestRefresh = async ({ url, secret, timeoutMs }, body) => {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    return failure(timedOut ? ERRORS.timeout : ERRORS.unreachable);
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    return failure(ERRORS.unauthorized, response.status);
  }
  if (!response.ok) {
    const answer = response.status === 503 ? await readAnswer(response) : null;
    if (response.status !== 503) await response.body?.cancel().catch(() => {});
    return failure(
      answer?.error === "NOT_CONFIGURED" ? ERRORS.storefrontNotConfigured : ERRORS.badStatus,
      response.status
    );
  }
  const answer = await readAnswer(response);
  return {
    ok: true,
    status: response.status,
    revalidatedAt:
      typeof answer?.revalidatedAt === "string" ? answer.revalidatedAt : new Date().toISOString(),
  };
};

const warn = (strapi, message) => {
  try {
    strapi.log.warn(message);
  } catch {}
};

/** Sends one refresh request to the storefront. Resolves with the outcome and never rejects. */
const refreshStorefront = async (strapi, { reason, body } = {}) => {
  let result;
  try {
    const settings = readSettings(strapi);
    result = settings.configured
      ? await requestRefresh(settings, body)
      : failure(ERRORS.notConfigured);
  } catch {
    result = failure(ERRORS.unreachable);
  }
  if (!result.ok) {
    warn(strapi, `Storefront refresh${reason ? ` after ${reason}` : ""} failed: ${describeFailure(result)}`);
  }
  return result;
};

/**
 * Publishes catalog changes and delivers what is pending to the storefront. A publication and its
 * pending scope commit together, so neither a failed delivery nor a restart loses it: the pending
 * refresh is delivered again on a bounded backoff, with the next change, or by the next look at the
 * table, which every running notifier takes on its own, until the storefront acknowledges it. One
 * pass at a time, each with bounded work; changes that arrive meanwhile merge into one follow-up,
 * so every caller is covered by a delivery requested after its own call.
 */
const createStorefrontNotifier = ({
  publish,
  publishRecorded = async () => false,
  load,
  acknowledge,
  deliver,
  log = () => {},
  retryDelaysMs = RETRY_DELAYS_MS,
  settleDelayMs = SETTLE_DELAY_MS,
  pollMs = POLL_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) => {
  let changes = null;
  let waiters = [];
  let reason;
  let running = null;
  let next = null;
  let attempts = 0;
  let settle = null;
  let stopped = false;
  let rerun = false;

  const timer = (callback, delay) => {
    const handle = setTimer(callback, delay);
    handle?.unref?.();
    return handle;
  };

  const clearNext = () => {
    if (next) clearTimer(next);
    next = null;
  };

  const schedule = (delay, { retry = false } = {}) => {
    if (stopped) return;
    clearNext();
    next = timer(() => {
      next = null;
      if (retry) attempts += 1;
      start();
    }, delay);
  };

  const backoff = () => retryDelaysMs[Math.min(attempts, retryDelaysMs.length - 1)];

  const sendSettle = async () => {
    const passed = settle;
    settle = null;
    if (stopped || !passed) return;
    const { revision, epoch, scope } = passed;
    const result = await deliver({ revision, epoch, ...scope, settle: true }, "a settle pass");
    if (result.ok || stopped || !RETRYABLE.has(result.error)) return;
    if (settle) {
      settle.scope = mergeChanges(scope, settle.scope);
      return;
    }
    if (passed.attempts >= retryDelaysMs.length) {
      log(`A settle pass up to revision ${revision} was dropped after ${passed.attempts + 1} attempts`);
      return;
    }
    settle = { ...passed, attempts: passed.attempts + 1 };
    settle.handle = timer(sendSettle, retryDelaysMs[passed.attempts]);
  };

  // A delivery's settle pass waits the full delay, also when an earlier one is being retried.
  const scheduleSettle = ({ revision, epoch, scope }) => {
    if (stopped || !settleDelayMs) return;
    const retrying = settle?.attempts > 0;
    if (retrying) clearTimer(settle.handle);
    settle = {
      revision,
      epoch,
      scope: mergeChanges(settle?.scope, scope),
      attempts: 0,
      handle: retrying ? null : settle?.handle,
    };
    settle.handle ??= timer(sendSettle, settleDelayMs);
  };

  const deliverPending = async (why) => {
    let pending;
    let more;
    try {
      more = Boolean(await publishRecorded());
      pending = await load();
    } catch (error) {
      log(`Pending storefront refreshes could not be published or read: ${error?.message ?? error}`);
      return { result: failure(ERRORS.publishFailed) };
    }
    if (!pending) return { result: { ok: true, status: null }, more };
    const result = await deliver(deliveryBody(pending), why);
    if (!result.ok) return { result };
    scheduleSettle(pending);
    try {
      await acknowledge(pending);
    } catch (error) {
      log(`A delivered storefront refresh stays pending and is sent again: ${error?.message ?? error}`);
      return { result, retry: true };
    }
    return { result, more: more || Boolean(pending.more) };
  };

  // Failures back off, settings errors wait the longest delay, leftover work goes next, and an
  // idle notifier looks again for work another process left.
  const scheduleNext = ({ result, retry, more }) => {
    if (retry || (!result.ok && RETRYABLE.has(result.error))) schedule(backoff(), { retry: true });
    else if (!result.ok) schedule(retryDelaysMs.at(-1));
    else {
      attempts = 0;
      schedule(more ? 0 : pollMs);
    }
  };

  const run = async () => {
    const taken = changes;
    const covered = waiters;
    const takenReason = reason;
    changes = null;
    waiters = [];
    reason = undefined;
    let outcome;
    if (taken) {
      try {
        await publish(taken);
      } catch (error) {
        changes = mergeChanges(taken, changes);
        reason ??= takenReason;
        log(`Storefront publication${takenReason ? ` after ${takenReason}` : ""} failed: ${error?.message ?? error}`);
        outcome = { result: failure(ERRORS.publishFailed) };
      }
    }
    outcome ??= await deliverPending(takenReason ?? "earlier catalog changes");
    scheduleNext(outcome);
    for (const resolve of covered) resolve(outcome.result);
  };

  const start = () => {
    if (stopped) return;
    if (running) {
      rerun = true;
      return;
    }
    clearNext();
    running = run().finally(() => {
      running = null;
      if (rerun) {
        rerun = false;
        start();
      }
    });
  };

  const request = (why) => {
    if (stopped) return Promise.resolve(failure(ERRORS.notConfigured));
    reason = why ?? reason;
    const covered = new Promise((resolve) => waiters.push(resolve));
    start();
    return covered;
  };

  const idle = () => (running ? running.then(idle, idle) : Promise.resolve());

  return {
    notify(change, why) {
      if (!stopped) changes = mergeChanges(changes, normalizeChange(change));
      return request(why);
    },
    /** Publishes recorded intents and delivers what is pending, without a change of its own. */
    deliverPending(why) {
      return request(why);
    },
    /** Resolves once no publication or delivery runs or waits to run. */
    idle,
    stop() {
      stopped = true;
      clearNext();
      if (settle?.handle) clearTimer(settle.handle);
      settle = null;
      for (const resolve of waiters) resolve(failure(ERRORS.notConfigured));
      waiters = [];
    },
  };
};

const notifiers = new WeakMap();

const notifierFor = (strapi) => {
  let notifier = notifiers.get(strapi);
  if (!notifier) {
    notifier = createStorefrontNotifier({
      publish: (change) => publishForDelivery(strapi, change),
      publishRecorded: async () => (await publishIntents(strapi)) >= INTENTS_PER_PASS,
      load: () => loadPending(strapi),
      acknowledge: (delivered) => acknowledgeDelivery(strapi, delivered),
      deliver: (body, reason) => refreshStorefront(strapi, { reason, body }),
      log: (message) => warn(strapi, message),
      pollMs: Number(strapi.config.get("storefront.deliveryPollMs", POLL_MS)) || POLL_MS,
    });
    notifiers.set(strapi, notifier);
  }
  return notifier;
};

/**
 * Publishes a catalog change and asks the storefront to refresh the affected pages. `products`
 * scopes the change to those products, their listings and their sibling variants; a change the
 * catalog state cannot scope is a full refresh. Resolves with the delivery outcome that covers this
 * call and never rejects.
 */
const notifyStorefront = (strapi, { reason, ...change } = {}) =>
  notifierFor(strapi).notify(change.all ? { all: true } : change, reason);

/** Delivers what is recorded already, such as a stock move and its publication. Never rejects. */
const deliverStorefront = (strapi, { reason } = {}) => notifierFor(strapi).deliverPending(reason);

/** Resolves once this Strapi's notifier has nothing running or queued. */
const storefrontNotifierIdle = (strapi) => notifiers.get(strapi)?.idle() ?? Promise.resolve();

/** A full refresh for the admin button and the MCP tool, coalesced with concurrent changes. */
const refreshStorefrontCoalesced = (strapi, { reason } = {}) =>
  notifyStorefront(strapi, { all: true, reason });

/** Delivers what an earlier run left pending, once this server accepts the storefront's state reads. */
const resumeStorefrontDelivery = (strapi) => {
  const resume = () => {
    deliverStorefront(strapi, { reason: "a restart" });
  };
  const server = strapi.server?.httpServer;
  if (server && !server.listening) server.once("listening", resume);
  else resume();
};

const stopStorefrontNotifier = (strapi) => {
  notifiers.get(strapi)?.stop();
  notifiers.delete(strapi);
};

module.exports = {
  ERRORS,
  POLL_MS,
  RETRYABLE,
  RETRY_DELAYS_MS,
  SETTLE_DELAY_MS,
  createStorefrontNotifier,
  deliverStorefront,
  notifyStorefront,
  refreshStorefront,
  refreshStorefrontCoalesced,
  resumeStorefrontDelivery,
  stopStorefrontNotifier,
  storefrontNotifierIdle,
};
