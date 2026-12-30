import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { src } from "./helpers/load-ts.mjs";
import { walk } from "./support/contact-form.mjs";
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

const instructions = {
  details: "Bank\nAccount 001",
  amountKop: 24200,
  revision: 3
};

async function copyTransfer(t, support = "modern") {
  const runner = createHookRunner();
  const { TransferDetails } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "../OrderHistory/OrderFacts": {}
  })(resolve(src, "componets/organisms/OrderDialog/TransferDetails.tsx"));
  const original = globalThis.fetch;
  const originalItem = globalThis.ClipboardItem;
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  t.after(() => {
    runner.unmount();
    globalThis.fetch = original;
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else delete navigator.clipboard;
    if (originalItem) globalThis.ClipboardItem = originalItem;
    else delete globalThis.ClipboardItem;
  });
  const pending = deferred();
  const calls = [];
  const writes = [];
  const events = [];
  globalThis.fetch = async (_, init) => {
    const { command } = JSON.parse(init.body);
    calls.push(command);
    return command.intent === "view"
      ? Response.json(instructions)
      : pending.promise;
  };
  globalThis.ClipboardItem = class {
    constructor(data) {
      this.text = data["text/plain"];
    }
  };
  const clipboard = {
    async writeText(text) {
      writes.push(text);
    }
  };
  if (support !== "legacy")
    clipboard.write = ([item]) => {
      events.push("started");
      if (support === "blocked") throw new Error("Clipboard unavailable");
      assert.equal(typeof item.text.then, "function");
      return item.text.then(async (blob) => {
        assert.equal(blob.type, "text/plain");
        writes.push(await blob.text());
      });
    };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: clipboard
  });
  const order = {
    ...view,
    transfer: { sessionVersion: "v", amountKop: instructions.amountKop }
  };
  const render = () => {
    const page = {};
    walk(
      runner.render(() =>
        TransferDetails({
          order,
          deny: (reason) => events.push(reason),
          reload: () => events.push("reload")
        })
      ),
      ({ type, props }) => {
        if (type === "button") page[props.children] = props.onClick;
        if (props.role === "status") page.notice = props.children;
      }
    );
    return page;
  };
  await render().transferDetails();
  assert.deepEqual(events, []);
  const copying = render().copyDetails();
  assert.deepEqual(
    calls.map((command) => command.intent),
    ["view", "copy"]
  );
  assert.equal(calls[1].sessionVersion, "v");
  assert.equal(calls[1].expectedRevision, view.revision);
  assert.deepEqual(writes, []);
  return {
    unmount: runner.unmount,
    writes,
    events,
    render,
    async reply(body = instructions, status = 200) {
      pending.resolve(Response.json(body, { status }));
      await copying;
      await flush();
    }
  };
}

test("transfer copy starts a promised write during the click and waits for validation", async (t) => {
  const copy = await copyTransfer(t);
  assert.deepEqual(copy.events, ["started"]);
  await copy.reply();
  assert.deepEqual(copy.writes, [instructions.details]);
  assert.equal(copy.render().notice, "detailsCopied");
});

for (const [scenario, body, status, event] of [
  ["revised", { ...instructions, revision: 4 }, 200, "reload"],
  ["repriced", { ...instructions, amountKop: 10 }, 200, "reload"],
  ["changed details", { ...instructions, details: "Other" }, 200],
  ["denied", {}, 403, "denied"],
  ["limited", {}, 429, "failed"],
  ["conflict", {}, 409, "reload"],
  ["offline", {}, 503, "reload"],
  ["unmounted", instructions, 200]
]) {
  test(`transfer copy never supplies clipboard text when ${scenario}`, async (t) => {
    const copy = await copyTransfer(t);
    if (scenario === "unmounted") copy.unmount();
    await copy.reply(body, status);
    assert.deepEqual(copy.writes, []);
    assert.deepEqual(copy.events, event ? ["started", event] : ["started"]);
    if (scenario === "changed details")
      assert.equal(copy.render().notice, "offerChanged");
  });
}

test("transfer copy on a text-only clipboard still checks the visible details first", async (t) => {
  const copy = await copyTransfer(t, "legacy");
  await copy.reply();
  assert.deepEqual(copy.writes, [instructions.details]);
  assert.equal(copy.render().notice, "detailsCopied");
});

