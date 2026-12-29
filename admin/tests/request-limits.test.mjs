import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { storefrontDocuments } from "./support/storefront-documents.mjs";
import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { MAX_GRAPHQL_ALIASES, MAX_GRAPHQL_FIELDS, MAX_GRAPHQL_TOKENS } = require("../src/storefront/graphql-limits.js");
const { MAX_BASE64_BYTES } = require("../src/media/mcp-upload-tool.js");
const strapiRequire = createRequire(require.resolve("@strapi/strapi/package.json"));
const jwt = createRequire(strapiRequire.resolve("@strapi/admin/package.json"))("jsonwebtoken");

const PATHS = ["/graphql", "/graphql?storefront=catalog", "/graphql?storefront=checkout"];
const repeat = (count, field) => Array.from({ length: count }, (_, index) => field(index)).join(" ");

const FAN_OUT_LEVELS = 40;
/** Doubles at every level: a walk that visits each spread needs 2 ** levels steps. */
const fanOut = (levels) =>
  `{ ...L0 } ${repeat(levels, (level) => `fragment L${level} on Query { ...L${level + 1} ...L${level + 1} }`)} ` +
  `fragment L${levels} on Query { __typename }`;

/** Three nested fields for each of five fragments, then `leaf`. */
const nested = (leaf) => {
  const products = (inner) => `products_connection { nodes { brand { ${inner} } } }`;
  return {
    plain: `{ ${products(products(products(products(products(leaf)))))} }`,
    fragments: `{ ${products("...B1")} } ${repeat(4, (index) => `fragment B${index + 1} on Brand { ${products(`...B${index + 2}`)} }`)} fragment B5 on Brand { ${leaf} }`,
  };
};

/** A body without a declared length. */
const chunked = (text) => ({
  duplex: "half",
  body: new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(text);
      for (let at = 0; at < bytes.length; at += 64 * 1024) controller.enqueue(bytes.subarray(at, at + 64 * 1024));
      controller.close();
    },
  }),
});

