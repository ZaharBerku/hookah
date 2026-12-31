import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";
import { walk } from "./support/contact-form.mjs";
import { createHookRunner, deferred, flush } from "./support/hook-runner.mjs";
import { appRequire, createLoader } from "./support/load-tsx.mjs";

const route = resolve(src, "app/api/account/auth/[action]/route.ts");
const origin = "https://shop.test";
const session = "__Host-customer";
const registration = "__Host-customer-registration";
const input = { email: "buyer@example.test", password: "A long passphrase 77" };
const challenge = { requestId: "a".repeat(64) };
const activation = { ...challenge, code: "01234567" };
const hash = (value) => createHash("sha256").update(value).digest("hex");
const original = { ...process.env };
const realFetch = globalThis.fetch;
let calls;

beforeEach(() => {
  calls = [];
  process.env.CUSTOMER_ACCOUNT_ENABLED = "true";
  process.env.CUSTOMER_ACCOUNT_API_TOKEN = "dedicated";
  process.env.ORDER_PORTAL_ENABLED = "true";
  process.env.ORDER_PORTAL_API_TOKEN = "portal";
  process.env.API_TOKEN = "catalog";
  process.env.STRAPI_URL = "http://127.0.0.1:1337";
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const action = url.split("/").at(-1);
    const payload = ["register", "forgot", "changeEmail", "resend"].includes(
      action
    )
      ? challenge
      : { authenticated: ["login", "confirm"].includes(action) };
    return Response.json({
      ...payload,
      password: "internal only",
      customerId: "private"
    });
  };
});

afterEach(() => {
  for (const key of [
    "CUSTOMER_ACCOUNT_ENABLED",
    "CUSTOMER_ACCOUNT_API_TOKEN",
    "ORDER_PORTAL_ENABLED",
    "ORDER_PORTAL_API_TOKEN",
    "STRAPI_URL",
    "API_TOKEN"
  ]) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
  globalThis.fetch = realFetch;
});

const submit = async (action, data, headers = {}, query = "") => {
  const { POST } = load(route);
  const request = new NextRequest(
    origin + "/api/account/auth/" + action + query,
    {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-customer-action": "1",
        "x-real-ip": "192.0.2.10",
        ...headers
      },
      body: typeof data === "string" ? data : JSON.stringify(data)
    }
  );
  const response = await POST(request, { params: Promise.resolve({ action }) });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return {
    status: response.status,
    body: await response.json(),
    cookies: response.cookies
  };
};

test("disabled accounts and missing credentials fail closed without falling back to the catalog token", async () => {
  delete process.env.CUSTOMER_ACCOUNT_ENABLED;
  assert.equal((await submit("login", input)).status, 404);
  const { strapiAccount } = load(resolve(src, "lib/strapi.ts"));
  assert.throws(() => strapiAccount("auth/login", input));
  process.env.CUSTOMER_ACCOUNT_ENABLED = "true";
  delete process.env.CUSTOMER_ACCOUNT_API_TOKEN;
  assert.equal((await submit("login", input)).status, 404);
  assert.equal(calls.length, 0);
});

test("auth mutations reject cross-site requests, overlong bodies, unexpected actions and identity fields", async () => {
  for (const header of [
    { origin: "" },
    { origin: "https://shop.test.other" },
    { "sec-fetch-site": "cross-site" },
    { "content-type": "text/plain" },
    { "x-customer-action": "" }
  ]) {
    assert.equal((await submit("login", input, header)).status, 403);
  }
  for (const data of [
    null,
    [],
    "{",
    { ...input, customerId: "other" },
    { ...input, ip: "192.0.2.2" },
    { ...input, role: "admin" },
    { ...input, password: { customerId: "user" } }
  ]) {
    assert.equal((await submit("login", data)).status, 400);
  }
  assert.equal(
    (await submit("login", input, {}, "?customerId=other")).status,
    400
  );
  assert.equal((await submit("login", "x".repeat(10000))).status, 413);
  assert.equal((await submit("constructor", {})).status, 404);
  assert.equal((await submit("unsupported", {})).status, 404);
  assert.equal(calls.length, 0);
});

