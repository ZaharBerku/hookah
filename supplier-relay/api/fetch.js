"use strict";

const crypto = require("node:crypto");
const https = require("node:https");

const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 3 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 20_000;
const METHODS = new Set(["GET", "POST"]);
const FORWARDED_HEADERS = new Set([
  "user-agent", "accept", "accept-language", "accept-encoding", "cookie", "content-type", "referer",
]);
const RETURNED_HEADERS = ["content-type", "content-encoding", "location", "set-cookie", "retry-after"];

class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class UpstreamFailure extends Error {
  constructor(message, retryable) {
    super(message);
    this.retryable = retryable;
  }
}

const digest = (value) => crypto.createHash("sha256").update(String(value)).digest();

const authorized = (req, secret) => {
  if (!secret) return false;
  const given = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1] ?? "";
  return crypto.timingSafeEqual(digest(given), digest(secret));
};

const allowedHosts = (env) =>
  String(env.RELAY_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

const readInput = async (req) => {
  let parsed;
  try {
    parsed = req.body;
  } catch {
    throw new Refusal(400, "request is not valid JSON");
  }
  if (parsed && typeof parsed === "object" && !Buffer.isBuffer(parsed)) return parsed;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw new Refusal(413, "request is too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Refusal(400, "request is not valid JSON");
  }
};

const parseTarget = (input, hosts) => {
  let url;
  try {
    url = new URL(String(input?.url ?? ""));
  } catch {
    throw new Refusal(400, "url is not a valid URL");
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) {
    throw new Refusal(400, "only plain https:// URLs are accepted");
  }
  const host = url.hostname.toLowerCase();
  if (!hosts.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
    throw new Refusal(403, "host is not allowed");
  }
  const method = String(input.method ?? "GET").toUpperCase();
  if (!METHODS.has(method)) throw new Refusal(400, "method is not allowed");
  const body = input.body === null || input.body === undefined ? null : String(input.body);
  if (body !== null && method !== "POST") throw new Refusal(400, "only POST carries a body");
  const headers = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (FORWARDED_HEADERS.has(name.toLowerCase()) && typeof value === "string") headers[name] = value;
  }
  if (body !== null) headers["Content-Length"] = String(Buffer.byteLength(body));
  return { url, method, headers, body };
};

const returnedHeaders = (headers) =>
  Object.fromEntries(RETURNED_HEADERS.filter((name) => headers[name] !== undefined).map((name) => [name, headers[name]]));

const fetchUpstream = (request, { url, method, headers, body }) =>
  new Promise((resolve, reject) => {
    const upstream = request(url, { agent: false, method, headers }, (response) => {
      const status = response.statusCode ?? 0;
      const kept = returnedHeaders(response.headers);
      if (status < 200 || status >= 300) {
        response.destroy();
        resolve({ status, headers: kept, body: "" });
        return;
      }
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          response.destroy(new UpstreamFailure(`upstream response is larger than ${MAX_RESPONSE_BYTES} bytes`, false));
        } else chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve({ status, headers: kept, body: Buffer.concat(chunks).toString("base64") }));
    });
    upstream.setTimeout(UPSTREAM_TIMEOUT_MS, () => upstream.destroy(new UpstreamFailure("upstream timed out", true)));
    upstream.on("error", reject);
    upstream.end(body ?? undefined);
  });

const answer = (res, status, payload) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(payload));
};

// Fetches one page of an allowed host and returns it as JSON: upstream status, a few headers and the raw body in base64.
// A request that never produced an upstream answer is reported as `{ error, retryable }` with HTTP 200.
const createHandler = ({ request = https.request, env = process.env } = {}) =>
  async (req, res) => {
    try {
      if (req.method !== "POST") throw new Refusal(405, "only POST is accepted");
      if (!authorized(req, String(env.RELAY_SECRET ?? "").trim())) throw new Refusal(401, "unauthorized");
      const target = parseTarget(await readInput(req), allowedHosts(env));
      answer(res, 200, await fetchUpstream(request, target));
    } catch (error) {
      if (error instanceof Refusal) answer(res, error.status, { error: error.message });
      else if (error instanceof UpstreamFailure) answer(res, 200, { error: error.message, retryable: error.retryable });
      else answer(res, 200, { error: `upstream request failed: ${error?.code ?? "unknown"}`, retryable: true });
    }
  };

module.exports = createHandler();
module.exports.createHandler = createHandler;
