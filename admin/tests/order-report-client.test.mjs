import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createSheetsClient, SCOPE, TOKEN_URL } = require("../src/order-report/sheets-client.js");
const { orderReportClient, readOrderReportConfig } = require("../src/order-report/settings.js");
const makeConfig = require("../config/order-report.js");

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const EMAIL = "sync@project.iam.example.com";
const SHEET = "sheet-1";

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const fakeFetch = (handler) => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls);
  };
  fetch.calls = calls;
  return fetch;
};

const isToken = (url) => url === TOKEN_URL;
const tokenReply = (token = "tok-1", expiresIn = 3600) => json(200, { access_token: token, expires_in: expiresIn });
const tokenCalls = (fetch) => fetch.calls.filter((call) => isToken(call.url));
const sheetCalls = (fetch) => fetch.calls.filter((call) => !isToken(call.url));

const clientWith = (fetch, extra = {}) =>
  createSheetsClient({ sheetId: SHEET, clientEmail: EMAIL, privateKey, timeoutMs: 5000, fetch, ...extra });

const okHandler = (sheetBody = {}) => (url) => (isToken(url) ? tokenReply() : json(200, sheetBody));

test("token exchange sends a signed RS256 JWT with the spreadsheets scope", async () => {
  const fetch = fakeFetch(okHandler({ values: [[1]] }));
  const nowMs = 1_800_000_000_000;
  await clientWith(fetch, { now: () => nowMs }).getValues("Доходи!A1");
  const [call] = tokenCalls(fetch);
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers["content-type"], "application/x-www-form-urlencoded");
  const form = new URLSearchParams(call.init.body);
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [header, claims, signature] = form.get("assertion").split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url")), {
    iss: EMAIL,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: nowMs / 1000,
    exp: nowMs / 1000 + 3600,
  });
  assert.equal(SCOPE, "https://www.googleapis.com/auth/spreadsheets");
  const valid = crypto.verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url"));
  assert.equal(valid, true);
});

test("the token is cached until 60 seconds before expiry", async () => {
  const fetch = fakeFetch(okHandler({ values: [] }));
  let nowMs = 1_000_000;
  const client = clientWith(fetch, { now: () => nowMs });
  await client.getValues("A1");
  nowMs += 3600_000 - 61_000;
  await client.getValues("A1");
  assert.equal(tokenCalls(fetch).length, 1);
  nowMs += 2_000;
  await client.getValues("A1");
  assert.equal(tokenCalls(fetch).length, 2);
});

test("a 401 refreshes the token once and retries the call", async () => {
  let tokens = 0;
  const fetch = fakeFetch((url, init) => {
    if (isToken(url)) return tokenReply(`tok-${(tokens += 1)}`);
    return init.headers.authorization === "Bearer tok-1" ? json(401, { error: { message: "expired" } }) : json(200, { values: [["ok"]] });
  });
  const values = await clientWith(fetch).getValues("A1");
  assert.deepEqual(values, [["ok"]]);
  assert.equal(tokenCalls(fetch).length, 2);
  assert.equal(sheetCalls(fetch).length, 2);
});

test("a repeated 401 is reported and not retried again", async () => {
  const fetch = fakeFetch((url) => (isToken(url) ? tokenReply() : json(401, { error: { message: "denied" } })));
  await assert.rejects(clientWith(fetch).getValues("A1"), (error) => error.status === 401 && /denied/.test(error.message));
  assert.equal(sheetCalls(fetch).length, 2);
});

