"use strict";

const URL = "https://api.novaposhta.ua/v2.0/json/";
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_DOCUMENTS = 99;

const phoneOf = (value) => {
  if (typeof value !== "string") return null;
  const compact = value.replace(/[\s()-]/g, "");
  const match = /^(?:\+?38)?(0[1-9]\d{8})$/.exec(compact);
  return match ? "38" + match[1] : null;
};

const readBody = async (response) => {
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > MAX_BYTES) return null;
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
};

const getDocuments = async ({ apiKey, shipments, phoneNumber, signal, fetchImpl = fetch }) => {
  const numbers = new Set(shipments.map(({ ttn }) => ttn));
  if (!apiKey || !numbers.size || numbers.size > MAX_DOCUMENTS || numbers.size !== shipments.length ||
    shipments.some(({ ttn }) => typeof ttn !== "string" || !/^[1-9]\d{13}$/.test(ttn))) return null;
  const phone = phoneOf(phoneNumber);
  const Documents = shipments.map(({ ttn }) => ({ DocumentNumber: ttn, Phone: phone ?? "" }));
  const timeout = AbortSignal.timeout(10_000);
  try {
    const response = await fetchImpl(URL, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        apiKey, modelName: "TrackingDocument", calledMethod: "getStatusDocuments", methodProperties: { Documents },
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const body = await readBody(response);
    if (body?.success !== true || !Array.isArray(body.data) || timeout.aborted || signal?.aborted) return null;
    for (const field of ["errors", "warnings", "errorCodes", "warningCodes"]) {
      if (field in body && (!Array.isArray(body[field]) || body[field].length)) return null;
    }
    const rows = new Map();
    for (const row of body.data) {
      if (!numbers.has(row?.Number) || rows.has(row.Number)) return null;
      rows.set(row.Number, row);
    }
    return rows;
  } catch {
    return null;
  }
};

module.exports = { getDocuments, phoneOf, MAX_DOCUMENTS };