test("a blocked clipboard leaves validated details available for manual copy", async (t) => {
  const copy = await copyTransfer(t, "blocked");
  await copy.reply();
  assert.deepEqual(copy.writes, []);
  assert.equal(copy.render().notice, "copyFailed");
  assert.ok(copy.render().hideDetails);
});

test("a rejected clipboard and rejected validation do not leak a rejection", async (t) => {
  const copy = await copyTransfer(t, "blocked");
  await copy.reply({}, 403);
  assert.deepEqual(copy.writes, []);
  assert.deepEqual(copy.events, ["started", "denied"]);
});

function mount(t, storage = new Map(), screen = "detail") {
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
    "next-intl": { useTranslations: () => (key) => key },
    "@/utils/navigation": { Link: "a" },
    "@/componets/atoms": { Button: "button", Icon: "icon" },
    "@/componets/atoms/Modal": {
      Modal: Object.assign(() => null, { Header: "header" })
    },
    "../OrderDialog": { OrderDialog: "dialog" },
    "@/lib/storefrontAnalytics": {
      trackCommerceEvent: (...args) => events.push(args)
    }
  });
  const { useOrderView } = load(resolve(src, "hooks/useOrderView.ts"));
  const render = (orderRef = ref, sessionVersion = "v") => {
    if (screen === "detail")
      return runner.render(() => useOrderView(orderRef, "v"));
    const page = {};
    walk(
      runner.render(() => {
        if (screen === "dialog") {
          const { OrderDialog } = load(
            resolve(src, "componets/organisms/OrderDialog/index.tsx")
          );
          return OrderDialog({ orderRef, sessionVersion });
        }
        const { OrderHistory } = load(
          resolve(src, "componets/organisms/OrderHistory/index.tsx")
        );
        return OrderHistory({
          accountEnabled: screen !== "guest",
          sessionVersion: screen === "overview" ? "v" : undefined
        });
      }),
      ({ type, props, key }) => {
        if (props.order) page.data = props.order;
        if (type?.name === "OrderProposal") page.proposal = props;
        if (type?.name === "TransferDetails") page.transfer = props;
        if (props.onFocusCapture) page.focus = props.onFocusCapture;
        if (type === "h2" && props.ref) page.title = props.ref;
        if (props.role === "status" && typeof props.children === "string")
          page.notice = props.children;
        if (props.children === "checking") page.busy = props;
        if (type?.name === "OrderActions") {
          page.actions = props;
          page.actionKey = key;
        }
        if (type === "a" && props.href.startsWith("/account"))
          page.link = props;
        if (props["aria-haspopup"] === "dialog") page.open = props.onClick;
        if (props.children === "reload") page.reload = props.onClick;
        if (props.retry) page.failure = props;
      }
    );
    return page;
  };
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

const purchases = {
  items: [{ ref, guest: false }],
  activeCount: 1,
  sessionVersion: "v"
};

const offered = {
  ...view,
  originalItems: [],
  allowedActions: [],
  number: 121,
  statusCode: "confirmed",
  money: { packingState: "estimated", totalKop: 82000 },
  proposal: {
    proposalId: "P".repeat(43),
    revision: 3,
    sessionVersion: "v",
    kind: "packing",
    lines: [{ name: "Item" }],
    totalKop: 83500,
    packingKop: 3500
  }
};

function mountBuyer(t) {
  const page = mount(t, undefined, "dialog");
  const runner = createHookRunner();
  t.after(runner.unmount);
  const { OrderProposal } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms/Button": { Button: "button" }
  })(resolve(src, "componets/organisms/OrderDialog/OrderProposal.tsx"));
  const focus = [];
  function render(orderRef, sessionVersion) {
    const dialog = page.render(orderRef, sessionVersion);
    const buttons = {};
    const messages = [];
    if (dialog.proposal)
      walk(
        runner.render(() => OrderProposal(dialog.proposal)),
        ({ type, props }) => {
          const label = props.children;
          const node = {
            focus() {
              document.activeElement = node;
              focus.push(label);
            },
            scrollIntoView() {}
          };
          if (props.role === "status") messages.push(label);
          if (typeof props.ref === "function") props.ref(node);
          if (type === "button" && !props.disabled && !props["aria-disabled"])
            buttons[label] = () => {
              document.activeElement = node;
              return props.onClick({ currentTarget: node });
            };
        }
      );
    return { ...dialog, buttons, messages };
  }
  return { ...page, render, focus };
}

