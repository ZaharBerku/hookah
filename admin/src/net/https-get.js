"use strict";

const https = require("node:https");
const zlib = require("node:zlib");
const { pipeline } = require("node:stream");
const { publicLookup } = require("./public-url");

const DECODERS = {
  gzip: () => zlib.createGunzip(),
  "x-gzip": () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
};

const openResponse = (get, url, options) =>
  new Promise((resolve, reject) => {
    const request = get(url, options, resolve);
    request.on("error", reject);
  });

const decodedBody = (response) => {
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  if (encoding === "" || encoding === "identity") return response;
  if (!Object.hasOwn(DECODERS, encoding)) throw new Error(`unsupported content encoding "${encoding}"`);
  return pipeline(response, DECODERS[encoding](), () => {});
};

/**
 * One GET without following redirects. The guarded `lookup` runs when the socket connects, so the
 * checked address is the one used. Resolves `{ status, headers, body }`; `body` is null unless 2xx.
 * `maxBytes` caps the declared length and the bytes read (after decoding when `decompress` is set).
 */
const httpsGet = async (
  url,
  { headers = {}, lookup = publicLookup, signal, maxBytes, tooLarge, decompress = false, get = https.get }
) => {
  const response = await openResponse(get, url, { agent: false, headers, lookup, signal });
  const status = response.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    response.resume();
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

module.exports = { httpsGet };
