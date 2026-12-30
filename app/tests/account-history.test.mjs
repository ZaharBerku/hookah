import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { load, src } from "./helpers/load-ts.mjs";
import { walk } from "./support/contact-form.mjs";
import { createHookRunner, deferred, flush } from "./support/hook-runner.mjs";
import { appRequire, createLoader } from "./support/load-tsx.mjs";

const original = { ...process.env };
const previousFetch = globalThis.fetch;
const env = {
  CUSTOMER_ACCOUNT_ENABLED: "true",
  CUSTOMER_ACCOUNT_API_TOKEN: "customer",
  ORDER_PORTAL_ENABLED: "true",
  ORDER_PORTAL_API_TOKEN: "portal",
  STRAPI_URL: "http://127.0.0.1:1337"
};
const version = "buyer-session";
const account = "A".repeat(43);
const guest = "G".repeat(43);
const origin = "https://shop.test";
const card = {
  ref: "R".repeat(43),
  number: 17,
  createdAt: "2026-12-26T21:00:00.000Z"
};
const empty = {
  claimsEnabled: true,
  phoneRevision: 8,
  orders: [],
  eligible: []
};
const digest = (value) => createHash("sha256").update(value).digest("hex");

beforeEach(() => Object.assign(process.env, env));
afterEach(() => {
  globalThis.fetch = previousFetch;
  for (const key of Object.keys(env)) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

async function send(action, extra = {}, headers = {}) {
  const { POST } = load(
    resolve(src, "app/api/account/history/[action]/route.ts")
  );
  const request = new NextRequest(origin + "/api/account/history/" + action, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "x-customer-action": "1",
      cookie: "__Host-customer=" + account + "; __Host-order=" + guest,
      ...headers
    },
    body: JSON.stringify({ sessionVersion: version, ...extra })
  });
  const response = await POST(request, { params: Promise.resolve({ action }) });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return { status: response.status, body: await response.json() };
}

test("history only accepts server-bound sessions and actions without a supplied phone or identity", async () => {
  const received = [];
  globalThis.fetch = async (url, init) => {
    received.push({ url, body: JSON.parse(init.body), init });
    return Response.json({
      accepted: true,
      count: 44,
      pending: true,
      orders: [card]
    });
  };
  for (const extra of [
    { phone: "123" },
    { customerId: "x" },
    { guestDigest: digest(guest) },
    { refs: [card.ref] }
  ])
    assert.equal((await send("request", extra)).status, 400);
  assert.equal((await send("read", {}, { cookie: "" })).status, 401);
  assert.equal(
    (await send("attach", {}, { origin: "https://elsewhere.test" })).status,
    403
  );
  assert.equal((await send("decide")).status, 404);
  assert.equal(received.length, 0);
  assert.deepEqual(await send("request"), {
    status: 200,
    body: { accepted: true }
  });
  assert.deepEqual(received[0].body.input, {
    sessionVersion: version,
    claimsVersion: 1
  });
  assert.equal(received[0].body.guestDigest, undefined);
  const choice = { refs: [card.ref], phoneRevision: 8 };
  assert.deepEqual(await send("attach", choice), {
    status: 200,
    body: { accepted: true }
  });
  assert.equal(
    received[1].url,
    env.STRAPI_URL + "/api/customer/history/attach"
  );
  assert.equal(received[1].init.headers.Authorization, "Bearer customer");
  assert.equal(received[1].init.cache, "no-store");
  assert.equal(received[1].body.sessionDigest, digest(account));
  assert.equal(received[1].body.guestDigest, digest(guest));
  assert.deepEqual(received[1].body.input, {
    sessionVersion: version,
    claimsVersion: 1,
    ...choice
  });
  for (const key of ["CUSTOMER_ACCOUNT_ENABLED", "ORDER_PORTAL_ENABLED"]) {
    process.env[key] = "false";
    assert.equal((await send("read")).status, 404);
    process.env[key] = "true";
  }
  assert.equal(received.length, 2);
});

test("only entitled order cards and generic failures can cross the account boundary", async () => {
  globalThis.fetch = async () =>
    Response.json({
      ...empty,
      candidates: [card],
      claim: { owner: 17 },
      eligible: [{ ...card, contact: "private" }]
    });
  assert.deepEqual(await send("read"), {
    status: 200,
    body: { ...empty, eligible: [card] }
  });
  globalThis.fetch = async () =>
    Response.json({ error: "OTHER_OWNER" }, { status: 409 });
  assert.deepEqual(await send("request"), {
    status: 503,
    body: { error: "UNAVAILABLE" }
  });
});

