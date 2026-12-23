"use strict";

const { PayloadTooLargeError } = require("@strapi/utils").errors;
const {
  BODY_LIMIT,
  UPLOAD_LIMIT,
  classify,
  createCredentialCheck,
  createCredentialRegistry,
  getCredentialCheck,
  getRegistry,
} = require("./request-gate");

const TRUSTED_JSON_LIMIT = "1mb";
const MCP_PATH = "/mcp";
const MCP_TOKEN_KEEP_MS = 10 * 60_000;

const tooLarge = () => new PayloadTooLargeError("Request body too large");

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

const createTrust = (strapi) => {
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
  const accepts = async ({ registry, check }, ctx, bearer) =>
    registry.isKnown(bearer) || (await check(ctx, bearer)).accepted === true;

  return async (ctx, { gated, bearer, sizeLimit }, multipart) => {
    if (!bearer) return false;
    if (gated) return multipart && sizeLimit === UPLOAD_LIMIT && accepts(contentTokens, ctx, bearer);
    if (ctx.path.toLowerCase().replace(/\/$/, "") === MCP_PATH) return accepts(mcpTokens, ctx, bearer);
    return strapi.sessionManager("admin").validateAccessToken(bearer).isValid;
  };
};

/**
 * Gives `strapi::body` two sets of limits. Its configuration applies to everyone, except that a form
 * from an unknown caller is read up to BODY_LIMIT and its files are dropped. A caller whose credential
 * is valid may upload files and, outside GraphQL and the content API, send TRUSTED_JSON_LIMIT of JSON.
 */
const withCallerLimits = (parser) => (config, context) => {
  const trusted = parser({ ...config, jsonLimit: TRUSTED_JSON_LIMIT }, context);
  const unknown = parser({ ...config, formidable: { ...config.formidable, filter: () => false } }, context);
  const isTrusted = createTrust(context.strapi);

  return async (ctx, next) => {
    const type = ctx.is("multipart");
    if (type === null) return unknown(ctx, next); // no body
    const multipart = Boolean(type);
    const request = classify(ctx);
    const large = request.declaredLength === null || request.declaredLength > BODY_LIMIT;
    if (!multipart && (!large || request.gated)) return unknown(ctx, next);
    if (await isTrusted(ctx, request, multipart).catch(() => false)) return trusted(ctx, next);
    if (multipart) {
      if (request.declaredLength > BODY_LIMIT) throw tooLarge();
      limitForm(ctx.req);
    }
    return unknown(ctx, next);
  };
};

module.exports = { parseFailure, refuseExtraFiles, withCallerLimits };
