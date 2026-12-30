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
function mount(t, storage = new Map()) {
  const runner = createHookRunner();
  const requests = [];
  const events = [];
  globalThis.window = Object.assign(new EventTarget(), {
    crypto: globalThis.crypto,
    sessionStorage: {
      get length() {
        return storage.size;
      },
      key: (index) => [...storage.keys()][index] ?? null,
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    }
  });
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
    assert.equal(
      url,
      JSON.parse(init.body).command ? "/api/orders/action" : "/api/orders/query"
    );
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
  const load = createLoader({
    react: runner.react,
    "@/lib/storefrontAnalytics": {
      trackCommerceEvent: (...args) => events.push(args)
    }
  });
  const { useOrderView } = load(resolve(src, "hooks/useOrderView.ts"));
  const render = (orderRef = ref) =>
    runner.render(() => useOrderView(orderRef, "v"));
  render();
  return {
    render,
    requests,
    events,
    storage,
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

test("a proposal decision sends only the reviewed version, stale availability allows only decline", async (t) => {
  const { walk } = await import("./support/contact-form.mjs");
  const runner = createHookRunner();
  const requests = [];
  let refreshed = 0;
  const answers = [
    { error: "changed" },
    { data: { outcome: { accepted: false } } }
  ];
  t.after(() => runner.unmount());
  const { OrderProposal } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key, useLocale: () => "uk" },
    "@/lib/orderClient": {
      requestOrder: async (op, body) => {
        requests.push([op, body]);
        return answers.shift();
      }
    },
    "@/componets/atoms/Button": { Button: "button" }
  })(resolve(src, "componets/organisms/OrderDialog/OrderProposal.tsx"));
  const proposal = {
    proposalId: "P".repeat(43),
    revision: 3,
    lines: [
      {
        lineId: 1,
        quantity: 2,
        name: "Product",
        unitKop: 19405,
        lineKop: 38810
      }
    ],
    previousTotalKop: 30000,
    goodsKop: 38810,
    packingKop: 0,
    totalKop: 38810,
    minimumLost: true
  };
  const render = () => {
    const buttons = {};
    const notices = [];
    walk(
      runner.render(() =>
        OrderProposal({
          order: { ...view, revision: proposal.revision, proposal },
          sessionVersion: "v",
          reload: () => refreshed++
        })
      ),
      ({ type, props }) => {
        if (type === "button" && !props.disabled)
          buttons[props.children] = props.onClick;
        if (typeof props.children === "string") notices.push(props.children);
      }
    );
    return { buttons, notices };
  };
  const first = render();
  assert.ok(first.notices.includes("minimumLost"));
  await first.buttons.acceptChanges();
  assert.equal(refreshed, 1);
  assert.deepEqual(requests[0], [
    "action",
    {
      command: {
        kind: "decideProposal",
        sessionVersion: "v",
        ref,
        expectedRevision: 3,
        proposalId: proposal.proposalId,
        decision: "accept"
      }
    }
  ]);
  assert.equal(render().buttons.acceptChanges, undefined);
  Object.assign(proposal, {
    revision: 4,
    proposalId: "N".repeat(43),
    unavailable: true
  });
  const blocked = render();
  assert.ok(blocked.notices.includes("offerUnavailable"));
  assert.equal(blocked.buttons.acceptChanges, undefined);
  await blocked.buttons.declineChanges();
  assert.equal(requests[1][1].command.decision, "decline");
  assert.equal(refreshed, 2);
});

