import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { src } from "./helpers/load-ts.mjs";
import { createHookRunner, deferred, flush } from "./support/hook-runner.mjs";
import { createLoader } from "./support/load-tsx.mjs";

const ref = "Z".repeat(43);
const view = {
  ref,
  revision: 3,
  contentRevision: 2,
  trackingVersion: 10,
  active: true
};
function mount(t) {
  const runner = createHookRunner();
  const requests = [];
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    visibilityState: "visible"
  });
  const original = globalThis.fetch;
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.after(() => {
    runner.unmount();
    globalThis.fetch = original;
    delete globalThis.window;
    delete globalThis.document;
  });
  globalThis.fetch = (url, init) => {
    const answer = deferred();
    assert.equal(init.cache, "no-store");
    assert.equal(url, "/api/orders/query");
    assert.equal(init.headers["x-customer-action"], "1");
    requests.push({
      body: JSON.parse(init.body),
      signal: init.signal,
      async reply(data = view, status = 200) {
        answer.resolve(Response.json(data, { status }));
        await flush();
      }
    });
    return answer.promise;
  };
  const load = createLoader({ react: runner.react });
  const { useOrderView } = load(resolve(src, "hooks/useOrderView.ts"));
  const render = (orderRef = ref) =>
    runner.render(() => useOrderView(orderRef, "v"));
  render();
  return {
    render,
    requests,
    change: load(resolve(src, "lib/accountChanges.ts")).applyAccountChange,
    visibility(visibilityState) {
      document.visibilityState = visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    }
  };
}

test("open active order reads do not overlap and track carrier progress independent of order revision", async (t) => {
  const { requests, render } = mount(t);
  assert.deepEqual(requests[0].body, {
    kind: "detail",
    ref,
    sessionVersion: "v"
  });
  render().reload();
  assert.equal(requests.length, 1);
  await requests[0].reply();
  assert.deepEqual(render().data, view);
  t.mock.timers.tick(59_999);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  render().reload();
  t.mock.timers.tick(60_000);
  assert.equal(requests.length, 2);
  await requests[1].reply({ ...view, trackingVersion: 11 });
  assert.equal(render().data.trackingVersion, 11);
  render().reload();
  await requests[2].reply(view);
  assert.equal(render().data.trackingVersion, 11);
  render().reload();
  await requests[3].reply({ ...view, revision: 2, trackingVersion: 12 });
  assert.equal(render().data.revision, 3);
  render().reload();
  await requests[4].reply({ ...view, revision: 4, active: false });
  assert.equal(render().data.active, false);
  t.mock.timers.tick(120_000);
  assert.equal(requests.length, 5);
});

test("a temporary failure keeps a dated view, while access denial drops it immediately", async (t) => {
  const { requests, render } = mount(t);
  await requests[0].reply();
  const { checkedAt } = render();
  assert.ok(checkedAt);
  render().reload();
  await requests[1].reply({}, 503);
  assert.equal(render().checkedAt, checkedAt);
  assert.deepEqual(render().data, view);
  assert.equal(render().error, "failed");
  render().reload();
  await requests[2].reply({ error: "ORDER_ACCESS" }, 403);
  assert.equal(render().data, undefined);
  assert.equal(render().error, "denied");
  t.mock.timers.tick(120_000);
  assert.equal(requests.length, 3);
});

test("hidden orders, old tabs and late successes never restore revoked access", async (t) => {
  const { requests, render, visibility, change } = mount(t);
  await requests[0].reply();
  render().reload();
  visibility("hidden");
  assert.ok(requests[1].signal.aborted);
  assert.equal(render().data, undefined);
  t.mock.timers.tick(60_000);
  assert.equal(requests.length, 2);
  visibility("visible");
  window.dispatchEvent(new Event("focus"));
  assert.equal(requests.length, 3);
  await requests[2].reply({}, 401);
  await requests[1].reply();
  assert.equal(render().data, undefined);
  assert.equal(render().error, "denied");
  render().reload();
  change("logout");
  await requests[3].reply();
  assert.equal(render().data, undefined);
});

test("return to a tab requires fresh authorization and a new ref never sees the previous view", async (t) => {
  const { requests, render } = mount(t);
  await requests[0].reply();
  window.dispatchEvent(new Event("focus"));
  assert.equal(render().data, undefined);
  await requests[1].reply({}, 503);
  assert.equal(render().data, undefined);
  render().reload();
  await requests[2].reply();
  assert.equal(render("Y".repeat(43)).data, undefined);
});

test("tab return hides the order but still rejects an older read and retries an active order", async (t) => {
  const { requests, render, visibility } = mount(t);
  await requests[0].reply();
  const { checkedAt } = render();
  visibility("hidden");
  visibility("visible");
  await requests[1].reply({ ...view, revision: 2 });
  assert.equal(render().data, undefined);
  assert.equal(render().error, "failed");
  assert.equal(render().checkedAt, checkedAt);
  t.mock.timers.tick(60_000);
  assert.equal(requests.length, 3);
  await requests[2].reply({}, 403);
  assert.equal(render().checkedAt, undefined);
  t.mock.timers.tick(60_000);
  assert.equal(requests.length, 3);
});

