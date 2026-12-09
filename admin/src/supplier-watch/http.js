"use strict";

const { assertPublicHost, parseHttpsUrl } = require("../net/public-url");

const DEFAULTS = {
  delayMs: 1000,
  timeoutMs: 20_000,
  retries: 2,
  maxBytes: 5 * 1024 * 1024,
  maxRedirects: 3,
};
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const REQUEST_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
  Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ru,uk;q=0.9",
};

class HttpError extends Error {
  constructor(message, { url, status = null, retryable = false } = {}) {
    super(url ? `${message} (${url})` : message);
    this.name = "HttpError";
    this.url = url ?? null;
    this.status = status;
    this.retryable = retryable;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const decoderFor = (contentType) => {
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType ?? "")?.[1];
  try {
    return new TextDecoder(charset || "utf-8");
  } catch {
    return new TextDecoder("utf-8");
  }
};

const readBody = async (response, { maxBytes, url }) => {
  const tooLarge = () => new HttpError(`response is larger than ${maxBytes} bytes`, { url });
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return decoderFor(response.headers.get("content-type")).decode(Buffer.concat(chunks));
};

const createHttpClient = ({ fetch = (...args) => globalThis.fetch(...args), lookup, sleep = defaultSleep, now = Date.now, ...defaults } = {}) => {
  const settings = { ...DEFAULTS, ...defaults };
  let queue = Promise.resolve();
  let lastFinishedAt = null;

  const attempt = async (startUrl, options) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    let url = startUrl;
    try {
      for (let hop = 0; ; hop += 1) {
        await assertPublicHost(url, lookup);
        const response = await fetch(url.href, {
          method: "GET",
          headers: REQUEST_HEADERS,
          redirect: "manual",
          signal: controller.signal,
        });
        const location = response.headers.get("location");
        if (REDIRECT_STATUSES.has(response.status) && location) {
          await response.body?.cancel().catch(() => {});
          if (hop >= options.maxRedirects) throw new HttpError("too many redirects", { url: url.href });
          url = parseHttpsUrl(location, url);
          continue;
        }
        if (response.status < 200 || response.status >= 300) {
          await response.body?.cancel().catch(() => {});
          throw new HttpError(`HTTP ${response.status}`, {
            url: url.href,
            status: response.status,
            retryable: response.status === 429 || response.status >= 500,
          });
        }
        const text = await readBody(response, { maxBytes: options.maxBytes, url: url.href });
        return { url: url.href, status: response.status, text };
      }
    } catch (error) {
      if (controller.signal.aborted) {
        throw new HttpError(`request timed out after ${options.timeoutMs} ms`, { url: url.href, retryable: true });
      }
      if (error instanceof HttpError) throw error;
      if (error instanceof TypeError && error.message === "fetch failed") {
        throw Object.assign(new HttpError(`network error: ${error.cause?.message ?? error.message}`, { url: url.href, retryable: true }), { cause: error });
      }
      if (error?.code === "EAI_AGAIN") {
        throw Object.assign(new HttpError(`DNS lookup failed: ${error.message}`, { url: url.href, retryable: true }), { cause: error });
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };

  const run = async (url, options) => {
    if (lastFinishedAt !== null) {
      const wait = options.delayMs - (now() - lastFinishedAt);
      if (wait > 0) await sleep(wait);
    }
    try {
      for (let failures = 0; ; failures += 1) {
        try {
          return await attempt(url, options);
        } catch (error) {
          if (!error.retryable || failures >= options.retries) throw error;
          await sleep(options.delayMs * 2 ** (failures + 1));
        }
      }
    } finally {
      lastFinishedAt = now();
    }
  };

  const fetchText = (raw, overrides = {}) => {
    let url;
    try {
      url = parseHttpsUrl(raw);
    } catch (error) {
      return Promise.reject(error);
    }
    const options = { ...settings, ...overrides };
    const result = queue.then(() => run(url, options));
    queue = result.catch(() => {});
    return result;
  };

  return { fetchText };
};

const defaultClient = createHttpClient();
const fetchText = (url, options) => defaultClient.fetchText(url, options);

module.exports = { DEFAULTS, HttpError, createHttpClient, fetchText };
