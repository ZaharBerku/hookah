"use strict";

const https = require("node:https");
const zlib = require("node:zlib");
const { pipeline } = require("node:stream");
const { publicLookup } = require("./public-url");
const { relayFor, requestViaRelay } = require("./relay");

const DECODERS = {
  gzip: () => zlib.createGunzip(),
  "x-gzip": () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
};

const openResponse = (send, url, options, body) =>
  new Promise((resolve, reject) => {
    const request = send(url, options, resolve);
    request.on("error", reject);
    if (body !== null) request.end(body);
  });

const decodedBody = (response) => {
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  if (encoding === "" || encoding === "identity") return response;
  if (!Object.hasOwn(DECODERS, encoding)) throw new Error(`unsupported content encoding "${encoding}"`);
  return pipeline(response, DECODERS[encoding](), () => {});
};

// Does not follow redirects; `body` is null unless 2xx. `maxBytes` caps the declared length and the bytes
// read (after decoding when `decompress` is set). A request `body` is sent with the given `method`.
const directGet = async (
  url,
  {
    headers = {},
    lookup = publicLookup,
    signal,
    maxBytes,
    tooLarge,
    decompress = false,
    get = https.get,
    method,
    body = null,
    send = https.request,
  }
) => {
  const response = await (body === null
    ? openResponse(get, url, { agent: false, headers, lookup, signal }, null)
    : openResponse(send, url, { agent: false, method, headers, lookup, signal }, body));
  const status = response.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    response.destroy();
    return { status, headers: response.headers, body: null };
  }
  try {
    if (Number(response.headers["content-length"]) > maxBytes) throw tooLarge();
    const chunks = [];
    let size = 0;
    for await (const chunk of decompress ? decodedBody(response) : response) {
      size += chunk.length;
      if (size > maxBytes) throw tooLarge();
      chunks.push(chunk);
    }
    return { status, headers: response.headers, body: Buffer.concat(chunks) };
  } finally {
    response.destroy();
  }
};

// Hosts listed for the relay are requested through it, with the same result shape; `env` overrides process.env.
const httpsGet = async (url, options) => {
  const relay = relayFor(url, options.env);
  return relay ? requestViaRelay(directGet, relay, url, options) : directGet(url, options);
};

module.exports = { httpsGet };
