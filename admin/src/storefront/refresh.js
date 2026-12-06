"use strict";

const { mergeChanges, normalizeChange } = require("./catalog-state");
const {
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
 * refresh is delivered again on a bounded backoff, with the next change or after the next start,
 * until the storefront acknowledges it. One run at a time; changes that arrive meanwhile merge into
 * one follow-up, so every caller is covered by a delivery requested after its own call.
 */
const createStorefrontNotifier = ({
  publish,
  publishRecorded = async () => {},
  load,
  acknowledge,
  deliver,
  log = () => {},
  retryDelaysMs = RETRY_DELAYS_MS,
  settleDelayMs = SETTLE_DELAY_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) => {
  let changes = null;
  let waiters = [];
  let reason;
  let running = null;
  let retryTimer = null;
  let attempts = 0;
  let settle = null;
  let stopped = false;
  let rerun = false;

  const timer = (callback, delay) => {
    const handle = setTimer(callback, delay);
    handle?.unref?.();
    return handle;
  };

  const clearRetry = () => {
    if (retryTimer) clearTimer(retryTimer);
    retryTimer = null;
  };

  const scheduleRetry = () => {
    if (stopped || retryTimer) return;
    const delay = retryDelaysMs[Math.min(attempts, retryDelaysMs.length - 1)];
    retryTimer = timer(() => {
      retryTimer = null;
      attempts += 1;
      start();
    }, delay);
  };

  const scheduleSettle = ({ revision, epoch, scope }) => {
    if (stopped || !settleDelayMs) return;
    settle = {
      revision,
      epoch,
      scope: mergeChanges(settle?.scope, scope),
      handle: settle?.handle,
    };
    if (settle.handle) return;
    settle.handle = timer(() => {
      const passed = settle;
      settle = null;
      if (!stopped) {
        deliver({ revision: passed.revision, epoch: passed.epoch, ...passed.scope, settle: true }, "a settle pass");
      }
    }, settleDelayMs);
  };

  const deliverPending = async (why) => {
    let pending;
    try {
      await publishRecorded();
      pending = await load();
    } catch (error) {
      log(`Pending storefront refreshes could not be published or read: ${error?.message ?? error}`);
      return failure(ERRORS.publishFailed);
    }
    if (!pending) return { ok: true, status: null };
    const result = await deliver(deliveryBody(pending), why);
    if (!result.ok) return result;
    attempts = 0;
    try {
      await acknowledge(pending);
    } catch (error) {
      log(`A delivered storefront refresh stays pending and is sent again: ${error?.message ?? error}`);
    }
    scheduleSettle(pending);
    return result;
  };

  const run = async () => {
    const taken = changes;
    const covered = waiters;
    const takenReason = reason;
    changes = null;
    waiters = [];
    reason = undefined;
    let result;
    if (taken) {
      try {
        await publish(taken);
      } catch (error) {
        changes = mergeChanges(taken, changes);
        reason ??= takenReason;
        log(`Storefront publication${takenReason ? ` after ${takenReason}` : ""} failed: ${error?.message ?? error}`);
        result = failure(ERRORS.publishFailed);
      }
    }
    result ??= await deliverPending(takenReason ?? "earlier catalog changes");
    if (!result.ok && RETRYABLE.has(result.error)) scheduleRetry();
    for (const resolve of covered) resolve(result);
  };

  const start = () => {
    if (stopped) return;
    if (running) {
      rerun = true;
      return;
    }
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
    clearRetry();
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
      clearRetry();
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
      publishRecorded: () => publishIntents(strapi),
      load: () => loadPending(strapi),
      acknowledge: (delivered) => acknowledgeDelivery(strapi, delivered),
      deliver: (body, reason) => refreshStorefront(strapi, { reason, body }),
      log: (message) => warn(strapi, message),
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
