"use strict";

const ERRORS = {
  notConfigured: "NOT_CONFIGURED",
  storefrontNotConfigured: "STOREFRONT_NOT_CONFIGURED",
  unauthorized: "UNAUTHORIZED",
  badStatus: "BAD_STATUS",
  timeout: "TIMEOUT",
  unreachable: "UNREACHABLE",
};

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

const requestRefresh = async ({ url, secret, timeoutMs }) => {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}` },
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

/** Asks the storefront to drop its catalog cache. Resolves with the outcome and never rejects. */
const refreshStorefront = async (strapi, { reason } = {}) => {
  let result;
  try {
    const settings = readSettings(strapi);
    result = settings.configured
      ? await requestRefresh(settings)
      : failure(ERRORS.notConfigured);
  } catch {
    result = failure(ERRORS.unreachable);
  }
  if (!result.ok) {
    try {
      strapi.log.warn(
        `Storefront refresh${reason ? ` after ${reason}` : ""} failed: ${describeFailure(result)}`
      );
    } catch {}
  }
  return result;
};

const queues = new WeakMap();

const startRefresh = (state, strapi, options) => {
  const running = refreshStorefront(strapi, options).finally(() => {
    if (state.running === running) state.running = null;
  });
  state.running = running;
  return running;
};

/**
 * Like refreshStorefront, but calls made while a refresh runs share one follow-up refresh that
 * starts after it, so every caller gets a refresh requested no earlier than its own call.
 */
const refreshStorefrontCoalesced = (strapi, options) => {
  let state = queues.get(strapi);
  if (!state) {
    state = { running: null, trailing: null };
    queues.set(strapi, state);
  }
  if (!state.running) return startRefresh(state, strapi, options);
  if (!state.trailing) {
    state.trailing = state.running.then(() => {
      state.trailing = null;
      return startRefresh(state, strapi, options);
    });
  }
  return state.trailing;
};

module.exports = {
  ERRORS,
  refreshStorefront,
  refreshStorefrontCoalesced,
};