test("getValues builds the URL and defaults to unformatted values", async () => {
  const fetch = fakeFetch(okHandler({ values: [[1, "a"]] }));
  const values = await clientWith(fetch).getValues("Доходи!B2:B");
  assert.deepEqual(values, [[1, "a"]]);
  const [call] = sheetCalls(fetch);
  assert.equal(
    call.url,
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET}/values/%D0%94%D0%BE%D1%85%D0%BE%D0%B4%D0%B8!B2%3AB?valueRenderOption=UNFORMATTED_VALUE`,
  );
  assert.equal(call.init.method, "GET");
  assert.equal(call.init.headers.authorization, "Bearer tok-1");
  assert.equal(call.init.redirect, "error");
  await clientWith(fetch).getValues("A1", { render: "FORMATTED_VALUE" });
  assert.match(sheetCalls(fetch)[1].url, /valueRenderOption=FORMATTED_VALUE$/);
});

test("a quoted Cyrillic sheet name is encoded in the path", async () => {
  const fetch = fakeFetch(okHandler({ values: [] }));
  await clientWith(fetch).getValues("'Зміни складу'!K2:K");
  assert.equal(
    sheetCalls(fetch)[0].url,
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET}/values/'%D0%97%D0%BC%D1%96%D0%BD%D0%B8%20%D1%81%D0%BA%D0%BB%D0%B0%D0%B4%D1%83'!K2%3AK?valueRenderOption=UNFORMATTED_VALUE`,
  );
});

test("a 200 whose body cannot be read is an error, not an empty range", async () => {
  const broken = (read) => fakeFetch((url) => (isToken(url) ? tokenReply() : { ok: true, status: 200, json: read }));
  for (const read of [
    async () => {
      throw new Error("socket reset");
    },
    async () => JSON.parse("<html>"),
  ]) {
    await assert.rejects(clientWith(broken(read)).getValues("A1"), (e) => e.status === 200 && /unreadable body/.test(e.message));
    await assert.rejects(clientWith(broken(read)).batchGet(["A1"]), /unreadable body/);
  }
});

test("batchGet fails when Google returns fewer ranges than requested", async () => {
  const fetch = fakeFetch(okHandler({ valueRanges: [{ values: [[1]] }] }));
  await assert.rejects(clientWith(fetch).batchGet(["A1", "B1"]), /different number of ranges/);
  await assert.rejects(clientWith(fakeFetch(okHandler({}))).batchGet(["A1"]), /different number of ranges/);
});

test("concurrent calls on a cold client share one token request", async () => {
  const fetch = fakeFetch(okHandler({ values: [] }));
  const client = clientWith(fetch);
  await Promise.all([client.getValues("A1"), client.getValues("B1"), client.batchGet(["C1"]).catch(() => null)]);
  assert.equal(tokenCalls(fetch).length, 1);
});

test("a 401 does not drop a token another call has just refreshed", async () => {
  let tokens = 0;
  const fetch = fakeFetch((url, init) => {
    if (isToken(url)) return tokenReply(`tok-${(tokens += 1)}`);
    return init.headers.authorization === "Bearer tok-1" ? json(401, {}) : json(200, { values: [] });
  });
  const client = clientWith(fetch);
  await Promise.all([client.getValues("A1"), client.getValues("B1"), client.getValues("C1")]);
  assert.equal(tokenCalls(fetch).length, 2);
});

test("getValues returns an empty list for an empty range", async () => {
  assert.deepEqual(await clientWith(fakeFetch(okHandler({}))).getValues("A1"), []);
});

test("batchGet sends every range and returns one list per range", async () => {
  const fetch = fakeFetch(okHandler({ valueRanges: [{ values: [[1]] }, {}, { values: [["x"]] }] }));
  const result = await clientWith(fetch).batchGet(["Доходи!B2:B", "Доходи!I2:I", "Позиції!B2:B"]);
  assert.deepEqual(result, [[[1]], [], [["x"]]]);
  const [call] = sheetCalls(fetch);
  const url = new URL(call.url);
  assert.equal(url.pathname, `/v4/spreadsheets/${SHEET}/values:batchGet`);
  assert.deepEqual(url.searchParams.getAll("ranges"), ["Доходи!B2:B", "Доходи!I2:I", "Позиції!B2:B"]);
  assert.equal(url.searchParams.get("valueRenderOption"), "UNFORMATTED_VALUE");
});

