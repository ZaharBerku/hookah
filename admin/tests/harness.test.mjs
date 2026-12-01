import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { assertLocalPostgres, startStrapi } from "./support/strapi.mjs";

describe("test harness database guard", () => {
  test("accepts loopback hosts and unix sockets", () => {
    const local = [
      ["postgresql://postgres@127.0.0.1:5549/postgres", "127.0.0.1"],
      ["postgres://postgres@localhost/postgres", "localhost"],
      ["postgresql://postgres@[::1]:5432/postgres", "::1"],
      ["postgresql://postgres@%2Ftmp%2Fpg/postgres", "/tmp/pg"],
      ["postgresql:///postgres?host=/var/run/postgresql", "/var/run/postgresql"],
    ];
    for (const [url, host] of local) {
      assert.equal(assertLocalPostgres(url, {}), host, url);
    }
    assert.equal(assertLocalPostgres("postgresql:///postgres", {}), "localhost");
    assert.equal(assertLocalPostgres("postgresql:///postgres", { PGHOST: "/tmp" }), "/tmp");
  });

  test("refuses remote hosts and anything that is not a postgres URL", () => {
    const refused = [
      "postgresql://user:secret@db.example.com:5432/app",
      "postgres://user@10.0.0.5/app",
      "postgresql://user@127.0.0.1.example.com/app",
      "postgresql://user@localhost/app?host=db.example.com",
      "mysql://user@127.0.0.1/app",
      "host=127.0.0.1 dbname=app",
    ];
    for (const url of refused) {
      assert.throws(() => assertLocalPostgres(url, {}), /local|postgres/i, url);
    }
    assert.throws(() => assertLocalPostgres("postgresql:///app", { PGHOST: "db.example.com" }), /db\.example\.com/);
  });

  test("startStrapi refuses a remote server before connecting", async () => {
    const started = Date.now();
    await assert.rejects(
      startStrapi({ name: "remote", serverUrl: "postgresql://postgres@10.255.255.1:5432/postgres" }),
      /Refusing to run tests against Postgres on "10\.255\.255\.1"/
    );
    await assert.rejects(
      startStrapi({
        name: "remote_override",
        serverUrl: "postgresql://postgres@127.0.0.1:1/postgres",
        env: { DATABASE_URL: "postgresql://postgres@db.example.com/app" },
      }),
      /db\.example\.com/
    );
    assert.ok(Date.now() - started < 1000, "no connection attempt was made");
  });
});