for (const decision of ["accept", "cancel"]) {
  test(
    decision +
      " acknowledgement survives a failed detail refresh without obsolete actions or amounts",
    async (t) => {
      const { render, requests, focus } = mountBuyer(t);
      await requests[0].reply(offered);
      render().reload();
      const cancelling = decision === "cancel";
      if (cancelling) {
        render().buttons.cancelOrder();
        render().buttons.keepOrder();
        render().buttons.cancelOrder();
        assert.deepEqual(focus, ["keepOrder", "cancelOrder"]);
      }
      const done =
        render().buttons[cancelling ? "cancelPurchase" : "acceptAmount"]();
      assert.equal(requests[2].body.command.decision, decision);
      await requests[2].reply({
        outcome: { accepted: !cancelling },
        view: { ref, revision: 4 }
      });
      await done;
      assert.equal(requests[1].signal.aborted, true);
      assert.equal(requests[3].body.kind, "detail");
      assert.equal(render().data, undefined);
      await requests[3].reply({}, 503);
      await requests[1].reply(offered);
      const failed = render();
      assert.equal(failed.data, undefined);
      assert.equal(failed.actions, undefined);
      assert.equal(failed.transfer, undefined);
      assert.deepEqual(failed.buttons, {});
      const notice = cancelling ? "orderCancelled" : "offerAccepted";
      assert.deepEqual(failed.messages, [notice]);
      assert.equal(focus.at(-1), notice);
      failed.failure.retry();
      await requests[4].reply(offered);
      assert.equal(render().data, undefined);
      render().failure.retry();
      await requests[5].reply({
        ...offered,
        revision: 4,
        proposal: undefined,
        money: { totalKop: 83500 },
        statusCode: cancelling ? "cancelled" : "confirmed"
      });
      assert.equal(render().data.revision, 4);
      assert.equal(requests.filter((r) => r.body.command).length, 1);
      render().reload();
      await requests[6].reply({}, 403);
      assert.equal(render().proposal, undefined);
      assert.equal(render().data, undefined);
    }
  );
}

for (const event of ["logout", "hide", "order", "session", 403, 429]) {
  test("a pending decision receipt disappears on " + event, async (t) => {
    const page = mountBuyer(t);
    const { requests, render } = page;
    await requests[0].reply(offered);
    const done = render().buttons.acceptAmount();
    await requests[1].reply({
      outcome: { accepted: true },
      view: { ref, revision: 4 }
    });
    await done;
    await requests[2].reply({}, 503);
    assert.deepEqual(render().messages, ["offerAccepted"]);
    render().failure.retry();
    const next = () =>
      render(
        event === "order" ? "B".repeat(43) : ref,
        event === "session" ? "new" : "v"
      );
    if (typeof event === "number") await requests[3].reply({}, event);
    if (event === "logout") page.change("logout");
    if (event === "hide") page.visibility("hidden");
    assert.equal(next().proposal, undefined);
    if (typeof event === "string") {
      assert.ok(requests[3].signal.aborted);
      await requests[3].reply({ ...offered, revision: 4 });
    }
    assert.equal(next().data, undefined);
    assert.deepEqual(next().messages, []);
    assert.deepEqual(next().buttons, {});
  });
}

test("an uncertain decision gets a fresh read without a success notice", async (t) => {
  const { requests, render } = mountBuyer(t);
  await requests[0].reply(offered);
  const done = render().buttons.acceptAmount();
  await requests[1].reply({}, 503);
  await done;
  await requests[2].reply({}, 503);
  assert.deepEqual(render().messages, ["decisionUnconfirmed"]);
  assert.equal(render().data, undefined);
  render().failure.retry();
  await requests[3].reply(offered);
  assert.ok(render().buttons.acceptAmount);
  assert.equal(requests.length, 4);
});

test("a held packing change without an active proposal points back to staff", async (t) => {
  const { requests, render } = mountBuyer(t);
  const hold = {
    ...offered,
    proposal: undefined,
    packing: { pending: true, checked: false, decision: null }
  };
  await requests[0].reply(hold);
  assert.equal(render().notice, "packingOnHold");
  assert.deepEqual(render().buttons, {});
  render().reload();
  await requests[1].reply({
    ...hold,
    revision: 4,
    packing: { pending: false, checked: false }
  });
  assert.equal(render().notice, "waitingForCheck");
});