function mount(t, locale) {
  const runner = createHookRunner();
  const requests = [];
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    body: {}
  });
  document.activeElement = document.body;
  t.after(() => {
    runner.unmount();
    delete globalThis.window;
    delete globalThis.document;
  });
  globalThis.fetch = (url, init) => {
    const answer = deferred();
    requests.push({
      url,
      body: JSON.parse(init.body),
      signal: init.signal,
      async reply(data, status = 200) {
        answer.resolve(Response.json(data, { status }));
        await flush();
      }
    });
    return answer.promise;
  };
  const loadModule = createLoader({
    react: runner.react,
    "next-intl": {
      useLocale: () => locale ?? "uk",
      useTranslations: (namespace) =>
        locale
          ? appRequire("next-intl").createTranslator({
              locale,
              namespace,
              messages: appRequire(`./messages/${locale}.json`)
            })
          : (key) => key
    },
    "@/utils/navigation": createLoader({})(
      resolve(src, "utils/navigation/index.ts")
    ),
    "@/componets/atoms/Button": { Button: "button" }
  });
  const { AccountHistory } = loadModule(
    resolve(src, "componets/organisms/AccountHistory/index.tsx")
  );
  const elements = () => {
    const tree = runner.render(() =>
      AccountHistory({ sessionVersion: version })
    );
    const result = [];
    walk(tree, (node) => result.push(node));
    return result;
  };
  const press = (label) =>
    elements()
      .find((node) => node.type === "button" && node.props.children === label)
      .props.onClick();
  const rendered = () =>
    JSON.stringify(elements().map((node) => node.props.children));
  elements();
  return {
    requests,
    elements,
    press,
    rendered,
    changes: loadModule(resolve(src, "lib/accountChanges.ts"))
  };
}

test("guest proof needs one explicit opt-in after showing the exact purchases", async (t) => {
  const page = mount(t);
  const eligible = [card, { ...card, number: 19, ref: "Z".repeat(43) }];
  await page.requests[0].reply({ ...empty, eligible });
  assert.match(page.rendered(), /17/);
  assert.match(page.rendered(), /19/);
  assert.equal(page.requests.length, 1);
  page.press("attach");
  assert.equal(page.requests[1].url, "/api/account/history/attach");
  assert.deepEqual(page.requests[1].body, {
    sessionVersion: version,
    phoneRevision: 8,
    refs: eligible.map((item) => item.ref)
  });
  await page.requests[1].reply({ accepted: true });
  assert.equal(page.requests[2].url, "/api/account/history/read");
  assert.doesNotMatch(page.rendered(), /"attach"/);
  await page.requests[2].reply({ ...empty, orders: eligible });
  assert.doesNotMatch(page.rendered(), /"attach"/);
  page.press("request");
  assert.deepEqual(page.requests[3].body, { sessionVersion: version });
  await page.requests[3].reply({ accepted: true });
  assert.match(page.rendered(), /requested/);
});

test("a fresh rights check removes revoked cards and supersedes stale responses across tabs", async (t) => {
  const page = mount(t);
  await page.requests[0].reply({ ...empty, orders: [card] });
  assert.match(page.rendered(), /17/);
  window.dispatchEvent(new Event("focus"));
  assert.doesNotMatch(page.rendered(), /17/);
  document.dispatchEvent(new Event("visibilitychange"));
  await page.requests.at(-1).reply(empty);
  assert.doesNotMatch(page.rendered(), /17/);
  await page.requests[1].reply({ ...empty, orders: [card] });
  assert.doesNotMatch(page.rendered(), /17/);
  window.dispatchEvent(new Event("focus"));
  page.changes.applyAccountChange("logout");
  await page.requests.at(-1).reply({ ...empty, orders: [card] });
  assert.doesNotMatch(page.rendered(), /17/);
});

test("limited history hides the old cards and allows a later fresh check", async (t) => {
  const page = mount(t);
  await page.requests[0].reply({ ...empty, eligible: [card] });
  window.dispatchEvent(new Event("focus"));
  await page.requests[1].reply({ error: "RATE_LIMITED" }, 429);
  assert.doesNotMatch(page.rendered(), /17|"attach"/);
  assert.match(page.rendered(), /retry/);
  page.press("retry");
  await page.requests[2].reply(empty);
  assert.doesNotMatch(page.rendered(), /limited/);
});

