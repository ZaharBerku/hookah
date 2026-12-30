import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

import { startStrapi } from "./strapi.mjs";

export const CUSTOMER = "api::customer.customer";
export const CHALLENGE = "api::customer-email-challenge.customer-email-challenge";
export const SESSION = "api::customer-session.customer-session";
export const USER = "plugin::users-permissions.user";
export const AVATAR = "api::customer-avatar.customer-avatar";
export const SCOPES = ["authenticate", "readProfile", "updateProfile", "readAvatar", "putAvatar", "removeAvatar"]
  .map((action) => "api::customer.customer." + action);
export const digest = () => randomBytes(32).toString("hex");
export const password = "  Світанок на озері 🛶 ";
export const credentials = (email) => ({ email, password });

async function smtpSink() {
  const messages = [];
  let refuse;
  const rejectNext = () => new Promise((resolve) => { refuse = resolve; });
  const server = createServer((socket) => {
    socket.on("error", () => {});
    const reply = (line) => socket.write(line + "\r\n");
    let data;
    reply("220 localhost");
    createInterface({ input: socket }).on("line", (line) => {
      if (data && line !== ".") return data.push(line);
      if (data) {
        if (refuse) {
          data = null;
          refuse();
          refuse = null;
          return reply("451 Temporarily unavailable");
        }
        const [headers, ...rest] = data.join("\n").split("\n\n");
        const plain = rest.join("\n\n").split(/\n--[^\n]+/)[0];
        const [part, ...content] = plain.split("\n\n");
        const text = content.join("\n\n");
        const body = /encoding: base64/i.test(part)
          ? Buffer.from(text, "base64").toString()
          : text.replace(/=\n/g, "");
        messages.push({ headers, body });
        data = null;
      } else if (line === "DATA") {
        data = [];
        return reply("354 Ready");
      } else if (line === "QUIT") {
        return socket.end("221 Bye\r\n");
      }
      reply("250 OK");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, messages, rejectNext };
}

export async function customerApp(name, enabled = true) {
  const { server, messages, rejectNext } = await smtpSink();
  const appEnv = {
    MCP_ENABLED: "true",
    CUSTOMER_ACCOUNT_ENABLED: String(enabled),
    CUSTOMER_ACCOUNT_SECRET: digest(),
    ORDER_PORTAL_ENABLED: "true",
    CUSTOMER_ORDER_INDEX_SECRET: digest(),
    CUSTOMER_EMAIL_FROM: "shop@example.test",
    CUSTOMER_SMTP_HOST: "127.0.0.1",
    CUSTOMER_SMTP_PORT: String(server.address().port),
  };
  let instance;
  try {
    instance = await startStrapi({ name, listen: true, env: appEnv });
    const { strapi, url } = instance;
    const makeToken = async (permissions) => (await strapi.service("admin::api-token-content-api").create({
      name: digest(), description: "", type: "custom", lifespan: null, permissions,
    })).accessKey;
    const token = await makeToken(SCOPES);
    const request = async (operation, input, context = {}, bearer = token) => {
      const response = await fetch(url + "/api/customer/" + operation, {
        method: "POST",
        headers: { "content-type": "application/json", ...(bearer && { authorization: "Bearer " + bearer }) },
        body: JSON.stringify({ input, ip: "192.0.2.1", locale: "uk", ...context }),
      });
      const body = await response.json();
      return { status: response.status, cache: response.headers.get("cache-control"), body };
    };
    const post = (action, ...args) => request("auth/" + action, ...args);
    const ok = async (...args) => {
      const { status, body, cache } = await post(...args);
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(cache, "private, no-store");
      return body;
    };
    const mail = async (email, offset = 0) => {
      for (let i = 0; i < 150; ++i) {
        const message = messages.slice(offset).find((item) => item.headers.includes("To: " + email));
        if (message) return message;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail("Expected a message in the loopback SMTP sink");
    };
    const code = async (...args) => {
      const message = await mail(...args);
      assert.match(message.headers, /From: shop@example\.test/i);
      const value = message.body.match(/\b\d{8}\b/)?.[0];
      assert.ok(value, "Expected an eight-digit code");
      return value;
    };
    const register = async (email) => {
      const registrationDigest = digest();
      const offset = messages.length;
      const result = await ok("register", credentials(email), { registrationDigest });
      assert.deepEqual(Object.keys(result), ["requestId"]);
      return { requestId: result.requestId, code: await code(email.trim().toLowerCase(), offset), registrationDigest };
    };
    const signup = async (email) => {
      const { registrationDigest, ...input } = await register(email);
      const sessionDigest = digest();
      await ok("confirm", input, { registrationDigest, newSessionDigest: sessionDigest });
      return sessionDigest;
    };
    const login = async (email, secret = password, previous) => {
      const newSessionDigest = digest();
      await ok("login", { email, password: secret }, { sessionDigest: previous, newSessionDigest });
      return newSessionDigest;
    };
    const customer = async (email) => {
      const sessionDigest = await signup(email);
      const context = { sessionDigest };
      const read = async () => (await request("profile/read", {}, context)).body;
      const { sessionVersion } = await read();
      const act = (operation, input) => request(operation, { sessionVersion, ...input }, context);
      return { sessionDigest, sessionVersion, read, act };
    };
    return {
      strapi, url, appEnv, messages, rejectNext, request, customer, post, ok, mail, code, signup, register, login, makeToken, token,
      stop: async () => {
        server.close();
        await instance.stop();
      },
    };
  } catch (error) {
    server.close();
    await instance?.stop();
    throw error;
  }
}
