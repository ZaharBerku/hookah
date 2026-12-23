"use strict";

const { classify, createRefusalCounter, getRegistry } = require("../net/request-gate");
const { createReadQueue, queueLimit, MAX_WAIT_MS } = require("../storefront/read-queue");

const LOG_EVERY_MS = 60_000;
const PASS = {};
const TOO_LARGE = { reason: "body too large", status: 413, error: "PAYLOAD_TOO_LARGE" };
const NO_CREDENTIALS = { reason: "no credentials", status: 401, error: "UNAUTHORIZED" };
const INVALID_CREDENTIALS = { reason: "invalid credentials", status: 401 };
const UNKNOWN_BUSY = { reason: "queue of unknown credentials full", status: 503, error: "BUSY" };
const BUSY = { reason: "queue full", status: 503, error: "BUSY" };

const refuse = (ctx, { status, error }) => {
  ctx.set("Cache-Control", "no-store");
  if (!error) {
    // The answer Strapi itself gives to a token it does not accept.
    ctx.unauthorized("Missing or invalid credentials");
    return;
  }
  if (status === 503) ctx.set("Retry-After", "1");
  ctx.status = status;
  ctx.body = { error };
};

// Decides on a request to GraphQL or the content API before its body is read.
module.exports = (_config, { strapi }) => {
  const mode = process.env.REQUEST_GATE_MODE?.trim().toLowerCase();
  if (mode === "off") return (_ctx, next) => next();

  const registry = getRegistry(strapi);
  const unknownCallers = createReadQueue({ maxActive: 1, maxWaiting: 8, waitMs: 1000 });
  const knownCallers = createReadQueue({
    maxActive: queueLimit("REQUEST_GATE_MAX_ACTIVE", 6),
    maxWaiting: queueLimit("REQUEST_GATE_MAX_WAITING", 48),
    waitMs: queueLimit("REQUEST_GATE_WAIT_MS", 5000, MAX_WAIT_MS),
  });
  const refusals = createRefusalCounter();
  let summary = null;
  let failureLoggedAt = -Infinity;

  const countRefusal = (reason, path) => {
    refusals.add(reason, path);
    if (summary) return;
    summary = setTimeout(() => {
      summary = null;
      strapi.log.warn(`In the last minute the request gate would have refused ${refusals.take()}`);
    }, LOG_EVERY_MS);
    summary.unref();
  };

  // The message may quote a query with a credential in it, so only the kind of error is logged.
  const reportFailure = (error) => {
    if (Date.now() - failureLoggedAt < LOG_EVERY_MS) return;
    failureLoggedAt = Date.now();
    strapi.log.error(`The request gate failed and let a request through: ${error?.code ?? error?.name}`);
  };

  // The token is checked on a stand-in context, so a refusal here writes no answer of its own.
  const authenticates = async (ctx) => {
    const probe = Object.create(ctx, {
      state: { value: { route: { info: { type: "content-api" } } } },
      unauthorized: { value: () => false },
    });
    await strapi.auth.authenticate(probe, () => true);
    return Boolean(probe.state.auth?.credentials);
  };

  const admit = async (ctx, { lane, webhook, bearer, declaredLength, sizeLimit }) => {
    if (declaredLength > sizeLimit) return TOO_LARGE;
    if (webhook) return PASS;
    if (!bearer) return NO_CREDENTIALS;
    if (!registry.isKnown(bearer)) {
      if (!(await unknownCallers.acquire(ctx.res))) return UNKNOWN_BUSY;
      try {
        if (!registry.isKnown(bearer)) {
          if (!(await authenticates(ctx))) return INVALID_CREDENTIALS;
          registry.accept(bearer);
        }
      } finally {
        unknownCallers.release();
      }
    }
    if (lane !== "plain") return PASS;
    return (await knownCallers.acquire(ctx.res)) ? { release: knownCallers.release } : BUSY;
  };

  const learn = (ctx, { webhook, bearer }) => {
    if (webhook || !bearer) return;
    if (ctx.status === 401 || ctx.status === 403) registry.reject(bearer);
    else if (ctx.status < 500 && ctx.state.auth?.credentials) registry.accept(bearer);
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
      refuse(ctx, verdict);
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