describe("the limits of a running CMS", { skip: SKIP_REASON }, () => {
  let app;
  let reader;
  let admin;
  let adminToken;

  before(async () => {
    app = await startStrapi({ name: "request_limits", listen: true, env: { MCP_ENABLED: "true" } });
    const { accessKey } = await app.strapi
      .service("admin::api-token-content-api")
      .create({ name: "Limits reader", type: "read-only", lifespan: null });
    reader = accessKey;
    const sessions = app.strapi.sessionManager("admin");
    admin = await adminClient(app.strapi, app.url);
    const { id } = await app.strapi.db.query("admin::user").findOne({ where: { isActive: true } });
    const { token } = await sessions.generateRefreshToken(String(id), undefined, { type: "refresh" });
    adminToken = (await sessions.generateAccessToken(token)).token;
  });

  after(() => app?.stop());

  const send = async (path, query) => {
    const response = await fetch(app.url + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${reader}` },
      body: JSON.stringify({ query }),
    });
    const { errors } = await response.json();
    return { status: response.status, messages: errors?.map(({ message }) => message) };
  };

  test("a GraphQL document over a limit is a client error on every path", async () => {
    const field = "products(pagination: { limit: 1 }) { data { id } }";
    const documents = [
      [`{ ${repeat(MAX_GRAPHQL_TOKENS - 1, () => "__typename")} }`, /more tha[nt] 4400 tokens/],
      [`{ ${repeat(MAX_GRAPHQL_ALIASES + 1, (index) => `x${index}: __typename`)} }`, /more than \d+ aliases/],
      [`{ ${repeat(MAX_GRAPHQL_FIELDS + 1, () => "__typename")} }`, /more than \d+ fields/],
    ];
    for (const path of PATHS) {
      for (const [document, reason] of documents) {
        const { status, messages } = await send(path, document);
        assert.equal(status, 400, `${path} ${messages}`);
        assert.match(messages.join(), reason, path);
      }
      assert.deepEqual(await send(path, `{ ${field} }`), { status: 200, messages: undefined }, path);
    }
  });

  /** Runs `ask`, which must be answered within a second and leave nothing in the log. */
  const quietly = async (t, ask) => {
    const printed = t.mock.method(console, "error", () => {});
    const logged = t.mock.method(app.strapi.log, "error", () => {});
    const startedAt = performance.now();
    const answer = await ask();
    const took = performance.now() - startedAt;
    assert.ok(took < 1000, `answered in ${Math.round(took)} ms`);
    assert.equal(printed.mock.callCount() + logged.mock.callCount(), 0, "the refusal was logged");
    printed.mock.restore();
    logged.mock.restore();
    return { ...answer, took };
  };

  test("fragments that multiply at every level are refused at once on every path", async (t) => {
    for (const path of [...PATHS, "/graphql/", "/GraphQL"]) {
      const { status, messages, took } = await quietly(t, () => send(path, fanOut(FAN_OUT_LEVELS)));
      assert.equal(status, 400, path);
      assert.match(messages.join(), /more than \d+ fields/, path);
      t.diagnostic(`${FAN_OUT_LEVELS} levels to ${path}: ${took.toFixed(1)} ms`);
    }
  });

  test("a fragment that reaches itself, or none, is a client error on every path", async (t) => {
    const documents = [
      ["{ ...F } fragment F on Query { __typename ...F }", /"F" within itself/],
      ["{ ...F } fragment F on Query { ...G } fragment G on Query { ...F }", /within itself/],
      ["{ ...F }", /Unknown fragment "F"/],
      ["{ ...toString }", /Unknown fragment "toString"/],
    ];
    for (const path of PATHS) {
      for (const [document, reason] of documents) {
        const { status, messages } = await quietly(t, () => send(path, document));
        assert.equal(status, 400, `${path} ${document}`);
        assert.match(messages.join(), reason, path);
      }
    }
  });

  test("a document nests up to 15 levels, through fragments too", async (t) => {
    const allowed = nested("documentId");
    const tooDeep = nested("products_connection { __typename }");
    for (const path of PATHS) {
      for (const form of ["plain", "fragments"]) {
        assert.deepEqual(await send(path, allowed[form]), { status: 200, messages: undefined }, `${path} ${form}`);
        const { status, messages } = await quietly(t, () => send(path, tooDeep[form]));
        assert.equal(status, 400, `${path} ${form}`);
        assert.deepEqual(messages, ["The document nests deeper than 15 levels"], `${path} ${form}`);
      }
    }
  });

  test("a document nested as deep as the tokens allow is a client error", async (t) => {
    const levels = Math.floor(MAX_GRAPHQL_TOKENS / 3) - 1;
    const balanced = await quietly(t, () => send("/graphql", `${"{ q ".repeat(levels)}${"}".repeat(levels)}`));
    assert.equal(balanced.status, 400);
    assert.match(balanced.messages.join(), /nests deeper than 15 levels/);
    assert.equal((await quietly(t, () => send("/graphql", "{ q ".repeat(MAX_GRAPHQL_TOKENS / 2)))).status, 400);
  });

  const ask = async (path, init = {}) => {
    const response = await fetch(app.url + path, {
      ...init,
      headers: { authorization: `Bearer ${reader}`, "apollo-require-preflight": "true", ...init.headers },
    });
    const text = await response.text();
    return { status: response.status, text, data: text.startsWith("{") ? JSON.parse(text).data : undefined };
  };
  const postJson = (path, body) =>
    ask(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  test("the same check covers a query string, a form and a persisted query", async (t) => {
    const costly = fanOut(FAN_OUT_LEVELS);
    const harmless = "{ __typename }";
    const form = (query) => {
      const body = new FormData();
      body.append("query", query);
      return body;
    };
    const accepted = {
      "query string": (query) => ask(`/graphql?${new URLSearchParams({ query })}`),
      "urlencoded form": (query) => ask("/graphql", { method: "POST", body: new URLSearchParams({ query }) }),
      "urlencoded form with a query string": (query) =>
        ask("/graphql?storefront=catalog", { method: "POST", body: new URLSearchParams({ query }) }),
      "multipart form": (query) => ask("/graphql?form=1", { method: "POST", body: form(query) }),
    };
    for (const [name, request] of Object.entries(accepted)) {
      assert.deepEqual((await request(harmless)).data, { __typename: "Query" }, name);
      const refused = await quietly(t, () => request(costly));
      assert.equal(refused.status, 400, name);
      assert.match(refused.text, /more than \d+ fields/, name);
    }

    const persisted = (query) => ({
      extensions: { persistedQuery: { version: 1, sha256Hash: createHash("sha256").update(query).digest("hex") } },
    });
    for (const path of PATHS) {
      const refused = await quietly(t, () => postJson(path, { query: costly, ...persisted(costly) }));
      assert.equal(refused.status, 400, path);
      assert.match((await quietly(t, () => postJson(path, persisted(costly)))).text, /PersistedQueryNotFound/, path);
    }
    await postJson("/graphql", { query: harmless, ...persisted(harmless) });
    assert.deepEqual((await postJson("/graphql", persisted(harmless))).data, { __typename: "Query" });
  });

  test("a batch and a request without a document are refused", async (t) => {
    for (const path of PATHS) {
      const batch = await quietly(t, () => postJson(path, [{ query: fanOut(FAN_OUT_LEVELS) }]));
      assert.equal(batch.status, 400, path);
      assert.match(batch.text, /batching disabled/, path);
      assert.equal((await quietly(t, () => postJson(path, { extensions: { any: 1 } }))).status, 400, path);
    }
  });

  test("every storefront document passes validation", async () => {
    for (const { source, text } of storefrontDocuments()) {
      // An operation the document does not have: it is validated and never executed.
      const { text: answer } = await postJson("/graphql", { query: text, operationName: "NotInTheDocument" });
      assert.match(answer, /Unknown operation named/, source);
    }
  });

  test("the schema stays private", async () => {
    for (const path of PATHS) {
      const { status, messages } = await send(path, "{ __schema { types { name } } }");
      assert.equal(status, 400);
      assert.match(messages.join(), /introspection/i);
    }
  });

  test("a chunked body over 256 KiB is refused on every GraphQL path", async () => {
    for (const path of PATHS) {
      const response = await fetch(app.url + path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${reader}` },
        ...chunked(JSON.stringify({ query: "{ __typename }", variables: { a: "x".repeat(300 * 1024) } })),
      });
      assert.equal(response.status, 413, path);
    }
  });

  test("an administrator saves more than 256 KiB of JSON, a stranger does not", async () => {
    const body = { email: "nobody@example.com", password: "x".repeat(300 * 1024) };
    const saved = await admin("PUT", "/admin/users/me", { firstname: "Test", padding: body.password });
    assert.notEqual(saved.status, 413);
    assert.ok(saved.status < 500, JSON.stringify(saved.body));
    const stranger = await fetch(`${app.url}/admin/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...chunked(JSON.stringify(body)),
    });
    assert.equal(stranger.status, 413);
  });

  test("the Media Library reads an administrator's file and no one else's", async () => {
    const upload = (headers) => {
      const form = new FormData();
      form.append("files", new Blob(["x".repeat(2 * 1024 * 1024)], { type: "text/plain" }), "notes.txt");
      return fetch(`${app.url}/upload`, { method: "POST", headers, body: form });
    };
    const accepted = await upload({ authorization: `Bearer ${adminToken}` });
    // The file was read whole, then refused for its type before it reached the storage.
    assert.equal(accepted.status, 400);
    assert.match(JSON.stringify(await accepted.json()), /type/i);
    assert.equal((await upload({})).status, 413);
    assert.equal((await upload({ authorization: "Bearer made-up" })).status, 401);
  });

  test("an upload with an expired access token gets the 401 a small request gets", async () => {
    const { id } = await app.strapi.db.query("admin::user").findOne({ where: { isActive: true } });
    const secret = app.strapi.config.get("admin.auth.secret");
    const sessionId = JSON.parse(Buffer.from(adminToken.split(".")[1], "base64url")).sessionId;
    const past = Math.floor(Date.now() / 1000) - 3600;
    const expired = jwt.sign({ userId: String(id), sessionId, type: "access", iat: past, exp: past + 1800 }, secret);
    const request = async (path, body, type) => {
      const response = await fetch(app.url + path, {
        method: "POST",
        headers: { authorization: `Bearer ${expired}`, ...(type && { "content-type": type }) },
        body,
      });
      return { status: response.status, body: await response.json() };
    };
    const file = (bytes) => {
      const form = new FormData();
      form.append("files", new Blob(["x".repeat(bytes)], { type: "image/png" }), "photo.png");
      return form;
    };
    const small = await request("/upload", file(10));
    assert.equal(small.status, 401);
    assert.equal(small.body.error.status, 401);
    assert.deepEqual(await request("/upload", file(2 * 1024 * 1024)), small);
    const text = JSON.stringify({ title: "x".repeat(300 * 1024) });
    const save = "/content-manager/collection-types/api::article.article";
    assert.deepEqual(await request(save, text, "application/json"), small);
  });

  test("an MCP token sends the largest image its tool takes, a stranger does not", async () => {
    const owner = await app.strapi.db.query("admin::user").findOne({ where: { isActive: true } });
    const { accessKey } = await app.strapi.service("admin::api-token-admin").create(
      {
        name: "Limits MCP",
        description: "",
        lifespan: null,
        adminPermissions: [
          { action: "plugin::upload.assets.create", subject: null, properties: {}, conditions: [] },
        ],
      },
      owner,
    );
    const call = (key) =>
      fetch(`${app.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${key}`,
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "media_upload_image",
            arguments: { base64: Buffer.alloc(MAX_BASE64_BYTES).toString("base64") },
          },
        }),
      });
    const known = await call(accessKey);
    assert.equal(known.status, 200);
    // The tool looked at the bytes: zeros are not an image.
    assert.match(await known.text(), /JPEG|image/);
    assert.equal((await call("made-up")).status, 401);
  });

  test("every pooled connection stops a statement after a minute", async () => {
    const { connection } = app.strapi.db;
    const settings = await Promise.all(
      Array.from({ length: 5 }, () =>
        connection.raw("select current_setting('statement_timeout') as timeout, pg_backend_pid() as pid, pg_sleep(0.1)"),
      ),
    );
    const rows = settings.flatMap((result) => result.rows);
    assert.ok(new Set(rows.map(({ pid }) => pid)).size > 1);
    assert.deepEqual([...new Set(rows.map(({ timeout }) => timeout))], ["1min"]);
  });
});