test("removing a focused refresh control moves to the dialog title unless focus has moved", async (t) => {
  const { requests, render } = mount(t, undefined, "dialog");
  await requests[0].reply(offered);
  const dialog = render();
  const focused = [];
  const target = { isConnected: true };
  document.body = {};
  document.activeElement = target;
  assert.ok(dialog.title);
  dialog.title.current = {
    focus() {
      focused.push("title");
    }
  };
  dialog.focus({ target });
  dialog.reload();
  assert.equal(render().busy["aria-disabled"], true);
  await requests[1].reply({}, 429);
  target.isConnected = false;
  document.activeElement = document.body;
  render().failure.retry();
  assert.deepEqual(focused, ["title"]);
  await requests[2].reply(offered);
  const next = render();
  next.focus({ target });
  next.reload();
  document.activeElement = {};
  await requests[3].reply({}, 403);
  render();
  assert.deepEqual(focused, ["title"]);
});

test("a quota response hides the open detail and its actions but a fresh authorized retry works", async (t) => {
  const { requests, render } = mount(t, undefined, "dialog");
  const order = {
    ...view,
    number: 121,
    money: { totalKop: 24200 },
    canCopyDelivery: true,
    originalItems: [],
    allowedActions: []
  };
  await requests[0].reply(order);
  assert.ok(render().actions);
  render().reload();
  await requests[1].reply({ error: "RATE_LIMITED" }, 429);
  assert.equal(render().data, undefined);
  assert.equal(render().actions, undefined);
  assert.equal(render().failure.checkedAt, undefined);
  assert.equal(render().failure.error, "failed");
  render().failure.retry();
  await requests[2].reply(order);
  assert.deepEqual(render().data, order);
  assert.ok(render().actions);
});

for (const screen of ["list", "overview"]) {
  test(
    screen +
      " drops private rows on throttling and ignores a late read after page restoration",
    async (t) => {
      const { requests, render } = mount(t, undefined, screen);
      await requests[0].reply(purchases);
      assert.ok(render().open);
      if (screen === "list") render().reload();
      else window.dispatchEvent(new Event("focus"));
      await requests[1].reply({ error: "RATE_LIMITED" }, 429);
      assert.equal(render().open, undefined);
      assert.equal(render().failure.error, "failed");
      render().failure.retry();
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(
        Object.assign(new Event("pageshow"), { persisted: true })
      );
      assert.ok(requests[2].signal.aborted);
      await requests[3].reply({}, 403);
      await requests[2].reply(purchases);
      assert.equal(render().open, undefined);
      assert.equal(render().failure.error, "denied");
      render().failure.retry();
      await requests[4].reply(purchases);
      assert.ok(render().open);
    }
  );
}

test("a denied list offers login with a return path and refreshes when the buyer comes back", async (t) => {
  const { requests, render, change } = mount(t, undefined, "list");
  await requests[0].reply({}, 403);
  assert.equal(render().link?.href, "/account?returnTo=%2Forders");
  assert.equal(render().link.prefetch, false);
  change("login");
  await requests[1].reply(purchases);
  assert.equal(render().link.href, "/account");
  assert.ok(render().open);
});

test("a denied guest list has no login when accounts are disabled", async (t) => {
  const { requests, render } = mount(t, undefined, "guest");
  await requests[0].reply({}, 403);
  assert.equal(render().link, undefined);
});

test("a bound overview rejects another session even on a successful response", async (t) => {
  const { requests, render } = mount(t, undefined, "overview");
  await requests[0].reply({ ...purchases, sessionVersion: "another" });
  assert.equal(render().open, undefined);
  assert.equal(render().failure.error, "denied");
});

test("a slow initial read cannot restore a revoked order after focus", async (t) => {
  const { requests, render } = mount(t);
  window.dispatchEvent(new Event("focus"));
  assert.ok(requests[0].signal.aborted);
  await requests[1].reply({}, 403);
  await requests[0].reply();
  assert.equal(render().data, undefined);
});

test("a change in rights cannot keep a richer order when tracking is older", async (t) => {
  const { requests, render } = mount(t);
  await requests[0].reply({
    ...view,
    guest: true,
    allowedActions: ["issueTransferCode"]
  });
  render().reload();
  const archive = {
    ...view,
    guest: false,
    archived: true,
    trackingVersion: 9,
    allowedActions: []
  };
  await requests[1].reply(archive);
  assert.equal(render().data, undefined);
  assert.equal(render().error, "failed");
  render().reload();
  const fresh = { ...archive, trackingVersion: 11 };
  await requests[2].reply(fresh);
  assert.deepEqual(render().data, fresh);
  render().reload();
  await requests[3].reply({ ...view, guest: true, revision: 2 });
  assert.equal(render().data, undefined);
});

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
  await Promise.resolve();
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