const secureCookie = (cookies, name, seconds) => {
  const cookie = cookies.get(name);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.sameSite, "lax");
  assert.equal(cookie.path, "/");
  assert.equal(cookie.domain, undefined);
  assert.equal(cookie.maxAge, seconds);
  if (seconds) assert.match(cookie.value, /^[A-Za-z0-9_-]{43}$/);
  else assert.equal(cookie.value, "");
  return cookie.value;
};

test("only the server sees registration proof and session secrets, and login rotates the current cookie", async () => {
  const registered = await submit("register", input, {
    "x-customer-locale": "ru"
  });
  assert.deepEqual(registered.body, challenge);
  const proof = secureCookie(registered.cookies, registration, 900);
  assert.equal(calls[0].body.registrationDigest, hash(proof));
  assert.equal(calls[0].body.locale, "ru");
  assert.equal(calls[0].body.ip, "192.0.2.10");
  assert.equal(
    calls[0].url,
    "http://127.0.0.1:1337/api/customer/auth/register"
  );
  assert.equal(calls[0].init.headers.Authorization, "Bearer dedicated");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].init.body.includes(proof), false);
  const headers = { cookie: registration + "=" + proof };
  const retry = await submit("resend", challenge, headers);
  assert.equal(secureCookie(retry.cookies, registration, 900), proof);
  const confirmed = await submit("confirm", activation, headers);
  assert.deepEqual(confirmed.body, { authenticated: true });
  secureCookie(confirmed.cookies, registration, 0);
  const first = secureCookie(confirmed.cookies, session, 2592000);
  assert.equal(calls[2].body.registrationDigest, hash(proof));
  assert.equal(calls[2].body.newSessionDigest, hash(first));
  const login = await submit("login", input, { cookie: session + "=" + first });
  const second = secureCookie(login.cookies, session, 2592000);
  assert.notEqual(first, second);
  assert.equal(calls[3].body.sessionDigest, hash(first));
  assert.equal(calls[3].body.newSessionDigest, hash(second));
  assert.equal(calls[3].init.body.includes(first), false);
  assert.equal(calls[3].init.body.includes(second), false);
});

test("recovery never issues a session and settings use only the HttpOnly cookie", async () => {
  const value = "B".repeat(43);
  const headers = { cookie: session + "=" + value };
  for (const [action, body] of [
    ["forgot", { email: input.email }],
    ["changeEmail", input]
  ]) {
    const result = await submit(action, body, headers);
    assert.deepEqual(result.body, challenge);
    assert.equal(result.cookies.has(session), false);
    assert.equal(calls.at(-1).body.sessionDigest, hash(value));
  }
  for (const [action, body] of [
    ["reset", { ...activation, password: input.password }],
    ["confirmEmailChange", activation],
    ["logout", {}],
    ["logoutAll", {}],
    ["close", { password: input.password, consent: true }]
  ]) {
    const result = await submit(action, body, headers);
    assert.deepEqual(result.body, { authenticated: false });
    secureCookie(result.cookies, session, 0);
    secureCookie(result.cookies, registration, 0);
    if (["close", "reset", "confirmEmailChange"].includes(action)) {
      assert.deepEqual(
        result.cookies.getAll().map(({ name }) => name),
        [session, registration]
      );
    }
  }
});

test("disabled accounts forward only explicit logout actions with the dedicated token", async () => {
  process.env.CUSTOMER_ACCOUNT_ENABLED = "false";
  const secret = "B".repeat(43);
  const headers = { cookie: session + "=" + secret };
  for (const action of ["logout", "logoutAll"]) {
    const result = await submit(action, {}, headers);
    assert.deepEqual(result.body, { authenticated: false });
    secureCookie(result.cookies, session, 0);
    secureCookie(result.cookies, registration, 0);
    assert.equal(calls.at(-1).init.headers.Authorization, "Bearer dedicated");
    assert.equal(calls.at(-1).body.sessionDigest, hash(secret));
  }
  for (const action of ["close", "reset", "login", "logoutExtra"]) {
    assert.equal((await submit(action, {}, headers)).status, 404);
  }
  const invalid = await submit("logout", { unexpected: 1 }, headers);
  assert.equal(invalid.status, 400);
  assert.equal(invalid.cookies.has(session), false);
  const forged = await submit("logoutAll", {}, { ...headers, origin: "" });
  assert.equal(forged.status, 403);
  assert.equal(forged.cookies.has(session), false);
  assert.equal(calls.length, 2);
  delete process.env.CUSTOMER_ACCOUNT_API_TOKEN;
  const local = await submit("logoutAll", {}, headers);
  assert.equal(calls.length, 2);
  assert.equal(local.status, 503);
  assert.deepEqual(local.body, { error: "LOGOUT_UNCONFIRMED" });
  secureCookie(local.cookies, session, 0);
  secureCookie(local.cookies, registration, 0);
});