test("a failed request stays visible after the next rights check", async (t) => {
  const page = mount(t);
  await page.requests[0].reply({ ...empty, orders: [card] });
  page.press("request");
  await page.requests[1].reply({ error: "UNAVAILABLE" }, 503);
  await page.requests[2].reply(empty);
  assert.doesNotMatch(page.rendered(), /17/);
  assert.match(page.rendered(), /requestFailed/);
  page.press("request");
  await page.requests[3].reply({ accepted: true });
  assert.doesNotMatch(page.rendered(), /requestFailed/);
});

for (const action of ["request", "attach"]) {
  test(
    action + " success and a failed refresh retry only the read",
    async (t) => {
      const page = mount(t);
      const acknowledgement = action === "request" ? /requested/ : /attached/;
      await page.requests[0].reply({ ...empty, eligible: [card] });
      page.press(action);
      await page.requests[1].reply({ accepted: true });
      await page.requests[2].reply({ error: "UNAVAILABLE" }, 503);
      assert.match(page.rendered(), acknowledgement);
      assert.match(page.rendered(), /error/);
      assert.doesNotMatch(page.rendered(), /17/);
      page.press("retry");
      assert.equal(page.requests[3].url, "/api/account/history/read");
      await page.requests[3].reply(empty);
      assert.match(page.rendered(), acknowledgement);
      assert.doesNotMatch(page.rendered(), /error|17/);
      assert.equal(page.requests.length, 4);
      page.changes.applyAccountChange("logout");
      assert.doesNotMatch(page.rendered(), acknowledgement);
    }
  );

  test(
    action + " limit survives successful background reads until a new action",
    async (t) => {
      const page = mount(t);
      const available = { ...empty, eligible: [card] };
      await page.requests[0].reply(available);
      page.press(action);
      await page.requests[1].reply({ error: "RATE_LIMITED" }, 429);
      assert.equal(page.requests[2].url, "/api/account/history/read");
      await page.requests[2].reply(available);
      assert.match(page.rendered(), /limited/);
      window.dispatchEvent(new Event("focus"));
      await page.requests[3].reply(available);
      assert.match(page.rendered(), /limited/);
      page.press(action);
      assert.doesNotMatch(page.rendered(), /limited/);
      await page.requests[4].reply({ accepted: true });
      await page.requests[5].reply(empty);
      assert.match(
        page.rendered(),
        action === "request" ? /requested/ : /attached/
      );
      page.changes.applyAccountChange("logout");
      assert.doesNotMatch(page.rendered(), /requested|attached|17/);
    }
  );
}

test("history coalesces the pending tab return but a later focus rechecks rights", async (t) => {
  const page = mount(t);
  await page.requests[0].reply({ ...empty, eligible: [card] });
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  assert.doesNotMatch(page.rendered(), /17/);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  window.dispatchEvent(new Event("focus"));
  assert.equal(page.requests.length, 2);
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  assert.equal(page.requests[1].signal.aborted, true);
  await page.requests[2].reply(empty);
  await page.requests[1].reply({ ...empty, eligible: [card] });
  assert.doesNotMatch(page.rendered(), /17/);
});

test("the overview can request guest attachment choices without copying every owned order", async () => {
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ ...empty, eligible: [card], orders: [card] });
  };
  assert.deepEqual(await send("read", { eligibleOnly: true }), {
    status: 200,
    body: { ...empty, eligible: [card] }
  });
  assert.deepEqual(sent.input, { sessionVersion: version, eligibleOnly: true });
  assert.equal((await send("read", { eligibleOnly: "true" })).status, 400);
  assert.equal(
    (await send("read", { eligibleOnly: true, customerId: "foreign" })).status,
    400
  );
  assert.equal((await send("request", { eligibleOnly: true })).status, 400);
});