test("a second tab return or new focus supersedes a slow resume and hides revoked data", async (t) => {
  const { requests, render, visibility } = mount(t);
  await requests[0].reply();
  for (let i = 0; i < 2; i++) {
    visibility("hidden");
    visibility("visible");
    await Promise.resolve();
    window.dispatchEvent(new Event("focus"));
    assert.equal(requests.length, i + 2);
  }
  assert.equal(requests[1].signal.aborted, true);
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  assert.equal(requests[2].signal.aborted, true);
  await requests[3].reply({}, 403);
  await requests[1].reply();
  await requests[2].reply();
  assert.equal(render().data, undefined);
  assert.equal(render().error, "denied");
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

test("restore associates an error with the editable code and clears it when corrected", async (t) => {
  const runner = createHookRunner();
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  const original = globalThis.fetch;
  t.after(() => {
    runner.unmount();
    globalThis.fetch = original;
    delete globalThis.window;
    delete globalThis.document;
  });
  const { RestoreAccess } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms/Button": { Button: "button" }
  })(resolve(src, "componets/organisms/OrderHistory/RestoreAccess.tsx"));
  globalThis.fetch = async () => Response.json({}, { status: 403 });
  function render() {
    const page = {};
    walk(
      runner.render(() => RestoreAccess({})),
      ({ type, props }) => {
        if (type === "input") page.input = props;
        if (type === "form") page.submit = props.onSubmit;
        if (props.role === "alert") page.alert = props;
      }
    );
    return page;
  }
  render().input.onChange({ target: { value: "old" } });
  render().submit({ preventDefault() {} });
  await flush();
  const failed = render();
  assert.equal(failed.input["aria-invalid"], true);
  assert.ok(failed.alert.id);
  assert.equal(failed.input["aria-describedby"], failed.alert.id);
  failed.input.onChange({ target: { value: "new" } });
  assert.equal(render().alert, undefined);
  assert.ok(!render().input["aria-invalid"]);
});

function guestPanel(focus) {
  const runner = createHookRunner();
  const { OrderActions } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms/Button": { Button: "button" }
  })(resolve(src, "componets/organisms/OrderDialog/OrderActions.tsx"));
  function render(input) {
    const actions = {};
    walk(
      runner.render(() => OrderActions(input)),
      ({ type, props }) => {
        const target = {
          focus: () => focus.push(props.role || props.children),
          scrollIntoView() {}
        };
        if (typeof props.ref === "function") props.ref(target);
        if (type === "code") actions.code = props.children;
        if (type === "p" && props.role === "status")
          actions.feedback = props.children;
        if (type === "button")
          actions[props.children] = {
            ...props,
            press: () => {
              document.activeElement = target;
              return props.onClick({ currentTarget: target });
            }
          };
      }
    );
    return actions;
  }
  return { render, unmount: runner.unmount };
}

function mountGuestActions(t) {
  const original = globalThis.fetch;
  const sent = [];
  const focus = [];
  const panel = guestPanel(focus);
  globalThis.document = { activeElement: null };
  t.after(() => {
    panel.unmount();
    globalThis.fetch = original;
    delete globalThis.document;
  });
  globalThis.fetch = (_, init) => {
    const answer = deferred();
    sent.push({ ...answer, command: JSON.parse(init.body).command });
    return answer.promise;
  };
  const order = {
    ...view,
    guest: true,
    allowedActions: ["issueTransferCode", "cancelTransfer"]
  };
  const render = (current = order, sessionVersion) =>
    panel.render({
      order: current,
      sessionVersion,
      verifyTransfer: () => current,
      reload() {}
    });
  async function issue(patch = {}) {
    const issued = {
      code: "A".repeat(43),
      expiresAt: Date.now() + 120000,
      transferVersion: crypto.randomUUID(),
      ...patch
    };
    const pending = render().issueCode.press();
    sent.at(-1).resolve(Response.json(issued));
    await pending;
    const current = {
      ...order,
      transferActive: true,
      transferVersion: issued.transferVersion
    };
    return { issued, current };
  }
  return { order, render, focus, sent, issue };
}

