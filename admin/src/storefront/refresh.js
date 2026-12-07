"use strict";

const { mergeChanges, normalizeChange, publishCatalog } = require("./catalog-state");

const ERRORS = {
  notConfigured: "NOT_CONFIGURED",
  storefrontNotConfigured: "STOREFRONT_NOT_CONFIGURED",
  unauthorized: "UNAUTHORIZED",
  badStatus: "BAD_STATUS",
  timeout: "TIMEOUT",
  unreachable: "UNREACHABLE",
  publishFailed: "PUBLISH_FAILED",
};

const RETRYABLE = new Set([ERRORS.badStatus, ERRORS.timeout, ERRORS.unreachable, ERRORS.publishFailed]);
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 120_000, 300_000];
const SETTLE_DELAY_MS = 90_000;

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

const readRevalidatedAt = async (response) => {
  try {
    const body = await response.json();
    return typeof body?.revalidatedAt === "string" ? body.revalidatedAt : null;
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
    await response.body?.cancel().catch(() => {});
    return failure(
      response.status === 503 ? ERRORS.storefrontNotConfigured : ERRORS.badStatus,
      response.status
    );
  }
  const revalidatedAt = await readRevalidatedAt(response);
  return {
    ok: true,
    status: response.status,
    revalidatedAt: revalidatedAt ?? new Date().toISOString(),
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
 * Merges catalog changes into storefront publications. One publication and delivery runs at a
 * time; changes that arrive meanwhile are merged into a single follow-up, so every caller is
 * covered by a delivery requested after its own call. A published change whose delivery fails
 * is delivered again on a bounded backoff or with the next change, without another publication.
 */
const createStorefrontNotifier = ({
  publish,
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
  let undelivered = null;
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
    if (attempts >= retryDelaysMs.length) {
      log("Storefront refresh retries are exhausted, the change is sent again with the next one");
      return;
    }
    retryTimer = timer(() => {
      retryTimer = null;
      attempts += 1;
      start();
    }, retryDelaysMs[attempts]);
  };

  const scheduleSettle = (delivered) => {
    if (stopped || !settleDelayMs) return;
    settle = {
      revision: delivered.revision,
      epoch: delivered.epoch,
      scope: mergeChanges(settle?.scope, delivered.scope),
      handle: settle?.handle,
    };
    if (settle.handle) return;
    settle.handle = timer(() => {
      const { revision, epoch, scope } = settle;
      settle = null;
      if (!stopped) deliver({ revision, epoch, ...scope, settle: true }, "a settle pass");
    }, settleDelayMs);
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
        const published = await publish(taken);
        undelivered = {
          revision: published.state.revision,
          epoch: published.state.epoch,
          scope: mergeChanges(undelivered?.scope, published.scope),
          reason: takenReason,
        };
      } catch (error) {
        changes = mergeChanges(taken, changes);
        reason ??= takenReason;
        log(`Storefront publication${takenReason ? ` after ${takenReason}` : ""} failed: ${error?.message ?? error}`);
        result = failure(ERRORS.publishFailed);
      }
    }
    if (!result && undelivered) {
      const sending = undelivered;
      result = await deliver(
        { revision: sending.revision, epoch: sending.epoch, ...sending.scope },
        takenReason ?? sending.reason
      );
      if (result.ok) {
        if (undelivered === sending) undelivered = null;
        attempts = 0;
        scheduleSettle(sending);
      }
    }
    result ??= failure(ERRORS.unreachable);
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

  return {
    notify(change, why) {
      if (stopped) return Promise.resolve(failure(ERRORS.notConfigured));
      changes = mergeChanges(changes, normalizeChange(change));
      reason = why ?? reason;
      const covered = new Promise((resolve) => waiters.push(resolve));
      clearRetry();
      start();
      return covered;
    },
    stop() {
      stopped = true;
      clearRetry();
      if (settle?.handle) clearTimer(settle.handle);
      settle = null;
      for (const resolve of waiters) resolve(failure(ERRORS.notConfigured));
      waiters = [];
    },
    get idle() {
      return !running && !changes && !undelivered && !retryTimer;
    },
  };
};

const notifiers = new WeakMap();

const notifierFor = (strapi) => {
  let notifier = notifiers.get(strapi);
  if (!notifier) {
    notifier = createStorefrontNotifier({
      publish: (change) => publishCatalog(strapi, change),
      deliver: (body, reason) => refreshStorefront(strapi, { reason, body }),
      log: (message) => warn(strapi, message),
    });
    notifiers.set(strapi, notifier);
  }
  return notifier;
};

/**
 * Publishes a catalog change and asks the storefront to refresh the affected pages. `products`
 * scopes the change to those products, their listings and their sibling variants; anything else is
 * a full refresh. Resolves with the delivery outcome that covers this call and never rejects.
 */
const notifyStorefront = (strapi, { products, all, reason } = {}) =>
  notifierFor(strapi).notify(all ? { all: true } : { products }, reason);

/** A full refresh for the admin button and the MCP tool, coalesced with concurrent changes. */
const refreshStorefrontCoalesced = (strapi, { reason } = {}) =>
  notifyStorefront(strapi, { all: true, reason });

const stopStorefrontNotifier = (strapi) => {
  notifiers.get(strapi)?.stop();
  notifiers.delete(strapi);
};

module.exports = {
  ERRORS,
  RETRY_DELAYS_MS,
  SETTLE_DELAY_MS,
  createStorefrontNotifier,
  notifyStorefront,
  refreshStorefront,
  refreshStorefrontCoalesced,
  stopStorefrontNotifier,
};