test("a valid logout clears device credentials on failure without claiming server revocation", async () => {
  const headers = { cookie: session + "=" + "C".repeat(43) };
  for (const respond of [
    () => Promise.reject(new Error("offline")),
    () => new Response("bad gateway", { status: 502 }),
    () => Response.json({ error: "UNAVAILABLE" }, { status: 503 }),
    () => Response.json({ authenticated: true })
  ]) {
    globalThis.fetch = respond;
    for (const action of ["logout", "logoutAll"]) {
      const result = await submit(action, {}, headers);
      assert.equal(result.status, 503);
      assert.deepEqual(result.body, { error: "LOGOUT_UNCONFIRMED" });
      secureCookie(result.cookies, session, 0);
      secureCookie(result.cookies, registration, 0);
    }
    const close = await submit(
      "close",
      { password: input.password, consent: true },
      headers
    );
    assert.equal(close.status, 503);
    assert.equal(close.cookies.has(session), false);
  }
  globalThis.fetch = () =>
    Response.json({ error: "SIGNED_OUT" }, { status: 401 });
  const rejected = await submit("logoutAll", {}, headers);
  assert.deepEqual(rejected.body, { error: "SIGNED_OUT" });
  assert.equal(rejected.status, 401);
  secureCookie(rejected.cookies, session, 0);
  secureCookie(rejected.cookies, registration, 0);
});

test("malformed upstream data and network errors cannot disclose credentials or set a session", async () => {
  for (const error of [
    () => Response.json({ authenticated: false }),
    () => Response.json({ error: "secret" }, { status: 400 }),
    () => new Response("secret"),
    () => {
      throw new Error("secret");
    }
  ]) {
    globalThis.fetch = error;
    const result = await submit("login", input);
    assert.deepEqual(result.body, { error: "UNAVAILABLE" });
    assert.equal(result.cookies.has(session), false);
  }
  globalThis.fetch = () =>
    Response.json({ error: "INVALID_CREDENTIALS" }, { status: 401 });
  const result = await submit("login", input);
  assert.deepEqual(result.body, { error: "INVALID_CREDENTIALS" });
  assert.equal(result.status, 401);
});

test("a sign-out, a hidden page and a restored one reach every private screen", () => {
  const { subscribeAccountChange, notifyAccountChange } = load(
    resolve(src, "lib/accountChanges.ts")
  );
  const page = new EventTarget();
  const events = [];
  const stop = subscribeAccountChange((value) => events.push(value), page);
  notifyAccountChange("logout", page);
  const move = (type, persisted) =>
    page.dispatchEvent(Object.assign(new Event(type), { persisted }));
  move("pageshow", false);
  assert.deepEqual(events, ["logout"]);
  move("pagehide", true);
  move("pageshow", true);
  assert.deepEqual(events, ["logout", "hide", "refresh"]);
  stop();
  move("pagehide", true);
  assert.equal(events.length, 3);
});

