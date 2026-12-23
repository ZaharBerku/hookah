"use strict";

const { PRIVATE_HOST_MESSAGE, createPublicLookup, parseHttpsUrl } = require("../net/public-url");
const { httpsGet } = require("../net/https-get");
const { REFUSED: RELAY_REFUSED } = require("../net/relay");

const DEFAULTS = {
  delayMs: 1000,
  timeoutMs: 20_000,
  retries: 2,
  minRetryDelayMs: 1000,
  maxRetryAfterMs: 60_000,
  maxBytes: 5 * 1024 * 1024,
  maxRedirects: 3,
};
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const RETRY_AFTER_STATUSES = new Set([429, 503]);
const PERMANENT_DNS_CODES = new Set(["ENOTFOUND", "EAI_FAIL", "EAI_NODATA", "ENODATA", "EAI_NONAME"]);
const CREDENTIALS_MESSAGE = "URLs with credentials are not accepted";
const REQUEST_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
  Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ru,uk;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
};

class HttpError extends Error {
  constructor(message, { url, status = null, retryable = false, retryAfterMs = null, code } = {}) {
    super(url ? `${message} (${url})` : message);
    this.name = "HttpError";
    this.url = url ?? null;
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const definedOnly = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

const parseTarget = (raw, base) => {
  const url = parseHttpsUrl(raw, base);
  if (url.username || url.password) throw new Error(CREDENTIALS_MESSAGE);
  return url;
};

const decoderFor = (contentType) => {
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType ?? "")?.[1];
  try {
    return new TextDecoder(charset || "utf-8");
  } catch {
    return new TextDecoder("utf-8");
  }
};

const retryAfterMs = (value, now) => {
  if (typeof value !== "string" || value.trim() === "") return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now());
};

const transportError = (error, url) => {
  if (error?.message === PRIVATE_HOST_MESSAGE) return new HttpError(PRIVATE_HOST_MESSAGE, { url });
  if (error?.code === RELAY_REFUSED) {
    return Object.assign(new HttpError(error.message, { url, code: RELAY_REFUSED }), { cause: error });
  }
  if (PERMANENT_DNS_CODES.has(error?.code) || error?.code === "EAI_AGAIN") {
    return Object.assign(
      new HttpError(`DNS lookup failed: ${error.code}`, { url, retryable: error.code === "EAI_AGAIN" }),
      { cause: error }
    );
  }
  return Object.assign(new HttpError(`network error: ${error?.code ?? error?.message ?? error}`, { url, retryable: true }), {
    cause: error,
  });
};

// Keeps name=value pairs per host only; cookie attributes other than an expiring Max-Age or Expires are ignored.
const createCookieJar = (now) => {
  const hosts = new Map();
  return {
    store(host, setCookie) {
      const cookies = hosts.get(host) ?? new Map();
      for (const line of [].concat(setCookie ?? [])) {
        const [pair, ...attributes] = String(line).split(";");
        const separator = pair.indexOf("=");
        if (separator <= 0) continue;
        const name = pair.slice(0, separator).trim();
        const value = pair.slice(separator + 1).trim();
        const expired = attributes.some((attribute) => {
          if (/^\s*max-age\s*=\s*(0|-\d+)\s*$/i.test(attribute)) return true;
          const expires = /^\s*expires\s*=(.*)$/i.exec(attribute);
          return expires !== null && Date.parse(expires[1]) <= now();
        });
        if (expired || value === "" || value === "deleted") cookies.delete(name);
        else cookies.set(name, value);
      }
      hosts.set(host, cookies);
    },
    header(host) {
      const cookies = hosts.get(host);
      if (!cookies || cookies.size === 0) return null;
      return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    },
  };
};

const formBody = (form) => new URLSearchParams(Object.entries(form).map(([key, value]) => [key, String(value)])).toString();

