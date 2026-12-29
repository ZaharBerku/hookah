import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { loadNativeFormTransforms } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";
import { otherProcess } from "./support/supplier-runs.mjs";

const require = createRequire(import.meta.url);
const { withSupplierLock } = require("../src/supplier-watch/crawl.js");
const { isDue } = require("../src/supplier-watch/schedule.js");
const { SUPPLIER_UID } = require("../src/supplier-watch/content-types.js");
const { transformDocument, handleInvisibleAttributes } = loadNativeFormTransforms();

const DAY_MS = 24 * 60 * 60 * 1000;
const PATH = `/content-manager/collection-types/${SUPPLIER_UID}`;
const RUN_FIELDS = [
  "lastRunAt",
  "lastRunStatus",
  "runLeaseUntil",
  "runOwner",
  "lastRunSummary",
  "lastFullRunAt",
  "lastFullRunStatus",
  "lastScheduledRunAt",
  "lastScheduledRunStatus",
  "dealerFullRunId",
];

describe("saving a supplier in the Content Manager", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let admin;
  let sequence = 0;

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_admin_save", listen: true });
    strapi = app.strapi;
    admin = await adminClient(strapi, app.url);
  });

  after(() => app?.stop());

  const create = async (run = {}) => {
    sequence += 1;
    const { documentId } = await strapi.documents(SUPPLIER_UID).create({
      data: { name: `Supplier ${sequence}`, baseUrl: "https://supplier.test/", adapter: "stormhookah", enabled: true },
    });
    await strapi.db.query(SUPPLIER_UID).update({ where: { documentId }, data: run });
    return rowOf({ documentId });
  };
  const yesterday = () => {
    const at = new Date(Date.now() - DAY_MS);
    return {
      lastRunAt: at,
      lastRunStatus: "ok",
      lastRunSummary: { run: "yesterday" },
      lastFullRunAt: at,
      lastFullRunStatus: "ok",
      lastScheduledRunAt: at,
      lastScheduledRunStatus: "ok",
    };
  };
  const rowOf = ({ documentId }) => strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId } });
  const runFieldsOf = async (supplier) => {
    const row = await rowOf(supplier);
    return Object.fromEntries(RUN_FIELDS.map((field) => [field, row[field]]));
  };

  /** An editor whose role may change the `editable` fields and sees the `readable` ones, or all of them. */
  const editorOf = async (editable, readable) => {
    sequence += 1;
    const roles = strapi.service("admin::role");
    const role = await roles.create({ name: `Supplier editor ${sequence}`, description: "" });
    await roles.assignPermissions(
      role.id,
      [["read", readable], ["update", editable]].map(([action, fields]) => ({
        action: `plugin::content-manager.explorer.${action}`,
        subject: SUPPLIER_UID,
        properties: fields ? { fields } : {},
        conditions: [],
      }))
    );
    return adminClient(strapi, app.url, { role: role.id });
  };

  /** What the edit view sends for the document it shows now, with the edits made to it. */
  const openForm = async ({ documentId }, client = admin) => {
    const { status, body } = await client("GET", `${PATH}/${documentId}`);
    assert.equal(status, 200);
    const schema = strapi.contentType(SUPPLIER_UID);
    const initialValues = transformDocument(schema)(body.data);
    return (edits) => handleInvisibleAttributes({ ...initialValues, ...edits }, { schema, initialValues, components: {} }).data;
  };
  const save = async ({ documentId }, body, client = admin) => {
    const response = await client("PUT", `${PATH}/${documentId}`, body);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data;
  };

  /** A full scheduled run that goes on until `finish`. */
  const startRun = async (supplier, summary = { run: "this one" }) => {
    let end;
    let run;
    const ownership = await new Promise((resolve, reject) => {
      run = withSupplierLock({ strapi, supplier, full: true, scheduled: true }, async (held) => {
        resolve(held);
        await new Promise((done) => (end = done));
        if (summary) await held.update({ lastRunSummary: summary });
        return { status: "partial" };
      });
      run.then(({ refusal }) => refusal && reject(new Error(refusal)), reject);
    });
    return {
      ownership,
      finish: async () => {
        end();
        assert.equal((await run).locked, true);
      },
    };
  };

  const lockWaiters = async () => {
    const { rows } = await strapi.db.connection.raw(
      "select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()"
    );
    return rows[0].waiting;
  };
  const until = async (reached) => {
    const deadline = Date.now() + 5000;
    while (!(await reached())) {
      assert.ok(Date.now() < deadline, "the expected state was not reached");
      await new Promise((done) => setTimeout(done, 5));
    }
  };

  const compete = async (supplier) => {
    let ran = false;
    const { locked, refusal } = await otherProcess().withSupplierLock({ strapi, supplier }, async () => {
      ran = true;
      return { status: "ok" };
    });
    assert.equal(ran, locked);
    return locked ? "started" : refusal;
  };

  test("a form opened before a run changes the settings and leaves the run its lock", async () => {
    const supplier = await create(yesterday());
    const form = await openForm(supplier);
    const run = await startRun(supplier);
    const before = await runFieldsOf(supplier);
    assert.equal(before.lastRunStatus, "running");

    const shown = await save(supplier, form({ name: "Renamed", intervalDays: 3, runHour: 5, mode: "apply" }));

    assert.deepEqual(await runFieldsOf(supplier), before);
    assert.deepEqual([shown.name, shown.lastRunStatus], ["Renamed", "running"]);
    const row = await rowOf(supplier);
    assert.deepEqual([row.name, row.intervalDays, row.runHour, row.mode], ["Renamed", 3, 5, "apply"]);
    assert.equal(await compete(supplier), "already-running");
    await otherProcess().resetInterruptedRuns(strapi);
    assert.deepEqual(await runFieldsOf(supplier), before);
    assert.equal(await run.ownership.write(async () => "written"), "written");

    await run.finish();
    const after = await rowOf(supplier);
    assert.deepEqual([after.name, after.lastRunStatus, after.lastRunSummary], ["Renamed", "partial", { run: "this one" }]);
    assert.equal(await compete(supplier), "started");
  });

  test("a form opened during a run does not bring the run back after it ended", async () => {
    const supplier = await create(yesterday());
    const run = await startRun(supplier);
    const form = await openForm(supplier);
    assert.equal(form().lastRunStatus, "running");
    await run.finish();
    const before = await runFieldsOf(supplier);
    assert.deepEqual(
      [before.lastRunStatus, before.lastFullRunStatus, before.lastScheduledRunStatus, before.lastRunSummary],
      ["partial", "partial", "partial", { run: "this one" }]
    );
    assert.match(before.dealerFullRunId, /^[0-9a-f-]{36}$/, "the full run stored its ID");
    assert.equal(form().dealerFullRunId ?? null, null, "the form was opened before that ID");

    const shown = await save(supplier, form({ name: "Renamed", enabled: false }));

    assert.deepEqual(await runFieldsOf(supplier), before);
    assert.deepEqual([shown.name, shown.enabled, shown.lastRunStatus], ["Renamed", false, "partial"]);
    assert.equal(await compete(supplier), "started");
  });

  test("a form opened during one run leaves the next run its lock", async () => {
    const supplier = await create();
    const first = await startRun(supplier);
    const form = await openForm(supplier);
    await first.finish();
    const second = await startRun(supplier);
    const before = await runFieldsOf(supplier);

    await save(supplier, form({ name: "Renamed" }));

    assert.deepEqual(await runFieldsOf(supplier), before);
    assert.equal(await compete(supplier), "already-running");
    await second.finish();
    assert.equal(await compete(supplier), "started");
  });

  test("a form opened before the first run does not empty the results of that run", async () => {
    const supplier = await create();
    const form = await openForm(supplier);
    assert.equal(form().lastScheduledRunAt, null, "the form sends an empty field as null");
    await (await startRun(supplier)).finish();
    const before = await runFieldsOf(supplier);
    assert.ok(before.lastScheduledRunAt && before.lastFullRunAt && before.lastRunSummary);

    await save(supplier, form({ name: "Renamed" }));

    assert.deepEqual(await runFieldsOf(supplier), before);
  });

  test("clearing lastScheduledRunAt makes a supplier due, unless the form is older than the last run", async () => {
    const supplier = await create(yesterday());
    const dueAt = new Date("2027-01-13T01:30:00.000Z");
    const scheduledAt = new Date("2027-01-12T01:05:00.000Z");
    await strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { lastScheduledRunAt: scheduledAt } });
    const stamps = await runFieldsOf(supplier);
    assert.equal(isDue(await rowOf(supplier), dueAt), false);

    await save(supplier, (await openForm(supplier))({ lastScheduledRunAt: "2027-01-01T00:00:00.000Z", lastRunStatus: "failed" }));
    assert.deepEqual(await runFieldsOf(supplier), stamps, "no other edit of a run field is taken");

    await save(supplier, (await openForm(supplier))({ lastScheduledRunAt: null }));
    assert.deepEqual(await runFieldsOf(supplier), { ...stamps, lastScheduledRunAt: null });
    assert.equal(isDue(await rowOf(supplier), dueAt), true);

    const old = await openForm(supplier);
    const run = await startRun(supplier);
    const during = await openForm(supplier);
    await run.finish();
    const before = await runFieldsOf(supplier);
    for (const form of [old, during]) {
      await save(supplier, form({ name: "Renamed" }));
      assert.deepEqual(await runFieldsOf(supplier), before);
    }

    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { lastScheduledRunAt: null } });
    assert.deepEqual(await runFieldsOf(supplier), { ...before, lastScheduledRunAt: null }, "a partial update names only what it clears");
  });

  test("a form that does not show the whole last run leaves the schedule alone", async () => {
    for (const shown of [[], ["lastRunAt"], ["lastRunStatus"]]) {
      const fields = ["name", ...shown, "lastScheduledRunAt"];
      const editor = await editorOf(fields, fields);
      const supplier = await create({ lastRunAt: yesterday().lastRunAt, lastRunStatus: "partial" });
      const old = await openForm(supplier, editor);
      assert.deepEqual(RUN_FIELDS.filter((field) => Object.hasOwn(old(), field)), [...shown, "lastScheduledRunAt"]);
      const run = await startRun(supplier);
      const during = await openForm(supplier, editor);
      await run.finish();
      const before = await runFieldsOf(supplier);

      for (const [name, form] of Object.entries({ old, during })) {
        assert.equal(form().lastScheduledRunAt, null);
        await save(supplier, form({ name }), editor);
        assert.equal((await rowOf(supplier)).name, name);
        assert.deepEqual(await runFieldsOf(supplier), before, `${name} form that shows ${shown.join() || "no run field"}`);
      }
    }
  });

  test("a form whose editor may not change the last run clears the schedule only while it shows that run", async () => {
    for (const editable of [["name", "lastScheduledRunAt"], ["lastScheduledRunAt"]]) {
      const editor = await editorOf(editable);
      const supplier = await create();
      const old = await openForm(supplier, editor);
      const run = await startRun(supplier);
      const during = await openForm(supplier, editor);
      await run.finish();
      const before = await runFieldsOf(supplier);
      for (const form of [old, during]) {
        await save(supplier, form({ name: "Renamed" }), editor);
        assert.deepEqual(await runFieldsOf(supplier), before, `may change ${editable}`);
      }

      await save(supplier, (await openForm(supplier, editor))({ lastScheduledRunAt: null }), editor);
      assert.deepEqual(await runFieldsOf(supplier), { ...before, lastScheduledRunAt: null });
    }
  });

  test("a run that ends after a form was checked and before it is written keeps its date", async () => {
    const supplier = await create(yesterday());
    const run = await startRun(supplier);
    const form = await openForm(supplier);
    let ending;
    const unregister = strapi.documents.use(async ({ uid, action }, next) => {
      if (uid === SUPPLIER_UID && action === "update") {
        let ended = false;
        ending = run.finish().then(() => (ended = true));
        await until(async () => ended || (await lockWaiters()) > 0);
      }
      return next();
    });
    try {
      await save(supplier, form({ name: "Renamed", lastScheduledRunAt: null }));
    } finally {
      unregister();
    }
    await ending;

    const row = await rowOf(supplier);
    assert.deepEqual([row.name, row.lastRunStatus, row.lastScheduledRunStatus], ["Renamed", "partial", "partial"]);
    assert.equal(row.lastScheduledRunAt, row.lastRunAt);
  });

  test("a form saved while the end of a run is being written keeps the date of that run", async () => {
    const supplier = await create(yesterday());
    // Without a summary the run ends in one write, and that write is first in the queue for the row.
    const run = await startRun(supplier, null);
    const form = await openForm(supplier);
    const holder = await strapi.db.connection.transaction();
    let ending;
    let saving;
    try {
      await holder("suppliers").where({ id: supplier.id }).forUpdate().select("id");
      ending = run.finish();
      await until(async () => (await lockWaiters()) === 1);
      saving = save(supplier, form({ name: "Renamed", lastScheduledRunAt: null }));
      await until(async () => (await lockWaiters()) === 2);
    } finally {
      await holder.commit();
    }
    await Promise.all([ending, saving]);

    const row = await rowOf(supplier);
    assert.deepEqual([row.name, row.lastRunStatus, row.lastScheduledRunStatus], ["Renamed", "partial", "partial"]);
    assert.equal(row.lastScheduledRunAt, row.lastRunAt);
  });

  test("an update that is not a form clears the schedule by naming it", async () => {
    const supplier = await create(yesterday());
    const { documentId, lastScheduledRunAt } = supplier;
    const before = await runFieldsOf(supplier);
    const editor = await editorOf(["lastScheduledRunAt"], ["name", "lastScheduledRunAt"]);
    const updates = {
      "a request of the owner": () => save(supplier, { lastScheduledRunAt: null }),
      "a request of an editor": () => save(supplier, { lastScheduledRunAt: null }, editor),
      "a script": () => strapi.documents(SUPPLIER_UID).update({ documentId, data: { enabled: false, lastScheduledRunAt: null } }),
    };
    for (const [name, update] of Object.entries(updates)) {
      await strapi.db.query(SUPPLIER_UID).update({ where: { documentId }, data: { lastScheduledRunAt } });
      await update();
      assert.deepEqual(await runFieldsOf(supplier), { ...before, lastScheduledRunAt: null }, name);
    }
  });

  test("an update that names a part of the last run leaves the schedule alone", async () => {
    const supplier = await create({ ...yesterday(), lastRunStatus: null });
    const { documentId, lastRunAt } = supplier;
    const before = await runFieldsOf(supplier);

    await strapi.documents(SUPPLIER_UID).update({ documentId, data: { lastRunAt, lastScheduledRunAt: null } });

    assert.deepEqual(await runFieldsOf(supplier), before);
  });

  test("a save that clears the schedule belongs to the transaction around it", async () => {
    const supplier = await create(yesterday());
    const { documentId, lastRunAt, lastRunStatus } = supplier;
    const clear = () =>
      strapi.documents(SUPPLIER_UID).update({ documentId, data: { name: "Renamed", lastRunAt, lastRunStatus, lastScheduledRunAt: null } });
    const undone = strapi.db.transaction(async () => {
      assert.equal((await clear()).lastScheduledRunAt, null);
      throw new Error("undone");
    });
    await assert.rejects(undone, /undone/);
    assert.deepEqual(await rowOf(supplier), supplier);

    await strapi.db.transaction(clear);
    const row = await rowOf(supplier);
    assert.deepEqual([row.name, row.lastRunStatus, row.lastScheduledRunAt], ["Renamed", "ok", null]);
  });

  test("a copy made during a run has no run of its own", async () => {
    const supplier = await create(yesterday());
    const run = await startRun(supplier);
    const before = await runFieldsOf(supplier);
    const form = await openForm(supplier);

    const { status, body } = await admin("POST", `${PATH}/clone/${supplier.documentId}`, form({ name: "Copy" }));

    assert.equal(status, 200, JSON.stringify(body));
    const copy = await rowOf(body.data);
    assert.notEqual(copy.id, supplier.id);
    assert.deepEqual([copy.name, copy.adapter], ["Copy", "stormhookah"]);
    assert.deepEqual(await runFieldsOf(copy), Object.fromEntries(RUN_FIELDS.map((field) => [field, null])));
    assert.equal(await compete(copy), "started");
    assert.deepEqual(await runFieldsOf(supplier), before);
    await run.finish();
  });
});
