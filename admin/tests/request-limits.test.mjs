import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { MAX_GRAPHQL_ALIASES, MAX_GRAPHQL_FIELDS, MAX_GRAPHQL_TOKENS } = require("../src/storefront/graphql-limits.js");
const { MAX_BASE64_BYTES } = require("../src/media/mcp-upload-tool.js");

const PATHS = ["/graphql", "/graphql?storefront=catalog", "/graphql?storefront=checkout"];
const repeat = (count, field) => Array.from({ length: count }, (_, index) => field(index)).join(" ");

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
      [`{ ${repeat(MAX_GRAPHQL_TOKENS - 1, () => "__typename")} }`, /more tha[nt] 3000 tokens/],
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
    assert.equal((await upload({ authorization: "Bearer made-up" })).status, 413);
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
    assert.equal((await call("made-up")).status, 413);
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
