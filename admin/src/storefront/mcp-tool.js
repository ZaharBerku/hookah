"use strict";

const { refreshStorefrontCoalesced } = require("./refresh");
const { REFRESH_PERMISSION } = require("./admin-route");

const TOOL_NAME = "refresh_storefront";

const buildOutputSchema = (z) =>
  z.object({
    ok: z.boolean(),
    status: z.number().int().nullable(),
    revalidatedAt: z.string().optional(),
    error: z.string().optional(),
  });

const buildRefreshTool = (z) => ({
  name: TOOL_NAME,
  title: "Refresh storefront",
  description:
    "Publishes the current catalog from Strapi to the storefront (prices, stock, published products). Pages keep showing their previous version until the new one is ready. Takes no arguments. Use it after editing products when the site must update now.",
  auth: {
    policies: [{ action: REFRESH_PERMISSION[0], subject: REFRESH_PERMISSION[1] }],
  },
  resolveOutputSchema: () => buildOutputSchema(z),
  createHandler: (strapi) => async () => {
    const result = await refreshStorefrontCoalesced(strapi, { reason: "an MCP request" });
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result,
      ...(result.ok ? {} : { isError: true }),
    };
  },
});

const loadZod = () => {
  try {
    const { z } = require("@strapi/utils");
    return typeof z?.object === "function" ? z : null;
  } catch {
    return null;
  }
};

/** Registers a tool through Strapi's internal MCP API; boot goes on with a warning when that API changed. */
const registerMcpTool = (strapi, name, build, zod = loadZod()) => {
  try {
    const mcp = strapi.ai?.mcp;
    if (typeof mcp?.registerTool !== "function" || !zod) {
      strapi.log.warn(`MCP tool ${name} is not registered: this Strapi has no compatible MCP tool API`);
      return false;
    }
    mcp.registerTool(build(zod));
    return true;
  } catch (error) {
    strapi.log.warn(`MCP tool ${name} is not registered: ${error?.message ?? error}`);
    return false;
  }
};

const registerStorefrontMcpTool = (strapi, { zod = loadZod() } = {}) =>
  registerMcpTool(strapi, TOOL_NAME, buildRefreshTool, zod);

module.exports = { TOOL_NAME, buildRefreshTool, registerMcpTool, registerStorefrontMcpTool };