test("only a live transfer offers cancellation and its actions keep keyboard feedback", async (t) => {
  const { order, render, focus, sent } = mountGuestActions(t);
  assert.equal(render().cancelCode, undefined);
  order.transferActive = true;
  assert.ok(render().cancelCode);
  delete order.transferActive;
  const issue = render().issueCode.press();
  assert.equal(render().issueCode["aria-disabled"], true);
  sent[0].resolve(
    Response.json({ code: "A".repeat(43), expiresAt: Date.now() + 120000 })
  );
  await issue;
  const cancel = render().cancelCode.press();
  assert.deepEqual(focus, ["status"]);
  assert.equal(render().cancelCode["aria-disabled"], true);
  sent[1].resolve(Response.json({ outcome: { accepted: true } }));
  await cancel;
  assert.equal(render().cancelCode, undefined);
  assert.deepEqual(focus, ["status", "status"]);
  assert.deepEqual(
    sent.map(({ command }) => command.kind),
    ["issueTransferCode", "cancelTransfer"]
  );
});

test("a guest keeps the locally issued code across an unrelated order revision only for the same issue", async (t) => {
  const { render, issue, sent } = mountGuestActions(t);
  const { issued, current } = await issue();
  assert.equal(render().code, issued.code);
  const edited = { ...current, revision: 4, contentRevision: 3 };
  assert.equal(render(edited).code, issued.code);
  const renewed = render({ ...edited, transferVersion: crypto.randomUUID() });
  assert.equal(renewed.code, undefined);
  assert.ok(renewed.newCode && renewed.cancelCode);
  assert.equal(render(edited).code, undefined);
  assert.equal(sent.length, 1);
});

test("the guest transfer panel stays mounted across content edits but resets on an access change", async (t) => {
  const { render, requests } = mount(t, undefined, "dialog");
  const guest = {
    ...offered,
    guest: true,
    allowedActions: ["issueTransferCode", "cancelTransfer"]
  };
  await requests[0].reply(guest);
  const initial = render();
  initial.reload();
  await requests[1].reply({
    ...guest,
    revision: 4,
    contentRevision: 3,
    transferActive: true,
    transferVersion: crypto.randomUUID()
  });
  const edited = render();
  assert.equal(edited.actionKey, initial.actionKey);
  edited.reload();
  await requests[2].reply({
    ...offered,
    revision: 5,
    contentRevision: 3,
    guest: false
  });
  assert.notEqual(render().actionKey, edited.actionKey);
});

const guestOrder = {
  ...view,
  originalItems: [],
  number: 121,
  money: { totalKop: 24200 },
  guest: true,
  archived: false,
  canCopyDelivery: false,
  allowedActions: ["issueTransferCode", "cancelTransfer"]
};
const guestIssue = () => ({
  code: "A".repeat(43),
  expiresAt: Date.now() + 120000,
  transferVersion: crypto.randomUUID()
});
const withTransfer = ({ transferVersion }) => ({
  ...guestOrder,
  transferActive: true,
  transferVersion
});
const cancellation = {
  outcome: { accepted: true },
  view: { ref, revision: 4 }
};

function mountGuestDialog(t) {
  const page = mount(t, undefined, "dialog");
  const focus = [];
  let panel;
  let key;
  t.after(() => panel?.unmount());
  function render(orderRef, sessionVersion) {
    const dialog = page.render(orderRef, sessionVersion);
    if (dialog.actionKey !== key) {
      panel?.unmount();
      panel = dialog.actions && guestPanel(focus);
      key = dialog.actionKey;
    }
    return { ...dialog, ...panel?.render(dialog.actions) };
  }
  return { ...page, focus, render };
}

