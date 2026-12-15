"use strict";

const crypto = require("node:crypto");

const SHEETS_URL = "https://sheets.googleapis.com/v4/spreadsheets";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const DEFAULT_TIMEOUT_MS = 10_000;
const JWT_LIFETIME_S = 3600;
const TOKEN_MARGIN_MS = 60_000;

class SheetsError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = "SheetsError";
    this.status = status;
  }
}

const b64url = (input) => Buffer.from(input).toString("base64url");

const scrubWith = (secrets) => (text) =>
  secrets.reduce((out, secret) => (secret ? out.split(secret).join("<redacted>") : out), String(text));

const isTimeout = (error) => error?.name === "TimeoutError" || error?.name === "AbortError";

const createSheetsClient = ({
  sheetId,
  clientEmail,
  privateKey,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetch: fetchImpl = globalThis.fetch,
  now = Date.now,
}) => {
  if (!sheetId || !clientEmail || !privateKey) throw new SheetsError("Order report credentials are not configured");

  const secrets = new Set([privateKey]);
  const scrub = (text) => scrubWith([...secrets])(text);

  let token = null;
  let tokenExpiresAt = 0;

  const signJwt = () => {
    const issuedAt = Math.floor(now() / 1000);
    const claims = { iss: clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: issuedAt, exp: issuedAt + JWT_LIFETIME_S };
    const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}`;
    let signature;
    try {
      signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(privateKey);
    } catch {
      throw new SheetsError("Order report private key is invalid");
    }
    const jwt = `${unsigned}.${b64url(signature)}`;
    secrets.add(jwt);
    return jwt;
  };

  const send = async (url, init) => {
    let response;
    try {
      response = await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new SheetsError(isTimeout(error) ? "Google request timed out" : "Google is unreachable");
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { response, body };
  };

  const failure = (what, response, body) => {
    const detail = body?.error?.message ?? body?.error_description ?? body?.error;
    const text = typeof detail === "string" ? `: ${scrub(detail).slice(0, 300)}` : "";
    return new SheetsError(`${what} answered HTTP ${response.status}${text}`, response.status);
  };

  const fetchToken = async () => {
    const assertion = signJwt();
    const { response, body } = await send(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
    });
    if (!response.ok || typeof body?.access_token !== "string" || !body.access_token) {
      throw failure("Google token endpoint", response, body);
    }
    token = body.access_token;
    secrets.add(token);
    const lifetimeS = Number(body.expires_in) || JWT_LIFETIME_S;
    tokenExpiresAt = now() + lifetimeS * 1000 - TOKEN_MARGIN_MS;
    return token;
  };

  const accessToken = async () => (token && now() < tokenExpiresAt ? token : fetchToken());

  const api = async (method, path, { query, body } = {}) => {
    const url = `${SHEETS_URL}/${encodeURIComponent(sheetId)}${path}${query ? `?${query}` : ""}`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const bearer = await accessToken();
      const { response, body: payload } = await send(url, {
        method,
        headers: {
          authorization: `Bearer ${bearer}`,
          ...(body !== undefined && { "content-type": "application/json" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (response.status === 401 && attempt === 0) {
        token = null;
        continue;
      }
      if (!response.ok) throw failure("Google Sheets", response, payload);
      return payload ?? {};
    }
    throw new SheetsError("Google Sheets rejected the access token", 401);
  };

  const renderQuery = (render) => `valueRenderOption=${encodeURIComponent(render)}`;
  const rangeParams = (ranges) => ranges.map((range) => `ranges=${encodeURIComponent(range)}`).join("&");

  return {
    getValues: async (range, { render = "UNFORMATTED_VALUE" } = {}) => {
      const result = await api("GET", `/values/${encodeURIComponent(range)}`, { query: renderQuery(render) });
      return result.values ?? [];
    },
    batchGet: async (ranges, { render = "UNFORMATTED_VALUE" } = {}) => {
      const result = await api("GET", "/values:batchGet", { query: `${rangeParams(ranges)}&${renderQuery(render)}` });
      return (result.valueRanges ?? []).map((entry) => entry.values ?? []);
    },
    batchUpdate: async (data) => {
      await api("POST", "/values:batchUpdate", { body: { valueInputOption: "RAW", data } });
    },
    sheetTitles: async () => {
      const result = await api("GET", "", { query: "fields=sheets.properties.title" });
      return (result.sheets ?? []).map((sheet) => sheet.properties?.title).filter(Boolean);
    },
    addSheet: async (title) => {
      await api("POST", ":batchUpdate", { body: { requests: [{ addSheet: { properties: { title } } }] } });
    },
  };
};

module.exports = { SCOPE, SHEETS_URL, SheetsError, TOKEN_URL, createSheetsClient };