test("batchUpdate posts the data with RAW input", async () => {
  const fetch = fakeFetch(okHandler({}));
  const data = [{ range: "Доходи!H5", values: [["Виконано"]] }];
  await clientWith(fetch).batchUpdate(data);
  const [call] = sheetCalls(fetch);
  assert.equal(call.url, `https://sheets.googleapis.com/v4/spreadsheets/${SHEET}/values:batchUpdate`);
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(call.init.body), { valueInputOption: "RAW", data });
});

test("sheetTitles lists titles and addSheet creates one", async () => {
  const fetch = fakeFetch(okHandler({ sheets: [{ properties: { title: "Доходи" } }, { properties: { title: "Позиції" } }] }));
  const client = clientWith(fetch);
  assert.deepEqual(await client.sheetTitles(), ["Доходи", "Позиції"]);
  const [list] = sheetCalls(fetch);
  assert.equal(list.url, `https://sheets.googleapis.com/v4/spreadsheets/${SHEET}?fields=sheets.properties.title`);
  await client.addSheet("Зміни складу");
  const add = sheetCalls(fetch)[1];
  assert.equal(add.url, `https://sheets.googleapis.com/v4/spreadsheets/${SHEET}:batchUpdate`);
  assert.deepEqual(JSON.parse(add.init.body), { requests: [{ addSheet: { properties: { title: "Зміни складу" } } }] });
});

test("sheetGrids reads each sheet's id and grid size", async () => {
  const fetch = fakeFetch(
    okHandler({
      sheets: [
        { properties: { sheetId: 0, title: "Доходи", gridProperties: { rowCount: 250, columnCount: 18 } } },
        { properties: { sheetId: 731, title: "Позиції", gridProperties: { rowCount: 900, columnCount: 12 } } },
      ],
    })
  );
  assert.deepEqual(await clientWith(fetch).sheetGrids(), [
    { title: "Доходи", sheetId: 0, rowCount: 250, columnCount: 18 },
    { title: "Позиції", sheetId: 731, rowCount: 900, columnCount: 12 },
  ]);
  const [call] = sheetCalls(fetch);
  assert.equal(call.init.method, "GET");
  assert.equal(
    call.url,
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET}?fields=${encodeURIComponent(
      "sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))"
    )}`
  );
});

test("appendDimension grows a sheet by rows or columns", async () => {
  const fetch = fakeFetch(okHandler({}));
  const client = clientWith(fetch);
  await client.appendDimension(731, "ROWS", 200);
  await client.appendDimension(0, "COLUMNS", 2);
  const [rows, columns] = sheetCalls(fetch);
  assert.equal(rows.url, `https://sheets.googleapis.com/v4/spreadsheets/${SHEET}:batchUpdate`);
  assert.equal(rows.init.method, "POST");
  assert.deepEqual(JSON.parse(rows.init.body), {
    requests: [{ appendDimension: { sheetId: 731, dimension: "ROWS", length: 200 } }],
  });
  assert.deepEqual(JSON.parse(columns.init.body), {
    requests: [{ appendDimension: { sheetId: 0, dimension: "COLUMNS", length: 2 } }],
  });
});

test("every request carries an abort signal", async () => {
  const fetch = fakeFetch(okHandler({ values: [] }));
  await clientWith(fetch).getValues("A1");
  for (const call of fetch.calls) assert.ok(call.init.signal instanceof AbortSignal);
});

test("a timeout is reported without secrets", async () => {
  const fetch = fakeFetch(() => {
    const error = new Error("The operation was aborted due to timeout");
    error.name = "TimeoutError";
    throw error;
  });
  await assert.rejects(clientWith(fetch).getValues("A1"), (error) => {
    assert.match(error.message, /timed out/);
    assert.equal(error.message.includes(privateKey), false);
    return true;
  });
});