for (const source of ["manual", "automatic"]) {
  for (const first of ["read", "write"]) {
    for (const action of ["issueCode", "cancelCode"]) {
      test(`guest transfer race keeps ${action} during ${source} refresh with the ${first} first`, async (t) => {
        const { render, requests, focus } = mountGuestDialog(t);
        const issue = guestIssue();
        const issuing = action === "issueCode";
        const before = issuing ? guestOrder : withTransfer(guestIssue());
        const after = issuing
          ? withTransfer(issue)
          : { ...guestOrder, revision: 4 };
        await requests[0].reply(before);
        if (source === "manual") render().reload();
        const pending = render()[action].press();
        const write = requests.at(-1);
        if (source === "automatic") t.mock.timers.tick(60000);
        const read = requests[source === "manual" ? 1 : 2];
        assert.equal(read.body.kind, "detail");
        const previous = { ...before, trackingVersion: 11 };
        if (first === "read") {
          await read.reply(previous);
          if (source === "manual")
            assert.equal(render().data.trackingVersion, 11);
        }
        await write.reply(issuing ? issue : cancellation);
        await pending;
        const check = () => {
          const state = render();
          assert.equal(state.code, issuing ? issue.code : undefined);
          assert.equal(Boolean(state.cancelCode && state.newCode), issuing);
          assert.equal(Boolean(state.issueCode), !issuing);
          assert.equal(state.feedback, issuing ? undefined : "cancelledCode");
        };
        check();
        assert.deepEqual(focus, ["status"]);
        if (first === "write") {
          await read.reply(previous);
          check();
          assert.ok(read.signal.aborted);
        }
        assert.equal(requests.length, 4);
        assert.equal(requests[3].body.kind, "detail");
        await requests[3].reply({}, 503);
        check();
        render().failure.retry();
        await requests[4].reply({ ...after, trackingVersion: 12 });
        check();
        assert.equal(render().failure, undefined);
        assert.equal(render().data.trackingVersion, 12);
        assert.deepEqual(focus, ["status"]);
      });
    }
  }
}

test("guest transfer race never revives a delayed issue over a different version", async (t) => {
  const { render, requests } = mountGuestDialog(t);
  const delayed = guestIssue();
  await requests[0].reply(withTransfer(guestIssue()));
  const pending = render().newCode.press();
  render().reload();
  await requests[2].reply(withTransfer(guestIssue()));
  assert.equal(render().code, undefined);
  await requests[1].reply(delayed);
  await pending;
  assert.equal(render().code, undefined);
  assert.equal(render().feedback, "changed");
  assert.ok(render().newCode && render().cancelCode);
  await requests[3].reply(withTransfer(delayed));
  assert.equal(render().code, undefined);
});

test("guest transfer race accepts a matching read during renewal and discards the code on a later replacement", async (t) => {
  const { render, requests } = mountGuestDialog(t);
  const replacement = guestIssue();
  await requests[0].reply(withTransfer(guestIssue()));
  const pending = render().newCode.press();
  render().reload();
  await requests[2].reply(withTransfer(replacement));
  await requests[1].reply(replacement);
  await pending;
  assert.equal(render().code, replacement.code);
  assert.equal(requests.length, 4);
  await requests[3].reply(withTransfer(guestIssue()));
  assert.equal(render().code, undefined);
  render().reload();
  await requests[4].reply(withTransfer(replacement));
  assert.equal(render().code, undefined);
});

test("guest transfer race rejects a pre-cancel revision and drops the notice for a new issue", async (t) => {
  const { render, requests } = mountGuestDialog(t);
  const previous = withTransfer(guestIssue());
  await requests[0].reply(previous);
  const pending = render().cancelCode.press();
  await requests[1].reply(cancellation);
  await pending;
  await requests[2].reply(previous);
  assert.equal(render().cancelCode, undefined);
  assert.equal(render().feedback, "cancelledCode");
  render().failure.retry();
  await requests[3].reply({ ...withTransfer(guestIssue()), revision: 4 });
  assert.ok(render().cancelCode && render().newCode);
  assert.equal(render().feedback, undefined);
});

test("guest transfer race keeps a newer active grant when cancellation arrives late", async (t) => {
  const { render, requests } = mountGuestDialog(t);
  await requests[0].reply(withTransfer(guestIssue()));
  const pending = render().cancelCode.press();
  render().reload();
  await requests[2].reply({ ...withTransfer(guestIssue()), revision: 4 });
  await requests[1].reply(cancellation);
  await pending;
  await requests[3].reply({}, 503);
  assert.ok(render().newCode && render().cancelCode);
  assert.equal(render().feedback, "changed");
  assert.equal(render().code, undefined);
});