test("a declined packing amount keeps only fresh owner actions and reconfirms cancellation", async (t) => {
  const { walk } = await import("./support/contact-form.mjs");
  const runner = createHookRunner();
  t.after(() => runner.unmount());
  const commands = [];
  const { OrderProposal } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/lib/orderClient": {
      requestOrder: async (_, { command }) => {
        commands.push(command);
        return { data: { outcome: { accepted: false } } };
      }
    },
    "@/componets/atoms/Button": { Button: "button" }
  })(resolve(src, "componets/organisms/OrderDialog/OrderProposal.tsx"));
  const followUp = { proposalId: "P".repeat(43), sessionVersion: "v" };
  const order = {
    ...view,
    proposal: {
      ...followUp,
      kind: "packing",
      revision: 3,
      lines: [{ name: "Coal" }]
    }
  };
  function render(sessionVersion = "v") {
    const page = {};
    walk(
      runner.render(() =>
        OrderProposal({ order, sessionVersion, reload: () => {} })
      ),
      ({ type, props }) => {
        if (type === "button") page[props.children] = props.onClick;
        if (props.role === "status") page.notice = props.children;
      }
    );
    return page;
  }
  render().cancelOrder();
  assert.ok(render().cancelPurchase);
  await render().declineChanges();
  assert.equal(render().notice, "heldDeclined");
  delete order.proposal;
  order.packing = { pending: true, decision: "decline", followUp };
  order.revision++;
  assert.equal(render("stale").cancelOrder, undefined);
  const page = render();
  assert.ok(page.changeOrder && page.cancelOrder);
  assert.equal(page.cancelPurchase, undefined);
  assert.equal(page.acceptAmount, undefined);
  assert.equal(page.declineChanges, undefined);
  page.cancelOrder();
  await render().cancelPurchase({});
  assert.deepEqual(
    commands.map(({ decision, expectedRevision }) => [
      decision,
      expectedRevision
    ]),
    [
      ["decline", 3],
      ["cancel", 4]
    ]
  );
  assert.equal(render().changeOrder, undefined);
  assert.equal(render().notice, "orderCancelled");
});

test("a proposal answer returns keyboard focus once, notices expire and background updates never take focus", async (t) => {
  const { walk } = await import("./support/contact-form.mjs");
  const runner = createHookRunner();
  const previous = globalThis.document;
  globalThis.document = { activeElement: null };
  t.after(() => {
    runner.unmount();
    if (previous) globalThis.document = previous;
    else delete globalThis.document;
  });
  let answer;
  const { OrderProposal } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/lib/orderClient": { requestOrder: () => (answer = deferred()).promise },
    "@/componets/atoms/Button": { Button: "button" }
  })(resolve(src, "componets/organisms/OrderDialog/OrderProposal.tsx"));
  const focus = [];
  const order = { ...view };
  function render() {
    const page = {};
    walk(
      runner.render(() =>
        OrderProposal({ order, sessionVersion: "v", reload: () => {} })
      ),
      ({ type, props }) => {
        const node = {
          focus: () => {
            document.activeElement = node;
            focus.push(props.children);
          },
          scrollIntoView() {}
        };
        if (type === "button")
          page[props.children] = () => {
            document.activeElement = node;
            return props.onClick({ currentTarget: node });
          };
        if (props.role === "status") {
          page.notice = props.children;
          if (typeof props.ref === "function") props.ref(node);
        }
      }
    );
    return page;
  }
  const offer = () => {
    order.revision++;
    order.proposal = {
      proposalId: String(order.revision),
      revision: order.revision,
      lines: [{ name: "Coal" }],
      totalKop: 10
    };
  };
  offer();
  const first = render().acceptChanges();
  render();
  answer.resolve({ error: "changed" });
  await first;
  render();
  offer();
  assert.equal(render().notice, "offerChanged");
  assert.deepEqual(focus, ["offerChanged"]);
  offer();
  assert.equal(render().notice, undefined);
  const second = render().declineChanges();
  answer.resolve({ data: { outcome: { accepted: false } } });
  await second;
  render();
  delete order.proposal;
  order.revision++;
  render();
  assert.deepEqual(focus, ["offerChanged", "offerDeclined"]);
  offer();
  const third = render().acceptChanges();
  document.activeElement = {};
  answer.resolve({ data: { outcome: { accepted: true } } });
  await third;
  render();
  assert.deepEqual(focus, ["offerChanged", "offerDeclined"]);
});

const purchaseId = "p".repeat(43);
const settledPurchase = { purchaseId, sessionVersion: "v", claimed: false };
const receipt = {
  transaction_id: purchaseId,
  currency: "UAH",
  value: 835.03,
  items: [{ item_id: "product", item_name: "Name", quantity: 2, price: 400 }]
};