function mountAuth(t, authenticated, checkout = false) {
  const runner = createHookRunner();
  const native = globalThis.FormData;
  globalThis.window = new EventTarget();
  globalThis.FormData = class extends Map {
    constructor(values) {
      super(Object.entries(values));
    }
  };
  t.after(() => {
    runner.unmount();
    delete globalThis.window;
    globalThis.FormData = native;
  });
  const messages = appRequire("./messages/uk.json");
  const translate = appRequire("next-intl").createTranslator({
    locale: "uk",
    messages,
    namespace: "AccountAuth"
  });
  const onSignedIn = t.mock.fn();
  const modules = createLoader({
    react: runner.react,
    "./actions": load(
      resolve(src, "componets/organisms/AccountAuth/actions.ts")
    ),
    "next-intl": { useLocale: () => "uk", useTranslations: () => translate },
    "@/componets/atoms": { Button: "button", Field: "input" },
    "@/utils/variables": { modalNames: { ModalCompletionOrder: "completed" } }
  });
  const { AccountAuthForm } = modules(
    resolve(src, "componets/organisms/AccountAuth/AccountAuthForm.tsx")
  );
  const render = () => {
    const view = { buttons: new Map() };
    walk(
      runner.render(() => {
        if (checkout) {
          const { useCheckoutSession } = modules(
            resolve(src, "hooks/useCheckoutDefaults.ts")
          );
          view.session = useCheckoutSession(false);
        }
        return AccountAuthForm({ authenticated, onSignedIn });
      }),
      (node) => {
        if (node.type === "button")
          view.buttons.set(node.props.children, node.props.onClick);
        if (node.type === "form") view.form = node;
        if (node.props?.name) view[node.props.name] = node;
        if (node.type?.name === "Password") view.password = node;
        if (node.type?.name === "Resend") view.resend = node.props.onClick;
        if (node.type === "h2") view.heading = node.props.children;
        if (node.props?.role === "status") {
          view.notice ??= node.props.children;
          view.status = node.props.children;
        }
        if (node.props?.role === "alert") view.alert = node.props.children;
      }
    );
    return view;
  };
  const send = async (values) => {
    render().form.props.onSubmit({
      preventDefault() {},
      currentTarget: values
    });
    await flush();
  };
  const move = (type) => () => {
    window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
    return render();
  };
  return {
    render,
    modules,
    hide: move("pagehide"),
    restore: move("pageshow"),
    send,
    onSignedIn,
    labels: messages.AccountAuth
  };
}

test("restoring a signed-in form keeps settings", (t) => {
  const { render, restore, labels } = mountAuth(t, true);
  assert.equal(render().heading, labels.title.settings);
  const restored = restore();
  assert.equal(restored.heading, labels.title.settings);
  assert.ok(restored.buttons.has(labels.logout));
});

for (const [start, step] of [
  ["register", "confirm"],
  ["forgot", "reset"],
  ["changeEmail", "confirmEmailChange"]
]) {
  test(
    "restoring the " +
      step +
      " form clears private inputs before it is hidden and keeps the current challenge",
    async (t) => {
      const { hide, render, restore, send, labels } = mountAuth(
        t,
        start === "changeEmail"
      );
      render().buttons.get(labels[start])();
      await send(start === "forgot" ? { email: input.email } : input);
      const active = render();
      assert.equal(active.heading, labels.title[step]);
      assert.ok(active.status.join("").includes(input.email));
      let shown = active;
      for (const next of [hide(), restore()]) {
        assert.equal(next.heading, active.heading);
        assert.equal(next.form.key, active.form.key);
        assert.notEqual(next.code.key, shown.code.key);
        assert.equal(next.status.join("").includes(input.email), false);
        shown = next;
      }
      await send({
        code: activation.code,
        ...(step === "reset" && { password: input.password })
      });
      assert.equal(calls.at(-1).url, "/api/account/auth/" + step);
      assert.equal(calls.at(-1).body.requestId, challenge.requestId);
    }
  );
}

const signOut = () =>
  window.dispatchEvent(
    Object.assign(new Event("storage"), {
      key: "customer-session-change",
      newValue: "logout"
    })
  );

test("a local password reset preserves only guest checkout data and still signs out other tabs", async (t) => {
  const { modules, render, send, labels } = mountAuth(t, false, true);
  const changes = [];
  window.localStorage = {
    setItem: (_, change) => changes.push(change),
    removeItem: () => {}
  };
  const { Modal } = modules(resolve(src, "stores/modal.ts"));
  const modal = new Modal();
  const guest = render().session;
  modal.openModal("completed", { details: { patch: { name: "Alice" } } });
  render().buttons.get(labels.forgot)();
  await send({ email: input.email });
  await send({ code: activation.code, password: input.password });
  assert.equal(render().notice, labels.resetDone);
  assert.deepEqual(changes, ["logout"]);
  assert.equal(render().session.key, guest.key);
  assert.equal(guest.current(), false);
  assert.equal(modal.data.completed.details.patch.name, "Alice");
  signOut();
  assert.notEqual(render().session.key, guest.key);
  assert.equal(modal.data?.completed, undefined);
});