test("a hanging request is aborted by the timeout", async () => {
  const fetch = fakeFetch(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      }),
  );
  const client = createSheetsClient({ sheetId: SHEET, clientEmail: EMAIL, privateKey, timeoutMs: 20, fetch });
  await assert.rejects(client.getValues("A1"), /timed out/);
});

test("error text keeps the status and Google's message but not the token, key or JWT", async () => {
  let assertion = null;
  const fetch = fakeFetch((url, init) => {
    if (isToken(url)) {
      assertion = new URLSearchParams(init.body).get("assertion");
      return tokenReply("secret-access-token");
    }
    return json(403, { error: { message: `no access for secret-access-token ${privateKey} ${assertion}` } });
  });
  await assert.rejects(clientWith(fetch).batchUpdate([]), (error) => {
    assert.equal(error.status, 403);
    assert.match(error.message, /HTTP 403/);
    assert.match(error.message, /no access for/);
    for (const secret of ["secret-access-token", privateKey, assertion]) assert.equal(error.message.includes(secret), false);
    return true;
  });
});

test("a token endpoint failure carries the status and the description", async () => {
  const fetch = fakeFetch(() => json(400, { error: "invalid_grant", error_description: "Invalid JWT Signature." }));
  await assert.rejects(clientWith(fetch).getValues("A1"), (error) => error.status === 400 && /Invalid JWT Signature/.test(error.message));
});

test("an invalid private key fails without echoing it", async () => {
  const bad = "-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----";
  const client = createSheetsClient({ sheetId: SHEET, clientEmail: EMAIL, privateKey: bad, fetch: fakeFetch(okHandler()) });
  await assert.rejects(client.getValues("A1"), (error) => !error.message.includes("not-a-key"));
});

const strapiWith = (values, extra = {}) => ({
  config: { get: (path, fallback) => (path in values ? values[path] : fallback) },
  ...extra,
});

test("config defaults and env names", () => {
  const seen = [];
  const env = (name, fallback) => (seen.push(name), fallback);
  env.int = (name, fallback) => (seen.push(name), fallback);
  assert.deepEqual(makeConfig({ env }), {
    pricingLayout: "",
    sheetId: "",
    clientEmail: "",
    privateKey: "",
    timeoutMs: 10000,
    reconcileHour: 4,
    reconcileDays: 7,
    packingFee: 20,
  });
  assert.deepEqual(seen, [
    "ORDER_REPORT_PRICING_LAYOUT",
    "ORDER_REPORT_SHEET_ID",
    "ORDER_REPORT_CLIENT_EMAIL",
    "ORDER_REPORT_PRIVATE_KEY",
    "ORDER_REPORT_TIMEOUT_MS",
    "ORDER_REPORT_RECONCILE_HOUR",
    "ORDER_REPORT_RECONCILE_DAYS",
    "ORDER_REPORT_PACKING_FEE",
  ]);
});

test("ready needs the sheet id, the account email and the key", () => {
  const full = { "order-report.sheetId": "s", "order-report.clientEmail": "e@x", "order-report.privateKey": "k" };
  assert.equal(readOrderReportConfig(strapiWith(full)).ready, true);
  for (const key of Object.keys(full)) {
    assert.equal(readOrderReportConfig(strapiWith({ ...full, [key]: "  " })).ready, false, key);
  }
  assert.equal(readOrderReportConfig(strapiWith({})).ready, false);
});

test("the private key turns literal backslash-n into newlines", () => {
  const config = readOrderReportConfig(strapiWith({ "order-report.privateKey": "-----BEGIN-----\\nabc\\n-----END-----" }));
  assert.equal(config.privateKey, "-----BEGIN-----\nabc\n-----END-----");
});

