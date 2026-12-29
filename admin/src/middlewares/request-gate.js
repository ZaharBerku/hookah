"use strict";

const {
  INVALID_CREDENTIALS,
  LOG_EVERY_MS,
  classify,
  createFailureLog,
  createRefusalCounter,
  getCredentialCheck,
  getRegistry,
  isApiToken,
} = require("../net/request-gate");
const { createReadQueue, queueLimit, MAX_WAIT_MS } = require("../storefront/read-queue");

const MODES = ["enforce", "log", "off"];
const PASS = {};
const TOO_LARGE = { reason: "body too large", status: 413, error: "PAYLOAD_TOO_LARGE", message: "Request body too large" };
const NO_CREDENTIALS = { reason: "no credentials", status: 401, error: "UNAUTHORIZED", message: INVALID_CREDENTIALS };
const INVALID = { ...NO_CREDENTIALS, reason: "invalid credentials" };
const BUSY = { reason: "queue full", status: 503, error: "BUSY", message: "Service temporarily unavailable" };
const UNKNOWN_BUSY = { ...BUSY, reason: "queue of unknown credentials full" };
const CHECK_FAILED = { ...BUSY, reason: "credential check failed" };
const DEFAULT_MAX_ACTIVE = 6;

const refuse = (ctx, graphql, refusal) => {
  const { status, error, message } = refusal;
  ctx.set("Cache-Control", "no-store");
  if (status === 503) {
    ctx.set("Retry-After", "1");
    // The storefront sends an order again on this header, so only an answer given before next() may carry it.
    ctx.set("X-Request-Not-Started", "1");
  }
  if (refusal === INVALID && !graphql) {
    // The answer Strapi itself gives to a token it does not accept.
    ctx.unauthorized(message);
    return;
  }
  ctx.status = status;
  ctx.body = graphql ? { errors: [{ message, extensions: { code: error } }] } : { error };
};

const readMode = (log) => {
  const value = process.env.REQUEST_GATE_MODE?.trim() || "enforce";
  const recognised = MODES.includes(value.toLowerCase());
  const mode = recognised ? value.toLowerCase() : "enforce";
  if (!recognised) {
    log.warn(`REQUEST_GATE_MODE ${JSON.stringify(value.slice(0, 20))} is not recognised, the request gate will enforce`);
  }
  const uncounted = mode === "log" ? ", full queues and unknown tokens on requests Strapi did not authenticate are not counted" : "";
  log.info(`Request gate mode: ${mode}${uncounted}`);
  return mode;
};

const readMaxActive = (log) => {
  const name = "REQUEST_GATE_MAX_ACTIVE";
  const raw = process.env[name]?.trim();
  if (raw && Number(raw) < 1) {
    log.warn(`${name} must be at least 1, the request gate will use ${DEFAULT_MAX_ACTIVE}`);
    return DEFAULT_MAX_ACTIVE;
  }
  return queueLimit(name, DEFAULT_MAX_ACTIVE);
};

// Decides on a request to GraphQL or the content API before its body is read.
module.exports = (_config, { strapi }) => {
  const mode = readMode(strapi.log);
  if (mode === "off") return (_ctx, next) => next();

  const registry = getRegistry(strapi);
  const checkCredential = getCredentialCheck(strapi);
  const knownCallers = createReadQueue({
    maxActive: readMaxActive(strapi.log),
    maxWaiting: queueLimit("REQUEST_GATE_MAX_WAITING", 48),
    waitMs: queueLimit("REQUEST_GATE_WAIT_MS", 1000, MAX_WAIT_MS),
  });
  const refusals = createRefusalCounter();
  const outcome = mode === "log" ? "would have refused" : "refused";
  let summary = null;
  const reportFault = createFailureLog(strapi, "The request gate failed on a request it let through");
  const reportFailedCheck = createFailureLog(
    strapi,
    "The request gate refused requests whose credential it could not check"
  );

  const countRefusal = (reason, path) => {
    refusals.add(reason, path);
    if (summary) return;
    summary = setTimeout(() => {
      summary = null;
      strapi.log.warn(`In the last minute the request gate ${outcome} ${refusals.take()}`);
    }, LOG_EVERY_MS);
    summary.unref();
  };

  const attempt = (step) => {
    try {
      step();
    } catch (error) {
      reportFault(error);
    }
  };

  const refusalOnSight = ({ webhook, bearer, declaredLength, sizeLimit }) => {
    if (declaredLength > sizeLimit) return TOO_LARGE;
    return webhook || bearer ? null : NO_CREDENTIALS;
  };

  const checkUnknown = async (ctx, bearer) => {
    try {
      const { busy, refusal } = await checkCredential(ctx, bearer);
      if (busy) return UNKNOWN_BUSY;
      return refusal ? INVALID : null;
    } catch (error) {
      reportFailedCheck(error);
      return CHECK_FAILED;
    }
  };

  const admit = async (ctx, request) => {
    const { lane, webhook, bearer } = request;
    const refused = refusalOnSight(request);
    if (refused) return refused;
    if (webhook) return PASS;
    const rejected = registry.isKnown(bearer) ? null : await checkUnknown(ctx, bearer);
    if (rejected) return rejected;
    if (lane !== "plain") return PASS;
    return (await knownCallers.acquire(ctx.res)) ? { release: knownCallers.release } : BUSY;
  };

  const learn = (ctx, { webhook, bearer }) => {
    if (webhook || !bearer) return;
    if (ctx.status === 401) registry.reject(bearer);
    else if (ctx.status < 500 && isApiToken(ctx.state.auth)) registry.accept(bearer);
  };

  const observe = async (ctx, next, request) => {
    let unknown = false;
    attempt(() => {
      const refusal = refusalOnSight(request);
      if (refusal) countRefusal(refusal.reason, ctx.path);
      else unknown = !request.webhook && !registry.isKnown(request.bearer);
    });
    await next();
    attempt(() => {
      if (unknown && ctx.status === 401) countRefusal(INVALID.reason, ctx.path);
      else if (unknown && ctx.state.auth && !isApiToken(ctx.state.auth)) countRefusal("not an API token", ctx.path);
      learn(ctx, request);
    });
  };

  const enforce = async (ctx, next, request) => {
    const verdict = await admit(ctx, request).catch((error) => {
      if (!ctx.res.destroyed) reportFault(error);
      return PASS;
    });
    if (verdict.reason) {
      if (!ctx.res.destroyed) countRefusal(verdict.reason, ctx.path);
      refuse(ctx, request.graphql, verdict);
      return;
    }
    try {
      if (ctx.res.destroyed) return;
      await next();
      attempt(() => learn(ctx, request));
    } finally {
      verdict.release?.();
    }
  };

  const handle = mode === "log" ? observe : enforce;
  return (ctx, next) => {
    let request;
    try {
      request = classify(ctx);
    } catch (error) {
      reportFault(error);
      return next();
    }
    return request.gated ? handle(ctx, next, request) : next();
  };
};