/** One browser: its tabs share cookies and reach a small store of codes through the real route. */
function openBrowser() {
  const jar = new Map();
  const codes = new Map();
  const asked = [];
  const answer = (action, { input, registrationDigest }) => {
    if (action === "register" || action === "forgot") {
      const requestId = hash(action + codes.size);
      codes.set(requestId, action === "register" && registrationDigest);
      return [{ requestId }];
    }
    const binding = codes.get(input.requestId);
    if (binding && binding !== registrationDigest)
      return [{ error: "REGISTRATION_LOST" }, 409];
    if (input.code !== activation.code) return [{ error: "INVALID_CODE" }, 400];
    return [{ authenticated: action === "confirm" }];
  };
  globalThis.fetch = async (url, init) => {
    const action = url.split("/").at(-1);
    if (url.startsWith("http")) {
      asked.push(action);
      const [body, status] = answer(action, JSON.parse(init.body));
      return Response.json(body, { status });
    }
    const { body, cookies, status } = await submit(action, init.body, {
      ...init.headers,
      cookie: [...jar].map((pair) => pair.join("=")).join("; ")
    });
    for (const { name, value, maxAge } of cookies.getAll())
      if (maxAge) jar.set(name, value);
      else jar.delete(name);
    return Response.json(body, { status });
  };
  const inOtherTab = async (action, data) => {
    const response = await fetch("/api/account/auth/" + action, {
      headers: {},
      body: JSON.stringify(data)
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  return { asked, inOtherTab, jar };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await flush();
};

test("a registration that a reset in another tab ended starts again without spending a code", async (t) => {
  const { asked, inOtherTab, jar } = openBrowser();
  const { render, send, onSignedIn, labels } = mountAuth(t);
  render().buttons.get(labels.register)();
  await send(input);
  await settle();
  assert.equal(render().heading, labels.title.confirm);
  assert.deepEqual([...jar.keys()], [registration]);
  const recovery = await inOtherTab("forgot", { email: "other@example.test" });
  await inOtherTab("reset", {
    ...recovery,
    code: activation.code,
    password: input.password
  });
  assert.equal(jar.size, 0);
  signOut();
  assert.equal(render().heading, labels.title.confirm);
  await send({ code: activation.code });
  await settle();
  const lost = render();
  assert.equal(asked.includes("confirm"), false);
  assert.equal(lost.heading, labels.title.register);
  assert.ok(labels.errors.REGISTRATION_LOST);
  assert.equal(lost.alert, labels.errors.REGISTRATION_LOST);
  await send(input);
  await settle();
  const again = render();
  assert.deepEqual(
    [again.heading, again.alert],
    [labels.title.confirm, undefined]
  );
  await send({ code: activation.code });
  await settle();
  assert.equal(render().heading, labels.title.settings);
  assert.equal(onSignedIn.mock.callCount(), 1);
  assert.deepEqual([...jar.keys()], [session]);
});

test("a registration that another tab replaced starts again from its code or a new letter and keeps the address", async (t) => {
  for (const action of ["confirm", "resend"]) {
    const { inOtherTab, jar } = openBrowser();
    const { render, send, labels } = mountAuth(t);
    render().buttons.get(labels.register)();
    await send(input);
    await settle();
    await inOtherTab("register", { ...input, email: "other@example.test" });
    const proof = jar.get(registration);
    if (action === "confirm") await send({ code: activation.code });
    else render().resend();
    await settle();
    const lost = render();
    assert.equal(lost.heading, labels.title.register, action);
    assert.equal(lost.alert, labels.errors.REGISTRATION_LOST, action);
    assert.equal(lost.email.props.defaultValue, input.email);
    assert.equal(jar.get(registration), proof);
  }
});

test("a late sign-out signal leaves a valid registration and recovery usable", async (t) => {
  for (const [start, step, done, cookies] of [
    ["register", "confirm", "settings", [session]],
    ["forgot", "reset", "login", []]
  ]) {
    const { jar } = openBrowser();
    const { render, send, labels } = mountAuth(t);
    render().buttons.get(labels[start])();
    await send(start === "forgot" ? { email: input.email } : input);
    await settle();
    signOut();
    const enter = (code) =>
      send(step === "reset" ? { code, password: input.password } : { code });
    assert.equal(render().heading, labels.title[step]);
    await enter("00000000");
    await settle();
    const refused = render();
    assert.equal(refused.heading, labels.title[step]);
    assert.equal(refused.alert, labels.errors.INVALID_CODE);
    await enter(activation.code);
    await settle();
    assert.equal(render().heading, labels.title[done]);
    assert.deepEqual([...jar.keys()], cookies);
  }
});

test("a sign-out in another tab leaves the code step only when it belonged to that session", async (t) => {
  for (const [start, step] of [
    ["register", "confirm"],
    ["forgot", "reset"]
  ]) {
    const { render, send, labels } = mountAuth(t);
    render().buttons.get(labels[start])();
    await send(input);
    const typed = render().code.key;
    signOut();
    const kept = render();
    assert.equal(kept.heading, labels.title[step]);
    assert.notEqual(kept.code.key, typed);
    assert.equal(kept.status.join("").includes(input.email), false);
    await send({ code: activation.code, password: input.password });
    const done = render();
    assert.equal(calls.at(-1).body.code, activation.code);
    assert.equal(
      done.heading,
      labels.title[step === "reset" ? "login" : "settings"]
    );
    if (step === "reset") assert.equal(done.notice, labels.resetDone);
  }
  const settings = mountAuth(t, true);
  settings.render().buttons.get(settings.labels.changeEmail)();
  signOut();
  assert.equal(settings.render().heading, settings.labels.title.login);
});

test("a sign-in that is still pending when the page is hidden never completes in it", async (t) => {
  const { hide, render, send, onSignedIn, labels } = mountAuth(t);
  const answer = deferred();
  let signal;
  globalThis.fetch = (url, init) => {
    signal = init.signal;
    return answer.promise;
  };
  const typed = render().form.key;
  await send(input);
  assert.equal(render().form.props["aria-busy"], true);
  const hidden = hide();
  assert.equal(signal.aborted, true);
  assert.equal(hidden.form.props["aria-busy"], false);
  assert.notEqual(hidden.form.key, typed);
  answer.resolve(Response.json({ authenticated: true }));
  await flush();
  assert.equal(render().heading, labels.title.login);
  assert.equal(onSignedIn.mock.callCount(), 0);
});

test("restoring a page replaces every typed password", async (t) => {
  const identity = ({ form, password }) => form.key + "/" + password.key;
  for (const [step, authenticated] of [
    ["login", false],
    ["register", false],
    ["forgot", false],
    ["changeEmail", true],
    ["close", true]
  ]) {
    const { hide, render, restore, send, labels } = mountAuth(t, authenticated);
    if (step !== "login") render().buttons.get(labels[step])();
    if (step === "forgot") await send({ email: input.email });
    const typed = identity(render());
    const hidden = identity(hide());
    assert.notEqual(hidden, typed, step);
    assert.notEqual(identity(restore()), hidden, step);
  }
});

test("a code pasted with spaces is accepted and sent without them", async (t) => {
  const { render, send, labels } = mountAuth(t);
  render().buttons.get(labels.register)();
  await send(input);
  const pattern = new RegExp(`^(?:${render().code.props.pattern})$`, "v");
  for (const code of ["01234567", "0123 4567", " 01 23 45 67 "])
    assert.match(code, pattern);
  for (const code of ["0123456", "012345678", "0123-456", "0123 456a"])
    assert.doesNotMatch(code, pattern);
  await send({ code: " 0123 4567" });
  assert.deepEqual(calls.at(-1).body, activation);
});

test("a new code is confirmed and focused without losing the new password", async (t) => {
  const { render, send, labels } = mountAuth(t);
  render().buttons.get(labels.forgot)();
  await send({ email: input.email });
  const before = render();
  assert.equal(before.username.props.autoComplete, "username");
  assert.equal(before.username.props.value, input.email);
  const focus = t.mock.fn();
  before.code.props.ref.current = { focus };
  const requestId = "b".repeat(64);
  globalThis.fetch = async () => Response.json({ requestId });
  before.resend();
  await flush();
  render();
  const after = render();
  assert.equal(after.form.key, before.form.key);
  assert.equal(after.password.key, before.password.key);
  assert.notEqual(after.code.key, before.code.key);
  assert.equal(after.notice, labels.resent);
  assert.equal(focus.mock.callCount(), 1);
});

test("a buyer who already has an account gets the same help as anyone else", async (t) => {
  const { render, send, labels } = mountAuth(t);
  for (const step of ["login", "forgot"]) {
    if (step === "login") render().buttons.get(labels.register)();
    await send(input);
    const { buttons, form } = render();
    assert.ok(JSON.stringify(form).includes(labels.noCode));
    const sent = calls.length;
    buttons.get(step === "login" ? labels.action.login : labels.title.forgot)();
    const next = render();
    assert.equal(next.heading, labels.title[step]);
    assert.equal(next.email.props.defaultValue, input.email);
    assert.equal(calls.length, sent);
    if (step === "login") next.buttons.get(labels.register)();
  }
});

test("only a sign-in made in this form reports its success", async (t) => {
  const { render, send, onSignedIn, labels } = mountAuth(t);
  render();
  window.dispatchEvent(
    Object.assign(new Event("storage"), {
      key: "customer-session-change",
      newValue: "login"
    })
  );
  assert.equal(render().heading, labels.title.settings);
  assert.equal(onSignedIn.mock.callCount(), 0);
  await render().buttons.get(labels.logout)();
  await send(input);
  assert.equal(onSignedIn.mock.callCount(), 1);
});

test("the password switch changes its label and does not claim a pressed state", () => {
  const { AccountAuthForm } = createLoader({
    "next-intl": {
      useLocale: () => "uk",
      useTranslations: () => Object.assign((key) => key, { has: () => true })
    }
  })(resolve(src, "componets/organisms/AccountAuth/AccountAuthForm.tsx"));
  const html = appRequire("react-dom/server").renderToStaticMarkup(
    appRequire("react").createElement(AccountAuthForm)
  );
  assert.match(html, /<button[^>]*>show<\/button>/);
  assert.doesNotMatch(html, /aria-pressed/);
});

test("unconfirmed global logout clears the form and warns about remaining sessions", async (t) => {
  const { render, labels } = mountAuth(t, true);
  globalThis.fetch = () =>
    Response.json({ error: "LOGOUT_UNCONFIRMED" }, { status: 503 });
  await render().buttons.get(labels.logoutAll)();
  const view = render();
  assert.equal(view.heading, labels.title.login);
  assert.ok(view.alert);
  assert.equal(view.alert, labels.errors.LOGOUT_UNCONFIRMED);
  assert.equal(view.status, undefined);
});

test("a remote session change invalidates all subscribers exactly once and leaves unrelated storage intact", () => {
  const { subscribeAccountChange } = load(
    resolve(src, "lib/accountChanges.ts")
  );
  const page = new EventTarget();
  const events = [];
  const stop = subscribeAccountChange((change) => events.push(change), page);
  const second = subscribeAccountChange((change) => events.push(change), page);
  const remote = (key, newValue = "logout") =>
    page.dispatchEvent(Object.assign(new Event("storage"), { key, newValue }));
  remote("cart");
  remote("customer-session-change", "hide");
  assert.deepEqual(events, []);
  remote("customer-session-change");
  assert.deepEqual(events, ["logout", "logout"]);
  stop();
  second();
});

test("the form uses a same-origin POST, rejects invalid submissions and ignores late responses", async () => {
  const { submitAuth } = load(
    resolve(src, "componets/organisms/AccountAuth/actions.ts")
  );
  const controller = new AbortController();
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, init };
    return Response.json(challenge);
  };
  const send = (body) => submitAuth("register", body, "uk", controller.signal);
  assert.deepEqual(await send({ ...input, password: "short" }), {
    error: "WEAK_PASSWORD"
  });
  assert.equal(request, undefined);
  assert.deepEqual(await send(input), challenge);
  assert.equal(request.url, "/api/account/auth/register");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.headers["x-customer-action"], "1");
  assert.equal(request.init.headers["x-customer-locale"], "uk");
  assert.deepEqual(JSON.parse(request.init.body), input);
  const late = send(input);
  controller.abort();
  assert.equal(await late, null);
});

test("write checks use the actual Host even when Next normalizes a loopback URL", () => {
  const { validAccountWrite } = load(resolve(src, "lib/accountApi.ts"));
  const origin = "http://127.0.0.1:38765";
  const valid = (source) =>
    validAccountWrite(
      new NextRequest(origin, {
        method: "POST",
        headers: {
          origin: source,
          host: "127.0.0.1:38765",
          "x-customer-action": "1",
          "content-type": "application/json"
        }
      })
    );
  assert.equal(valid(origin), true);
  assert.equal(valid("http://localhost:38765"), false);
  assert.equal(valid("http://127.0.0.1:38766"), false);
});