test("archive pause removes old transfer controls, preserves approved rows and recovers on a fresh read", async (t) => {
  const page = mount(t);
  const ready = { ...empty, claimsEnabled: true, eligible: [card] };
  await page.requests[0].reply(ready);
  page.press("request");
  await page.requests[1].reply({ error: "CLAIMS_PAUSED" }, 409);
  assert.doesNotMatch(page.rendered(), /"attach"|"request"/);
  assert.match(page.rendered(), /"paused"/);
  await page.requests[2].reply({
    ...ready,
    claimsEnabled: false,
    orders: [{ ...card, number: 42 }]
  });
  assert.match(page.rendered(), /42/);
  assert.doesNotMatch(page.rendered(), /17|"attach"|"request"/);
  window.dispatchEvent(new Event("focus"));
  await page.requests[3].reply(ready);
  assert.match(page.rendered(), /"attach"/);
  assert.doesNotMatch(page.rendered(), /"paused"/);
});

test("a paused action cannot restore cleared order cards in a hidden tab", async (t) => {
  const page = mount(t);
  await page.requests[0].reply({ ...empty, orders: [card] });
  page.press("request");
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  assert.doesNotMatch(page.rendered(), /17/);
  await page.requests[1].reply({ error: "CLAIMS_PAUSED" }, 409);
  assert.doesNotMatch(page.rendered(), /17/);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await page.requests[2].reply({ ...empty, claimsEnabled: false });
  assert.match(page.rendered(), /"paused"/);
});

function focusControl(page, label) {
  const button = () =>
    page
      .elements()
      .find(({ type, props }) => type === "button" && props.children === label)
      .props;
  const control = {};
  const { ref } = button();
  if (ref) ref.current = control;
  document.activeElement = control;
  return { button, control };
}

function mountPause(page, control) {
  const notice = page
    .elements()
    .find(
      ({ props }) => props.role === "status" && props.children === "paused"
    );
  assert.ok(notice);
  if (document.activeElement === control)
    document.activeElement = document.body;
  const target = {
    focus() {
      document.activeElement = target;
    },
    scrollIntoView() {}
  };
  notice.props.ref?.(target);
  return target;
}

for (const action of ["request", "attach"]) {
  for (const moved of [false, true]) {
    test(`archive pause after ${action} ${moved ? "respects focus moved elsewhere" : "returns focus to the notice once"}`, async (t) => {
      const page = mount(t);
      await page.requests[0].reply({ ...empty, eligible: [card] });
      const { button, control } = focusControl(page, action);
      page.press(action);
      const busy = button();
      if (busy.disabled) document.activeElement = document.body;
      page.press(action);
      assert.equal(page.requests.length, 2);
      const other = {};
      if (moved) document.activeElement = other;
      await page.requests[1].reply({ error: "CLAIMS_PAUSED" }, 409);
      const notice = mountPause(page, control);
      assert.equal(document.activeElement, moved ? other : notice);
      assert.equal(busy["aria-disabled"], true);
      document.activeElement = other;
      await page.requests[2].reply({ ...empty, claimsEnabled: false });
      mountPause(page, control);
      assert.equal(document.activeElement, other);
      assert.equal(page.requests.length, 3);
    });
  }
}

for (const focused of [true, false]) {
  test(`a background archive pause ${focused ? "replaces the focused control" : "does not take focus"}`, async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const page = mount(t);
    await page.requests[0].reply(empty);
    const control = focused ? focusControl(page, "request").control : null;
    t.mock.timers.tick(60_000);
    await page.requests[1].reply({ ...empty, claimsEnabled: false });
    const notice = mountPause(page, control);
    assert.equal(document.activeElement, focused ? notice : document.body);
  });
}

for (const locale of ["uk", "ru"]) {
  test(`a paused archive gives conditional guidance and a localized store contact in ${locale}`, async (t) => {
    const page = mount(t, locale);
    await page.requests[0].reply({ ...empty, claimsEnabled: false });
    const nodes = page.elements();
    const link = nodes.find(({ props }) => props.href);
    assert.ok(link);
    const html = renderToStaticMarkup(
      createElement(
        appRequire("next-intl").NextIntlClientProvider,
        { locale, messages: {}, timeZone: "Europe/Kyiv" },
        link
      )
    );
    assert.match(html, new RegExp(`href="/${locale}/contacts"`));
    assert.match(html, /магазин/iu);
    const notice = nodes.find(({ props }) => props.role === "status");
    assert.equal(notice.props.tabIndex, -1);
    assert.match(
      notice.props.children,
      locale === "uk" ? /якщо.*запит/iu : /если.*запрос/iu
    );
    assert.equal(page.requests.length, 1);
  });
}
