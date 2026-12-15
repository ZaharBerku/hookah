"use strict";

const crypto = require("node:crypto");

const SHEETS_URL = "https://sheets.googleapis.com/v4/spreadsheets";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const DEFAULT_TIMEOUT_MS = 10_000;
const JWT_LIFETIME_S = 3600;
const TOKEN_MARGIN_MS = 60_000;
const GRID_FIELDS = "sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))";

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

  let token = null;
  let tokenExpiresAt = 0;
  let pendingToken = null;
  let currentJwt = null;

  const scrub = (text, ...extra) => scrubWith([privateKey, currentJwt, token, ...extra])(text);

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
    currentJwt = `${unsigned}.${b64url(signature)}`;
    return currentJwt;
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
      if (response.ok) throw new SheetsError(`Google answered HTTP ${response.status} with an unreadable body`, response.status);
    }
    return { response, body };
  };

  const failure = (what, response, body, ...extra) => {
    const detail = body?.error?.message ?? body?.error_description ?? body?.error;
    const text = typeof detail === "string" ? `: ${scrub(detail, ...extra).slice(0, 300)}` : "";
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
    const lifetimeS = Number(body.expires_in) || JWT_LIFETIME_S;
    tokenExpiresAt = now() + lifetimeS * 1000 - TOKEN_MARGIN_MS;
    return token;
  };

  const accessToken = async () => {
    if (token && now() < tokenExpiresAt) return token;
    pendingToken ??= fetchToken().finally(() => {
      pendingToken = null;
    });
    return pendingToken;
  };

  const api = async (method, path, { query, body } = {}) => {
    const url = `${SHEETS_URL}/${encodeURIComponent(sheetId)}${path}${query ? `?${query}` : ""}`;
    for (let attempt = 0; ; attempt += 1) {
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
        if (token === bearer) token = null;
        continue;
      }
      if (!response.ok) throw failure("Google Sheets", response, payload, bearer);
      return payload ?? {};
    }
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
      const returned = result.valueRanges;
      if (!Array.isArray(returned) || returned.length !== ranges.length) {
        throw new SheetsError("Google Sheets returned a different number of ranges than requested");
      }
      return returned.map((entry) => entry?.values ?? []);
    },
    batchUpdate: async (data) => {
      await api("POST", "/values:batchUpdate", { body: { valueInputOption: "RAW", data } });
    },
    sheetTitles: async () => {
      const result = await api("GET", "", { query: "fields=sheets.properties.title" });
      return (result.sheets ?? []).map((sheet) => sheet.properties?.title).filter(Boolean);
    },
    sheetGrids: async () => {
      const result = await api("GET", "", { query: `fields=${encodeURIComponent(GRID_FIELDS)}` });
      return (result.sheets ?? [])
        .map(({ properties = {} }) => ({
          title: properties.title,
          sheetId: properties.sheetId ?? 0,
          rowCount: Number(properties.gridProperties?.rowCount) || 0,
          columnCount: Number(properties.gridProperties?.columnCount) || 0,
        }))
        .filter((grid) => grid.title);
    },
    addSheet: async (title) => {
      await api("POST", ":batchUpdate", { body: { requests: [{ addSheet: { properties: { title } } }] } });
    },
    appendDimension: async (sheetId, dimension, length) => {
      await api("POST", ":batchUpdate", { body: { requests: [{ appendDimension: { sheetId, dimension, length } }] } });
    },
  };
};

module.exports = { SCOPE, SHEETS_URL, SheetsError, TOKEN_URL, createSheetsClient };