// `cookies: true` keeps the session cookies of every response, redirects included, for later requests.
// `form` in the per-call options sends a POST with a urlencoded body; any redirect after it is followed as a GET.
const createHttpClient = ({
  request = httpsGet, lookup, sleep = defaultSleep, now = Date.now, cookies = false,
  rateLimit = { queue: Promise.resolve(), lastFinishedAt: null }, ...options
} = {}) => {
  const settings = { ...DEFAULTS, ...definedOnly(options) };
  const connectLookup = createPublicLookup(lookup);
  const jar = cookies ? createCookieJar(now) : null;

  const requestHeaders = (url, body) => {
    const cookie = jar?.header(url.hostname);
    return {
      ...REQUEST_HEADERS,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === null ? {} : { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": String(Buffer.byteLength(body)) }),
    };
  };

  const attempt = async (startUrl, options) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    let url = startUrl;
    let body = options.form ? formBody(options.form) : null;
    try {
      for (let hop = 0; ; hop += 1) {
        const response = await request(url, {
          headers: requestHeaders(url, body),
          lookup: connectLookup,
          signal: controller.signal,
          maxBytes: options.maxBytes,
          tooLarge: () => new HttpError(`response is larger than ${options.maxBytes} bytes`, { url: url.href }),
          decompress: true,
          ...(body === null ? {} : { method: "POST", body }),
        });
        const { status, headers = {} } = response;
        jar?.store(url.hostname, headers["set-cookie"]);
        if (REDIRECT_STATUSES.has(status) && headers.location) {
          if (hop >= options.maxRedirects) throw new HttpError("too many redirects", { url: url.href, status, code: "REDIRECT_LIMIT" });
          let nextUrl;
          try {
            nextUrl = parseTarget(headers.location, url);
          } catch (error) {
            throw new HttpError(`redirect refused: ${error.message}`, { url: url.href, status, code: "REDIRECT_REFUSED" });
          }
          if (options.allowRedirect && !options.allowRedirect(nextUrl)) {
            throw new HttpError("redirect refused", { url: url.href, status, code: "REDIRECT_REFUSED" });
          }
          url = nextUrl;
          body = null;
          continue;
        }
        if (status < 200 || status >= 300) {
          throw new HttpError(`HTTP ${status}`, {
            url: url.href,
            status,
            retryable: status === 429 || status >= 500,
            retryAfterMs: RETRY_AFTER_STATUSES.has(status) ? retryAfterMs(headers["retry-after"], now) : null,
          });
        }
        const text = decoderFor(headers["content-type"]).decode(response.body ?? Buffer.alloc(0));
        return { url: url.href, status, text };
      }
    } catch (error) {
      if (controller.signal.aborted) {
        throw new HttpError(`request timed out after ${options.timeoutMs} ms`, { url: url.href, retryable: true });
      }
      if (error instanceof HttpError) throw error;
      throw transportError(error, url.href);
    } finally {
      clearTimeout(timer);
    }
  };

  const retryDelay = (error, failures, options) => {
    const backoff = Math.max(options.delayMs, options.minRetryDelayMs) * 2 ** (failures + 1);
    if (error.retryAfterMs === null || error.retryAfterMs === undefined) return backoff;
    return Math.max(backoff, Math.min(error.retryAfterMs, options.maxRetryAfterMs));
  };

  const run = async (url, options) => {
    if (rateLimit.lastFinishedAt !== null) {
      const wait = options.delayMs - (now() - rateLimit.lastFinishedAt);
      if (wait > 0) await sleep(wait);
    }
    try {
      for (let failures = 0; ; failures += 1) {
        try {
          return await attempt(url, options);
        } catch (error) {
          if (!error.retryable || failures >= options.retries) throw error;
          await sleep(retryDelay(error, failures, options));
        }
      }
    } finally {
      rateLimit.lastFinishedAt = now();
    }
  };

  const fetchText = (raw, overrides = {}) => {
    let url;
    try {
      url = parseTarget(raw);
    } catch (error) {
      return Promise.reject(error);
    }
    const options = { ...settings, ...definedOnly(overrides) };
    const result = rateLimit.queue.then(() => run(url, options));
    rateLimit.queue = result.catch(() => {});
    return result;
  };

  return { fetchText };
};

const defaultClient = createHttpClient();
const fetchText = (url, options) => defaultClient.fetchText(url, options);

module.exports = { DEFAULTS, HttpError, createHttpClient, fetchText };
