"use strict";

const { PayloadTooLargeError, UnauthorizedError } = require("@strapi/utils").errors;
const {
  BODY_LIMIT,
  INVALID_CREDENTIALS,
  UPLOAD_LIMIT,
  classify,
  createCredentialCheck,
  createCredentialRegistry,
  createFailureLog,
  getCredentialCheck,
  getRegistry,
} = require("./request-gate");

const TRUSTED_JSON_LIMIT = "1mb";
const MCP_PATH = "/mcp";
const MCP_TOKEN_KEEP_MS = 10 * 60_000;

const ACCEPTED = { accepted: true };
const UNKNOWN = {};
const BUSY = { busy: true };

const tooLarge = () => new PayloadTooLargeError("Request body too large");
// The admin panel refreshes an expired session and repeats the request only after this answer.
const unauthorized = () => new UnauthorizedError(INVALID_CREDENTIALS);

/** What a failed parse is answered with. */
const parseFailure = (error) => {
  // Strapi answers this one itself, by its message.
  if (error.message?.includes("maxFileSize")) return error;
  if ((error.status ?? error.httpCode) === 413) return tooLarge();
  if (error.httpCode < 500) error.status = error.httpCode;
  return error;
};

/** `maxFiles` for this formidable version, which has no such option; `this` is the form. */
function refuseExtraFiles(_name, file) {
  if (this.openedFiles.length < this.options.maxFiles) return;
  this._error(tooLarge());
  // The form still opens the file it has just announced.
  file.open = () => {};
  file.write = (_chunk, done) => done();
  file.end = (done) => done();
  file.destroy = () => {};
}

/** Fails the form that reads `req` once more than BODY_LIMIT bytes have arrived. */
const limitForm = (req) => {
  let received = 0;
  const count = (chunk) => {
    received += chunk.length;
    if (received <= BODY_LIMIT) return;
    req.off("data", count);
    req.emit("error", tooLarge());
  };
  // Without a form on this request nothing else would handle the error.
  req.on("error", () => {});
  req.on("data", count);
};

const createCallerCheck = (strapi) => {
  const contentTokens = { registry: getRegistry(strapi), check: getCredentialCheck(strapi) };
  const mcpRegistry = createCredentialRegistry({ keepMs: MCP_TOKEN_KEEP_MS });
  const mcpTokens = {
    registry: mcpRegistry,
    check: createCredentialCheck({
      registry: mcpRegistry,
      authenticate: async (_ctx, bearer) => {
        const { authenticated } = await strapi.service("admin::api-token-admin").authenticateAdminToken(bearer);
        return { accepted: authenticated === true };
      },
    }),
  };
  const checkToken = ({ registry, check }, ctx, bearer) => (registry.isKnown(bearer) ? ACCEPTED : check(ctx, bearer));

  return async (ctx, { gated, bearer, sizeLimit }, multipart) => {
    if (!bearer) return UNKNOWN;
    if (gated) return multipart && sizeLimit === UPLOAD_LIMIT ? checkToken(contentTokens, ctx, bearer) : UNKNOWN;
    if (ctx.path?.toLowerCase().replace(/\/$/, "") === MCP_PATH) return checkToken(mcpTokens, ctx, bearer);
    return strapi.sessionManager("admin").validateAccessToken(bearer).isValid ? ACCEPTED : UNKNOWN;
  };
};

const askToRetry = (ctx) => {
  ctx.set("Cache-Control", "no-store");
  ctx.set("Retry-After", "1");
  ctx.status = 503;
  ctx.body = { error: "BUSY" };
};

/**
 * Gives `strapi::body` two sets of limits: its own for everyone, with the files of a form dropped, and
 * for a caller with a valid credential uploads and, outside the gate, TRUSTED_JSON_LIMIT of JSON.
 */
const withCallerLimits = (parser) => (config, context) => {
  const trusted = parser({ ...config, jsonLimit: TRUSTED_JSON_LIMIT }, context);
  const unknown = parser({ ...config, formidable: { ...config.formidable, filter: () => false } }, context);
  const checkCaller = createCallerCheck(context.strapi);
  const reportFailure = createFailureLog(context.strapi, "The body parser could not check a credential");

  const parseForRejected = async (ctx, next) => {
    let parsed = false;
    try {
      await unknown(ctx, () => {
        parsed = true;
        return next();
      });
    } catch (error) {
      throw !parsed && error instanceof PayloadTooLargeError ? unauthorized() : error;
    }
  };

  return async (ctx, next) => {
    const type = ctx.is("multipart");
    if (type === null) return unknown(ctx, next); // no body
    const multipart = Boolean(type);
    const request = classify(ctx);
    const { gated, bearer, declaredLength } = request;
    const large = declaredLength === null || declaredLength > BODY_LIMIT;
    if (!multipart && (!large || gated)) return unknown(ctx, next);
    const { accepted, busy } = await checkCaller(ctx, request, multipart).catch((error) => {
      reportFailure(error);
      return BUSY;
    });
    if (ctx.req.destroyed) return;
    if (accepted) return trusted(ctx, next);
    if (busy) return askToRetry(ctx);
    const rejected = bearer && !gated;
    if (declaredLength > BODY_LIMIT) {
      if (rejected) throw unauthorized();
      if (multipart) throw tooLarge();
    }
    if (multipart) limitForm(ctx.req);
    return rejected ? parseForRejected(ctx, next) : unknown(ctx, next);
  };
};

module.exports = { parseFailure, refuseExtraFiles, withCallerLimits };
