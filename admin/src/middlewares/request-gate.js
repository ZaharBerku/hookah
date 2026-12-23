"use strict";

const {
  INVALID_CREDENTIALS,
  classify,
  createRefusalCounter,
  getCredentialCheck,
  getRegistry,
  isApiToken,
} = require("../net/request-gate");
const { createReadQueue, queueLimit, MAX_WAIT_MS } = require("../storefront/read-queue");

const LOG_EVERY_MS = 60_000;
const MODES = ["enforce", "log", "off"];
const PASS = {};
const TOO_LARGE = { reason: "body too large", status: 413, error: "PAYLOAD_TOO_LARGE", message: "Request body too large" };
const NO_CREDENTIALS = { reason: "no credentials", status: 401, error: "UNAUTHORIZED", message: INVALID_CREDENTIALS };
const INVALID = { ...NO_CREDENTIALS, reason: "invalid credentials" };
const BUSY = { reason: "queue full", status: 503, error: "BUSY", message: "Service temporarily unavailable" };
const UNKNOWN_BUSY = { ...BUSY, reason: "queue of unknown credentials full" };

const refuse = (ctx, graphql, refusal) => {
  const { status, error, message } = refusal;
  ctx.set("Cache-Control", "no-store");
  if (status === 503) ctx.set("Retry-After", "1");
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
  log.info(`Request gate mode: ${mode}`);
  return mode;
};

// Decides on a request to GraphQL or the content API before its body is read.
module.exports = (_config, { strapi }) => {
  const mode = readMode(strapi.log);
  if (mode === "off") return (_ctx, next) => next();

  const registry = getRegistry(strapi);
  const checkCredential = getCredentialCheck(strapi);
  const knownCallers = createReadQueue({
    maxActive: queueLimit("REQUEST_GATE_MAX_ACTIVE", 6),
    maxWaiting: queueLimit("REQUEST_GATE_MAX_WAITING", 48),
    waitMs: queueLimit("REQUEST_GATE_WAIT_MS", 5000, MAX_WAIT_MS),
  });
  const refusals = createRefusalCounter();
  const outcome = mode === "log" ? "would have refused" : "refused";
  let summary = null;
  let failureLoggedAt = -Infinity;

  const countRefusal = (reason, path) => {
    refusals.add(reason, path);
    if (summary) return;
    summary = setTimeout(() => {
      summary = null;
      strapi.log.warn(`In the last minute the request gate ${outcome} ${refusals.take()}`);
    }, LOG_EVERY_MS);
    summary.unref();
  };

  // The message may quote a query with a credential in it, so only the kind of error is logged.
  const reportFailure = (error) => {
    if (Date.now() - failureLoggedAt < LOG_EVERY_MS) return;
    failureLoggedAt = Date.now();
    strapi.log.error(`The request gate failed and let a request through: ${error?.code ?? error?.name}`);
  };

  const admit = async (ctx, { lane, webhook, bearer, declaredLength, sizeLimit }) => {
    if (declaredLength > sizeLimit) return TOO_LARGE;
    if (webhook) return PASS;
    if (!bearer) return NO_CREDENTIALS;
    const { busy, refusal } = registry.isKnown(bearer) ? {} : await checkCredential(ctx, bearer);
    if (busy) return UNKNOWN_BUSY;
    if (refusal) return INVALID;
    if (lane !== "plain") return PASS;
    return (await knownCallers.acquire(ctx.res)) ? { release: knownCallers.release } : BUSY;
  };

  const learn = (ctx, { webhook, bearer }) => {
    if (webhook || !bearer) return;
    if (ctx.status === 401) registry.reject(bearer);
    else if (ctx.status < 500 && isApiToken(ctx.state.auth)) registry.accept(bearer);
  };

  return async (ctx, next) => {
    let request;
    try {
      request = classify(ctx);
    } catch (error) {
      reportFailure(error);
      return next();
    }
    if (!request.gated) return next();

    const admission = admit(ctx, request).catch((error) => {
      reportFailure(error);
      return PASS;
    });

    if (mode === "log") {
      let finished = false;
      admission.then((verdict) => {
        // A finished request leaves the queue it was only counted in.
        const left = verdict.status === 503 && (finished || ctx.res.destroyed);
        if (verdict.reason && !left) countRefusal(verdict.reason, ctx.path);
      });
      try {
        await next();
        learn(ctx, request);
      } finally {
        finished = true;
        admission.then((verdict) => verdict.release?.());
      }
      return;
    }

    const verdict = await admission;
    if (verdict.reason) {
      if (!ctx.res.destroyed) countRefusal(verdict.reason, ctx.path);
      refuse(ctx, request.graphql, verdict);
      return;
    }
    try {
      if (ctx.res.destroyed) return;
      await next();
      learn(ctx, request);
    } finally {
      verdict.release?.();
    }
  };
};