test("a fresh settled detail retries a lost registration using the same action and reports only sale data once", async (t) => {
  const { requests, render, events, storage } = mount(t);
  await requests[0].reply({ ...view, money: { totalKop: 82000 } });
  assert.equal(requests.length, 1);
  render().reload();
  await requests[1].reply({ ...view, settledPurchase });
  assert.equal(requests.length, 3);
  const { command } = requests[2].body;
  assert.deepEqual(command, {
    kind: "claimPurchase",
    ref,
    sessionVersion: "v",
    purchaseId,
    actionId: command.actionId
  });
  assert.ok(command.actionId);
  await requests[2].reply({}, 503);
  assert.deepEqual(requests[3].body, { command });
  await requests[3].reply({}, 503);
  assert.deepEqual(events, []);
  const claimed = {
    ...view,
    settledPurchase: { ...settledPurchase, claimed: true }
  };
  render().reload();
  await requests[4].reply(claimed);
  assert.deepEqual(requests[5].body, { command });
  await requests[5].reply({
    purchase: true,
    receipt: { ...receipt, customerId: "private", ref }
  });
  assert.deepEqual(events, [["purchase", receipt]]);
  assert.equal(storage.size, 0);
  render().reload();
  await requests[6].reply(claimed);
  assert.equal(requests.length, 7);
  assert.equal(events.length, 1);
});

test("only the interrupted tab recovers a grant after two lost replies and later order changes", async (t) => {
  const storage = new Map();
  const pending = {
    ...view,
    revision: 4,
    proposal: { totalKop: 84500 },
    settledPurchase: { ...settledPurchase, claimed: true }
  };
  let command;
  await t.test("both replies are lost", async (t) => {
    const { requests, events } = mount(t, storage);
    await requests[0].reply({ ...view, settledPurchase });
    command = requests[1].body.command;
    await requests[1].reply({}, 503);
    assert.deepEqual(requests[2].body, { command });
    await requests[2].reply({}, 503);
    assert.deepEqual([...storage.values()], [command.actionId]);
    assert.deepEqual(events, []);
  });
  await t.test("another tab has no action to replay", async (t) => {
    const { requests, events } = mount(t);
    await requests[0].reply(pending);
    assert.equal(requests.length, 1);
    assert.deepEqual(events, []);
  });
  await t.test("a denial during the proposal retains the action", async (t) => {
    const { requests, events } = mount(t, storage);
    await requests[0].reply(pending);
    assert.deepEqual(requests[1].body, { command });
    await requests[1].reply({}, 403);
    assert.deepEqual(events, []);
    assert.deepEqual([...storage.values()], [command.actionId]);
  });
  await t.test(
    "fresh cancelled detail recovers the first sale once",
    async (t) => {
      const { requests, events, render } = mount(t, storage);
      const cancelled = {
        ...pending,
        proposal: undefined,
        revision: 5,
        active: false,
        statusCode: "cancelled"
      };
      await requests[0].reply(cancelled);
      assert.deepEqual(requests[1]?.body, { command });
      await requests[1].reply({ purchase: true, receipt });
      assert.deepEqual(events, [["purchase", receipt]]);
      assert.equal(storage.size, 0);
      render().reload();
      await requests[2].reply(cancelled);
      assert.equal(requests.length, 3);
    }
  );
});

for (const event of ["login", "logout"]) {
  test("a pending purchase is forgotten on " + event, async (t) => {
    const { requests, events, render, storage, change } = mount(t);
    storage.set("pendingOrderKey", "unrelated");
    await requests[0].reply({ ...view, settledPurchase });
    assert.equal(storage.size, 2);
    change(event);
    await requests[1].reply({ purchase: true, receipt });
    assert.deepEqual([...storage], [["pendingOrderKey", "unrelated"]]);
    assert.deepEqual(events, []);
    render().reload();
    await requests[2].reply({
      ...view,
      settledPurchase: { ...settledPurchase, claimed: true }
    });
    assert.equal(requests.length, 3);
  });
}

for (const reason of [
  "logout",
  "denial",
  "hidden",
  "another device",
  "mismatched receipt"
]) {
  test("a pending late purchase stays silent after " + reason, async (t) => {
    const { requests, events, change, visibility } = mount(t);
    await requests[0].reply({ ...view, settledPurchase });
    assert.equal(requests.length, 2);
    if (reason === "logout") change("logout");
    if (reason === "hidden") visibility("hidden");
    await requests[1].reply(
      {
        purchase: reason !== "another device",
        receipt:
          reason === "mismatched receipt"
            ? { ...receipt, transaction_id: ref }
            : receipt
      },
      reason === "denial" ? 403 : 200
    );
    assert.equal(requests.length, 2);
    assert.deepEqual(events, []);
  });
}