test("carrier check time advances independently and a changed recipient immediately loses old numbers", async (t) => {
  const { requests, render } = mount(t);
  const first = {
    ...view,
    trackingCheckedAt: "2026-12-28T10:00:00.000Z",
    parcels: [{ ttn: "90000000000001" }]
  };
  const next = {
    ...first,
    trackingCheckedAt: "2026-12-28T11:00:00.000Z",
    parcels: [{ ttn: "90000000000001", stage: "delivered" }]
  };
  await requests[0].reply(first);
  render().reload();
  await requests[1].reply(next);
  assert.deepEqual(render().data, next);
  render().reload();
  await requests[2].reply(first);
  assert.deepEqual(render().data, next);
  render().reload();
  const changed = {
    ...view,
    revision: 4,
    contentRevision: 3,
    trackingCheckedAt: null,
    parcels: [{ stage: "pending" }]
  };
  await requests[3].reply(changed);
  assert.deepEqual(render().data, changed);
});

test("restore renews an expired guest session once before redeeming one transfer", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const code = "b".repeat(43);
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    if (calls.length === 1)
      return Response.json({ error: "ORDER_ACCESS" }, { status: 403 });
    return Response.json(
      calls.length === 2 ? { expiresAt: 1 } : { ref, expiresAt: 1 }
    );
  };
  const { restoreOrder } = createLoader({})(resolve(src, "lib/orderClient.ts"));
  assert.deepEqual(await restoreOrder(code, new AbortController().signal), {
    data: { ref, expiresAt: 1 }
  });
  assert.deepEqual(calls, [
    ["/api/orders/session", {}],
    ["/api/orders/session", {}],
    ["/api/orders/restore", { code }]
  ]);
});

test("closing a deep order restores a visible row or the heading after revocation", async (t) => {
  const { walk } = await import("./support/contact-form.mjs");
  const runner = createHookRunner();
  t.after(runner.unmount);
  const data = {
    items: [{ ref, guest: false }],
    sessionVersion: "v",
    activeCount: 1
  };
  const { OrderHistory } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/utils/navigation": { Link: "a" },
    "@/lib/accountChanges": { subscribeAccountChange: () => () => {} },
    "@/hooks/useOrderView": {
      useOrderList: (query) =>
        query ? { data, loading: false } : { loading: true }
    },
    "@/componets/atoms/Button": { Button: "button" },
    "@/componets/atoms/Icon": { Icon: "icon" },
    "../OrderDialog": { OrderDialog: "dialog" }
  })(resolve(src, "componets/organisms/OrderHistory/index.tsx"));
  const events = [];
  const render = () => {
    const page = {};
    walk(
      runner.render(() => OrderHistory({})),
      (node) => {
        if (node.type === "h1")
          node.props.ref.current = { focus: () => events.push("heading") };
        if (node.type === "dialog") page.close = node.props.onClose;
        if (node.props["aria-haspopup"] === "dialog") {
          node.props.ref({
            focus: () => events.push("button"),
            scrollIntoView: (options) => events.push(options.block)
          });
          page.open = node.props.onClick;
        }
      }
    );
    return page;
  };
  render().open();
  render().close();
  render().open();
  assert.deepEqual(events, ["button", "center"]);
  data.items = [];
  render().close();
  render();
  assert.deepEqual(events, ["button", "center", "heading"]);
});

test("delivery preview moves keyboard focus through review, cancel and save without stealing it after a delay", async (t) => {
  const { walk } = await import("./support/contact-form.mjs");
  const runner = createHookRunner();
  const answers = [];
  const original = globalThis.fetch;
  globalThis.document = { body: {}, activeElement: null };
  globalThis.fetch = () => {
    const answer = deferred();
    answers.push(answer);
    return answer.promise;
  };
  t.after(() => {
    runner.unmount();
    delete globalThis.document;
    globalThis.fetch = original;
  });
  const { OrderActions } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms/Button": { Button: "button" }
  })(resolve(src, "componets/organisms/OrderDialog/OrderActions.tsx"));
  const order = { ...view, allowedActions: [], canCopyDelivery: true };
  const focused = [];
  const render = () => {
    const page = {};
    walk(
      runner.render(() => OrderActions({ order, sessionVersion: "v" })),
      (node) => {
        const { children, ref: assign, onClick } = node.props;
        if (typeof children !== "string") return;
        const target = {
          focus: () => {
            document.activeElement = target;
            focused.push(children);
          }
        };
        if (typeof assign === "function") assign(target);
        if (onClick)
          page[children] = () => {
            document.activeElement = target;
            return onClick({ currentTarget: target });
          };
      }
    );
    return page;
  };
  const preview = () =>
    Response.json({
      delivery: {
        deliveryType: "warehouse",
        cityLabel: "City",
        warehouseLabel: "Branch"
      }
    });
  const show = async () => {
    const done = render().preview();
    answers.shift().resolve(preview());
    await done;
    return render();
  };
  const late = render().preview();
  document.activeElement = {};
  answers.shift().resolve(preview());
  await late;
  const delayed = render();
  assert.deepEqual(focused, []);
  delayed.cancel();
  render();
  focused.length = 0;
  (await show()).cancel();
  render();
  assert.deepEqual(focused, ["previewTitle", "preview"]);
  const save = (await show()).save();
  answers.shift().resolve(Response.json({ saved: true }));
  await save;
  render();
  assert.deepEqual(focused, [
    "previewTitle",
    "preview",
    "previewTitle",
    "saved"
  ]);
  runner.unmount();
});
