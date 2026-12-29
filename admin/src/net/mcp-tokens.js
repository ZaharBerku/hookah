"use strict";

const { createCredentialCheck, createCredentialRegistry } = require("./request-gate");

const instances = new WeakMap();

const createMcpTokens = (strapi) => {
  const registry = createCredentialRegistry();
  const authenticate = async (_ctx, bearer) => {
    const { authenticated } = await strapi.service("admin::api-token-admin").authenticateAdminToken(bearer);
    return authenticated === true ? { accepted: true } : { refusal: true };
  };
  return { registry, check: createCredentialCheck({ registry, authenticate }) };
};

/** The admin tokens MCP clients send: those Strapi has accepted, and the shared check for the others. */
function getMcpTokens(strapi) {
  let tokens = instances.get(strapi);
  if (!tokens) {
    tokens = createMcpTokens(strapi);
    instances.set(strapi, tokens);
  }
  return tokens;
}

module.exports = { getMcpTokens };
