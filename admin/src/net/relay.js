"use strict";

const { promisify } = require("node:util");
const zlib = require("node:zlib");

const DECODERS = {
  gzip: promisify(zlib.gunzip),
  "x-gzip": promisify(zlib.gunzip),
  deflate: promisify(zlib.inflate),
  br: promisify(zlib.brotliDecompress),
};
const ENVELOPE_OVERHEAD_BYTES = 64 * 1024;
const REFUSED = "RELAY_REFUSED";

// Marks a failure that another attempt cannot fix.
const refused = (message) => Object.assign(new Error(message), { code: REFUSED });

const hostList = (value) =>
  String(value ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

const hostMatches = (hosts, hostname) => {
  const host = String(hostname).toLowerCase();
  return hosts.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
};

const relayFor = (url, env = process.env) => {
  const endpoint = String(env.SUPPLIER_RELAY_URL ?? "").trim();
  const secret = String(env.SUPPLIER_RELAY_SECRET ?? "").trim();
  if (!endpoint || !secret) return null;
  if (!hostMatches(hostList(env.SUPPLIER_RELAY_HOSTS), url.hostname)) return null;
  if (!URL.canParse(endpoint)) throw refused("SUPPLIER_RELAY_URL is not a valid URL");
  return { endpoint: new URL(endpoint), secret };
};

const decoded = async (raw, headers, maxBytes, tooLarge) => {
  const encoding = String(headers["content-encoding"] ?? "").trim().toLowerCase();
  if (encoding === "" || encoding === "identity") return raw;
  if (!Object.hasOwn(DECODERS, encoding)) throw new Error(`unsupported content encoding "${encoding}"`);
  try {
    return await DECODERS[encoding](raw, { maxOutputLength: maxBytes });
  } catch (error) {
    if (error?.code === "ERR_BUFFER_TOO_LARGE") throw tooLarge();
    throw error;
  }
};

// Same contract as a direct request: no redirects followed, `body` is null unless 2xx.
const requestViaRelay = async (
  direct,
  relay,
  url,
  { headers = {}, lookup, signal, maxBytes, tooLarge, decompress = false, send, method, body = null }
) => {
  const payload = JSON.stringify({ url: url.href, method: method ?? "GET", headers, body });
  const response = await direct(relay.endpoint, {
    headers: {
      Authorization: `Bearer ${relay.secret}`,
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload)),
    },
    lookup,
    signal,
    maxBytes: Math.ceil((maxBytes * 4) / 3) + ENVELOPE_OVERHEAD_BYTES,
    tooLarge,
    method: "POST",
    body: payload,
    ...(send ? { send } : {}),
  });
  if (response.status !== 200) {
    const message = `relay answered HTTP ${response.status}`;
    const final = response.status >= 400 && response.status < 500 && response.status !== 429;
    throw final ? refused(message) : new Error(message);
  }
  let envelope;
  try {
    envelope = JSON.parse(response.body.toString("utf8"));
  } catch {
    throw new Error("relay answered with invalid JSON");
  }
  if (typeof envelope?.error === "string") {
    const message = `relay: ${envelope.error}`;
    throw envelope.retryable === false ? refused(message) : new Error(message);
  }
  const status = Number(envelope?.status);
  if (!Number.isInteger(status)) throw new Error("relay answer has no status");
  const upstreamHeaders = envelope.headers ?? {};
  if (status < 200 || status >= 300) return { status, headers: upstreamHeaders, body: null };
  const raw = Buffer.from(String(envelope.body ?? ""), "base64");
  if (raw.length > maxBytes) throw tooLarge();
  return {
    status,
    headers: upstreamHeaders,
    body: decompress ? await decoded(raw, upstreamHeaders, maxBytes, tooLarge) : raw,
  };
};

module.exports = { REFUSED, relayFor, requestViaRelay };
