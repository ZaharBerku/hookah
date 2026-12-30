import { randomUUID } from "node:crypto";

const PROTOCOL_VERSION = "2025-06-18";
const EXPLORER_ACTION = /explorer\.(read|create|update)$/;

/** JSON-RPC calls to the MCP endpoint of a listening test app; `baseUrl` is read at each call. */
export const createMcpClient = (baseUrl, clientName = "supplier") => {
  const mcp = async (method, params, token) => {
    const response = await fetch(`${baseUrl()}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL_VERSION,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method, params }),
    });
    const text = await response.text();
    const payload =
      text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5))
        .join("") || text;
    return { status: response.status, body: payload ? JSON.parse(payload) : null };
  };

  const initialize = (token) =>
    mcp("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: clientName, version: "0" } }, token);

  const callTool = async (name, args, token) => {
    await initialize(token);
    const { body } = await mcp("tools/call", { name, arguments: args }, token);
    return body.result ?? body.error;
  };

  return { mcp, initialize, callTool };
};

/**
 * Creates an admin API token of `owner` from the super admin's content permissions on `subjects`.
 * `actions` narrows the copied explorer actions; `adjust` may change a permission or drop it by returning null.
 */
export const tokenFor = async (strapi, subjects, owner, adjust = (permission) => permission, { actions = EXPLORER_ACTION } = {}) => {
  const superAdmin = await strapi.service("admin::role").getSuperAdmin();
  const granted = await strapi.db.query("admin::permission").findMany({
    where: { role: superAdmin.id, subject: { $in: subjects } },
  });
  const { accessKey } = await strapi.service("admin::api-token-admin").create(
    {
      name: `mcp ${randomUUID()}`,
      description: "",
      lifespan: null,
      adminPermissions: granted
        .filter(({ action }) => actions.test(action))
        .map(({ action, subject, properties }) => adjust({ action, subject, properties, conditions: [] }))
        .filter(Boolean),
    },
    owner
  );
  return accessKey;
};

export const READ_ONLY = { actions: /explorer\.read$/ };

export const createOwner = async (strapi) => {
  const superAdmin = await strapi.service("admin::role").getSuperAdmin();
  return strapi.service("admin::user").create({
    email: `owner-${randomUUID()}@example.com`,
    firstname: "Owner",
    lastname: "Test",
    password: "Test-password-1",
    isActive: true,
    roles: [superAdmin.id],
  });
};