const signsWith = async (rawKey) => {
  const config = readOrderReportConfig(
    strapiWith({ "order-report.sheetId": SHEET, "order-report.clientEmail": EMAIL, "order-report.privateKey": rawKey }),
  );
  const fetch = fakeFetch(okHandler({ values: [] }));
  await createSheetsClient({ ...config, fetch }).getValues("Доходи!A1");
  const [header, claims, signature] = new URLSearchParams(tokenCalls(fetch)[0].init.body).get("assertion").split(".");
  return crypto.verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url"));
};

test("a pasted private key signs in every common form", async () => {
  const escaped = privateKey.replace(/\n/g, "\\n");
  const forms = {
    "double-quoted JSON value": `"${escaped}"`,
    "single-quoted JSON value": `'${escaped}'`,
    "literal backslash-n": escaped,
    "literal backslash-r backslash-n": privateKey.replace(/\n/g, "\\r\\n"),
    "CRLF line breaks": privateKey.replace(/\n/g, "\r\n"),
    "plain PEM": privateKey,
  };
  for (const [name, raw] of Object.entries(forms)) {
    assert.equal(await signsWith(raw), true, name);
  }
});

test("the private key loses one pair of quotes and every carriage return", () => {
  const parse = (value) => readOrderReportConfig(strapiWith({ "order-report.privateKey": value })).privateKey;
  assert.equal(parse('"a\\nb"'), "a\nb");
  assert.equal(parse("'a\\r\\nb'"), "a\nb");
  assert.equal(parse("a\r\nb\r"), "a\nb");
  assert.equal(parse('""a""'), '"a"');
  assert.equal(parse("\"a"), "\"a");
});

test("numeric settings fall back to defaults when out of range", () => {
  const config = readOrderReportConfig(
    strapiWith({ "order-report.timeoutMs": "abc", "order-report.reconcileHour": 30, "order-report.reconcileDays": 0 }),
  );
  assert.equal(config.timeoutMs, 10000);
  for (const bad of [999, 120_001, 1500.5, "x"]) {
    assert.equal(readOrderReportConfig(strapiWith({ "order-report.timeoutMs": bad })).timeoutMs, 10000, String(bad));
  }
  assert.equal(config.reconcileHour, 4);
  assert.equal(config.reconcileDays, 7);
  const custom = readOrderReportConfig(
    strapiWith({ "order-report.timeoutMs": 2500, "order-report.reconcileHour": 0, "order-report.reconcileDays": 3 }),
  );
  assert.deepEqual([custom.timeoutMs, custom.reconcileHour, custom.reconcileDays], [2500, 0, 3]);
});

test("the reconcile window is never shorter than two days, so two nightly runs always overlap", () => {
  const days = (value) => readOrderReportConfig(strapiWith({ "order-report.reconcileDays": value })).reconcileDays;
  assert.deepEqual([1, 2, 365, 366].map(days), [7, 2, 365, 7]);
});

test("orderReportClient prefers the injected client and is null when not ready", () => {
  const injected = { fake: true };
  assert.equal(orderReportClient(strapiWith({}, { orderReportClient: injected })), injected);
  assert.equal(orderReportClient(strapiWith({})), null);
  const ready = orderReportClient(
    strapiWith({ "order-report.sheetId": "s", "order-report.clientEmail": "e@x", "order-report.privateKey": privateKey }),
  );
  assert.equal(typeof ready.batchUpdate, "function");
});

test("orderReportClient reuses the client until the config changes", () => {
  const values = { "order-report.sheetId": "s", "order-report.clientEmail": "e@x", "order-report.privateKey": privateKey };
  const strapi = strapiWith(values);
  const first = orderReportClient(strapi);
  assert.equal(orderReportClient(strapi), first);
  values["order-report.sheetId"] = "other";
  const second = orderReportClient(strapi);
  assert.notEqual(second, first);
  assert.equal(orderReportClient(strapi), second);
  assert.notEqual(orderReportClient(strapiWith(values)), second);
});