test("guest transfer race can reissue while the cancellation refresh is pending", async (t) => {
  const { render, requests } = mountGuestDialog(t);
  const issue = guestIssue();
  await requests[0].reply(withTransfer(guestIssue()));
  const cancel = render().cancelCode.press();
  await requests[1].reply(cancellation);
  await cancel;
  const pending = render().issueCode.press();
  assert.equal(render().cancelCode, undefined);
  await requests[2].reply({ ...guestOrder, revision: 4 });
  await requests[3].reply(issue);
  await pending;
  assert.equal(render().code, issue.code);
  await requests[4].reply({ ...withTransfer(issue), revision: 4 });
  assert.equal(render().code, issue.code);
});

test("guest transfer race leaves a legacy issue available until the next scheduled or requested read", async (t) => {
  const { render, requests } = mountGuestDialog(t);
  const issue = { ...guestIssue(), transferVersion: undefined };
  await requests[0].reply(guestOrder);
  const pending = render().issueCode.press();
  await requests[1].reply(issue);
  await pending;
  assert.equal(render().code, issue.code);
  assert.equal(requests.length, 2);
  t.mock.timers.tick(60000);
  await requests[2].reply({ ...guestOrder, transferActive: true });
  assert.equal(render().code, undefined);
  assert.ok(render().cancelCode);
});

for (const event of [
  "hide",
  "logout",
  "session",
  "order",
  "rights",
  "denial",
  "limit"
]) {
  test(
    "guest transfer race cannot carry an issue across " + event,
    async (t) => {
      const { render, requests, visibility, change } = mountGuestDialog(t);
      const issue = guestIssue();
      await requests[0].reply(guestOrder);
      const pending = render().issueCode.press();
      if (event === "hide") visibility("hidden");
      else if (event === "logout") change("logout");
      else if (event === "session") render(ref, "another");
      else if (event === "order") render("Y".repeat(43));
      else {
        render().reload();
        if (event === "rights")
          await requests[2].reply({ ...guestOrder, allowedActions: [] });
        else await requests[2].reply({}, event === "limit" ? 429 : 403);
      }
      const count = requests.length;
      if (event !== "session" && event !== "order") render();
      await requests[1].reply(issue);
      await pending;
      assert.equal(requests[1].signal.aborted, true);
      assert.equal(requests.length, count);
      if (event === "hide") visibility("visible");
      else if (event === "rights") render().reload();
      else if (event === "logout" || event === "denial" || event === "limit")
        render().failure.retry();
      else render();
      await requests.at(-1).reply(withTransfer(issue));
      assert.equal(render().code, undefined);
      assert.ok(render().cancelCode);
    }
  );
}

for (const [reason, update, session] of [
  ["a cancelled transfer", { transferActive: undefined }],
  ["a replacement on another device", { transferVersion: crypto.randomUUID() }],
  ["a missing version", { transferVersion: undefined }],
  ["a different order", { ref: "R".repeat(43) }],
  ["a different owner", { guest: false, archived: true }],
  ["a session change", {}, "next"]
]) {
  test("a fresh read hides the guest code after " + reason, async (t) => {
    const { render, issue } = mountGuestActions(t);
    const { issued, current } = await issue();
    assert.equal(render().code, issued.code);
    assert.equal(render({ ...current, ...update }, session).code, undefined);
    assert.equal(render(current).code, undefined);
  });
}

test("a legacy guest code remains usable immediately but a boolean cannot confirm its identity", async (t) => {
  const { render, issue } = mountGuestActions(t);
  const { issued, current } = await issue({ transferVersion: undefined });
  assert.equal(render().code, issued.code);
  assert.equal(render(current).code, undefined);
  assert.ok(render(current).cancelCode);
});

test("an expired guest code disappears without waiting for the next read or overflowing a long timer", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const { render, issue } = mountGuestActions(t);
  const lifetime = 30 * 86400000;
  const { issued, current } = await issue({ expiresAt: Date.now() + lifetime });
  assert.equal(render(current).code, issued.code);
  t.mock.timers.tick(2147483647);
  assert.equal(render(current).code, issued.code);
  t.mock.timers.tick(lifetime - 2147483647);
  assert.equal(render(current).code, undefined);
  assert.ok(render(current).issueCode);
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
  const denied = [];
  const render = () => {
    const page = {};
    walk(
      runner.render(() =>
        OrderActions({
          order,
          sessionVersion: "v",
          deny: (reason) => denied.push(reason)
        })
      ),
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
  const limited = (await show()).save();
  answers
    .shift()
    .resolve(Response.json({ error: "RATE_LIMITED" }, { status: 429 }));
  await limited;
  assert.deepEqual(denied, ["failed"]);
  const save = render().save();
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
