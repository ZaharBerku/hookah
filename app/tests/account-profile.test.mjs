import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";
import { walk } from "./support/contact-form.mjs";
import { createHookRunner, deferred, flush } from "./support/hook-runner.mjs";
import { appRequire, createLoader } from "./support/load-tsx.mjs";

const origin = "https://shop.test";
const cookie = "__Host-customer=" + "B".repeat(43);
const digest = createHash("sha256").update("B".repeat(43)).digest("hex");
const photo = "a".repeat(32);
const first = {
  profile: {
    email: "first@example.test",
    name: "Олена",
    lastName: null,
    phoneE164: "+380671234567",
    defaultDelivery: null,
    avatarVersion: photo,
    profileRevision: 3,
    benefit: null
  },
  sessionVersion: "first-session"
};
const second = {
  profile: { ...first.profile, email: "second@example.test", name: "Марко" },
  sessionVersion: "second-session"
};
const environment = {
  CUSTOMER_ACCOUNT_ENABLED: "true",
  CUSTOMER_ACCOUNT_API_TOKEN: "dedicated",
  ORDER_PORTAL_ENABLED: "true",
  ORDER_PORTAL_API_TOKEN: "portal",
  STRAPI_URL: "http://127.0.0.1:1337"
};
const original = { ...process.env };
const realFetch = globalThis.fetch;

beforeEach(() => Object.assign(process.env, environment));
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(environment)) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

function openAccount(t, authenticated = true) {
  const runner = createHookRunner();
  const page = new EventTarget();
  const requests = [];
  globalThis.window = page;
  globalThis.fetch = (url, init) => {
    const answer = deferred();
    requests.push({
      url,
      init,
      body: init.body && JSON.parse(init.body),
      reply: async (body, status = 200) => {
        answer.resolve(Response.json(body, { status }));
        await flush();
      }
    });
    return answer.promise;
  };
  t.after(() => {
    runner.unmount();
    delete globalThis.window;
  });
  const loadModule = createLoader({ react: runner.react });
  const { useCustomer } = loadModule(resolve(src, "hooks/useCustomer.ts"));
  const changes = loadModule(resolve(src, "lib/accountChanges.ts"));
  const read = () => runner.render(() => useCustomer(authenticated));
  read();
  const events = [];
  changes.subscribeAccountChange((change) => events.push(change));
  return {
    read,
    changes: events,
    requests,
    notify: (change) => changes.notifyAccountChange(change),
    unmount: runner.unmount,
    count: (url) => requests.filter((request) => request.url === url).length,
    leave: () =>
      page.dispatchEvent(
        Object.assign(new Event("pagehide"), { persisted: true })
      ),
    restore: () =>
      page.dispatchEvent(
        Object.assign(new Event("pageshow"), { persisted: true })
      )
  };
}

test("logout during fetch: the answer of the first session never reaches the screen", async (t) => {
  const account = openAccount(t);
  assert.equal(account.read().status, "loading");
  account.notify("logout");
  assert.equal(account.read().status, "signedOut");
  assert.equal(account.requests[0].init.signal.aborted, true);
  await account.requests[0].reply(first);
  assert.deepEqual(account.read().status, "signedOut");
  assert.equal(account.read().profile, undefined);
});

test("an unconfirmed order profile save times out, aborts only its PATCH and can be retried", async (t) => {
  const { saveOrderDefaults } = load(resolve(src, "lib/customerDelivery.ts"));
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const intent = {
    owner: first.sessionVersion,
    revision: 3,
    patch: { name: "Alice", lastName: "Winter", phone: "+380 67 123 45 67" }
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let outcome;
  const pending = saveOrderDefaults(intent, account.read()).then((answer) => {
    outcome = answer;
  });
  const request = account.requests[1];
  t.mock.timers.tick(11_999);
  assert.equal(request.init.signal.aborted, false);
  assert.equal(outcome, undefined);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(outcome, "failed");
  await pending;
  assert.equal(request.init.signal.aborted, true);
  assert.equal(account.read().status, "ready");
  const retry = saveOrderDefaults(intent, account.read());
  assert.equal(account.requests.length, 3);
  assert.equal(account.requests[2].init.signal.aborted, false);
  assert.deepEqual(account.requests[2].body, request.body);
  const stored = {
    ...first,
    profile: {
      ...first.profile,
      name: "Alice",
      lastName: "Winter",
      profileRevision: 4
    }
  };
  await account.requests[2].reply(stored);
  assert.equal(await retry, "saved");
  await request.reply({
    ...first,
    profile: { ...first.profile, name: "Late", profileRevision: 5 }
  });
  assert.equal(account.read().profile.name, "Alice");
});

test("logout still aborts a bounded post-order profile write before the timer", async (t) => {
  const { saveOrderDefaults } = load(resolve(src, "lib/customerDelivery.ts"));
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const pending = saveOrderDefaults(
    {
      owner: first.sessionVersion,
      revision: 3,
      patch: { name: "Alice", lastName: "Winter", phone: "+380 67 123 45 67" }
    },
    account.read()
  );
  account.notify("logout");
  assert.equal(account.requests[1].init.signal.aborted, true);
  await account.requests[1].reply(first);
  assert.equal(await pending, null);
  assert.equal(account.read().status, "signedOut");
});

test("another buyer signing in hides the first profile at once and ignores its late answers", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  assert.equal(account.read().profile.email, "first@example.test");
  const late = account.read().save(3, { name: "Ірина" });
  account.notify("login");
  assert.equal(account.read().status, "loading");
  assert.equal(account.read().profile, undefined);
  await account.requests.at(-1).reply(second);
  await account.requests[1].reply(first);
  assert.equal(await late, null);
  assert.equal(account.read().profile.email, "second@example.test");
});

test("a page kept for the Back button drops private data before it is frozen and checks the session again", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const saving = account.read().save(3, { name: "Ірина" });
  account.leave();
  assert.equal(account.requests[1].init.signal.aborted, true);
  await account.requests[1].reply(first);
  assert.equal(await saving, null);
  assert.deepEqual(account.read().status, "loading");
  assert.equal(account.read().profile, undefined);
  account.restore();
  assert.equal(account.read().status, "loading");
  assert.equal(account.requests.length, 3);
  await account.requests[2].reply(first);
  assert.equal(account.read().profile.email, "first@example.test");
  account.restore();
  await account.requests[3].reply({ error: "SIGNED_OUT" }, 401);
  assert.equal(account.read().status, "signedOut");
  assert.equal(account.read().profile, undefined);
});

test("a restored page of the first buyer resets the forms before it shows the second one", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  account.restore();
  await account.requests[1].reply(second);
  assert.equal(account.read().status, "loading");
  assert.deepEqual(account.changes, ["refresh", "login"]);
  await account.requests[2].reply(second);
  assert.equal(account.read().profile.email, "second@example.test");
});

test("a guest keeps the sign-in form while the session is checked behind it", async (t) => {
  const account = openAccount(t, false);
  for (const attempt of [0, 1]) {
    assert.equal(account.read().status, "signedOut");
    await account.requests[attempt].reply({ error: "SIGNED_OUT" }, 401);
    assert.equal(account.read().status, "signedOut");
    if (!attempt) account.restore();
  }
  assert.deepEqual(account.changes, ["refresh"]);
  account.restore();
  await account.requests[2].reply(first);
  assert.deepEqual(account.changes, ["refresh", "refresh", "login"]);
  await account.requests[3].reply(first);
  assert.equal(account.read().status, "ready");
});

test("an unavailable store shows an error that a retry clears, and an expired session opens the sign-in form", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply({ error: "UNAVAILABLE" }, 503);
  assert.equal(account.read().status, "error");
  account.read().retry();
  assert.equal(account.read().status, "loading");
  await account.requests[1].reply(first);
  assert.equal(account.read().status, "ready");
  const saving = account.read().save(3, { name: "Ірина" });
  await account.requests[2].reply({ error: "SIGNED_OUT" }, 401);
  assert.equal(await saving, null);
  assert.equal(account.read().status, "signedOut");
  assert.equal(account.read().expired, true);
  assert.deepEqual(account.changes, ["logout"]);
});

test("only a session that ended by itself is explained, not a sign-out", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  account.notify("logout");
  assert.equal(account.read().status, "signedOut");
  assert.ok(!account.read().expired);
});

test("stale profile: the refused save returns the newer profile and keeps the page open", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const saving = account.read().save(3, { name: "Ірина" });
  assert.equal(account.requests[1].init.method, "PATCH");
  assert.deepEqual(account.requests[1].body, {
    expectedRevision: 3,
    patch: { name: "Ірина" },
    sessionVersion: "first-session"
  });
  await account.requests[1].reply({ error: "STALE_PROFILE" }, 409);
  assert.equal(account.read().status, "ready");
  const newer = { ...first.profile, name: "Оксана", profileRevision: 4 };
  await account.requests[2].reply({ ...first, profile: newer });
  assert.deepEqual(await saving, { error: "STALE_PROFILE", profile: newer });
  assert.deepEqual(account.read().profile, newer);
});

test("a write prepared for another session is dropped and the new session is loaded", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const saving = account.read().save(3, { name: "Ірина" });
  await account.requests[1].reply({ error: "SESSION_CHANGED" }, 409);
  assert.equal(await saving, null);
  assert.equal(account.read().status, "loading");
  await account.requests[2].reply(second);
  await account.requests[3].reply(second);
  assert.equal(account.read().profile.email, "second@example.test");
});

test("changing the photo leaves the contacts alone and a stale photo is loaded again", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const upload = account.read().changePhoto(async () => "aGk=");
  await flush();
  assert.equal(account.requests[1].url, "/api/account/avatar");
  assert.deepEqual(account.requests[1].body, {
    expectedRevision: photo,
    image: "aGk=",
    sessionVersion: "first-session"
  });
  await account.requests[1].reply({ avatarVersion: "b".repeat(32) });
  await upload;
  assert.deepEqual(account.read().profile, {
    ...first.profile,
    avatarVersion: "b".repeat(32)
  });
  const removal = account.read().changePhoto();
  await flush();
  assert.equal(account.requests[2].init.method, "DELETE");
  await account.requests[2].reply({ error: "STALE_AVATAR" }, 409);
  await account.requests[3].reply({
    ...first,
    profile: { ...first.profile, avatarVersion: null }
  });
  assert.deepEqual(await removal, { error: "STALE_AVATAR" });
  assert.equal(account.read().profile.avatarVersion, null);
});

test("answers that arrive after the page was hidden or closed change nothing and sign nobody out", async (t) => {
  for (const end of ["leave", "unmount"]) {
    const account = openAccount(t);
    await account.requests[0].reply(first);
    const saving = account.read().save(3, { name: "Ірина" });
    const removal = account.read().changePhoto();
    await flush();
    account[end]();
    const changes = [...account.changes];
    for (const { init, reply } of account.requests.slice(1)) {
      assert.equal(init.signal.aborted, true, end);
      await reply({ error: "SIGNED_OUT" }, 401);
    }
    assert.deepEqual([await saving, await removal], [null, null]);
    assert.deepEqual(account.changes, changes, end);
    assert.equal(account.requests.length, 3);
  }
});

test("the first answer is dropped when the page is hidden before it arrives", async (t) => {
  const account = openAccount(t);
  account.leave();
  await account.requests[0].reply(first);
  assert.equal(account.read().status, "loading");
  assert.equal(account.read().profile, undefined);
  account.restore();
  await account.requests[1].reply(first);
  assert.equal(account.read().status, "ready");
});

const uploaded = "b".repeat(32);

test("contacts and the photo saved at the same time never bring an older version of each other back", async (t) => {
  const contacts = { ...first.profile, name: "Ірина", profileRevision: 4 };
  for (const [prepare, avatarVersion] of [
    [undefined, null],
    [async () => "aGk=", uploaded]
  ])
    for (const photoFirst of [true, false])
      for (const photoCommitted of [true, false]) {
        const account = openAccount(t);
        await account.requests[0].reply(first);
        const saving = account.read().save(3, { name: "Ірина" });
        const changing = account.read().changePhoto(prepare);
        await flush();
        const [, patch, picture] = account.requests;
        const latest = { ...contacts, avatarVersion };
        const answers = [
          () => picture.reply({ avatarVersion }),
          () =>
            patch.reply({
              ...first,
              profile: photoCommitted ? latest : contacts
            })
        ];
        for (const answer of photoFirst ? answers : answers.reverse())
          await answer();
        await account.requests[3]?.reply({ ...first, profile: latest });
        assert.equal(account.requests.length, photoCommitted ? 3 : 4);
        const { profile, written } = await saving;
        assert.deepEqual(written, photoCommitted ? latest : contacts);
        assert.deepEqual(profile, photoFirst ? latest : written);
        assert.deepEqual(await changing, { avatarVersion });
        assert.deepEqual(account.read().profile, latest);
      }
});

test("a contact save answered after a newer read returns both what it wrote and what is stored now", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const saving = account.read().save(3, { name: "Ірина" });
  const removal = account.read().changePhoto();
  await flush();
  await account.requests[2].reply({ error: "STALE_AVATAR" }, 409);
  const newer = {
    ...first.profile,
    name: "Оксана",
    avatarVersion: null,
    profileRevision: 5
  };
  await account.requests[3].reply({ ...first, profile: newer });
  assert.deepEqual(await removal, { error: "STALE_AVATAR" });
  const written = { ...first.profile, name: "Ірина", profileRevision: 4 };
  await account.requests[1].reply({ ...first, profile: written });
  await account.requests[4]?.reply({ ...first, profile: newer });
  assert.deepEqual(await saving, { ...first, profile: newer, written });
  assert.deepEqual(account.read().profile, newer);
});

test("a read that overlaps another change is repeated until nothing contradicts it", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const saving = account.read().save(3, { name: "Ірина" });
  const removal = account.read().changePhoto();
  await flush();
  await account.requests[1].reply({ error: "STALE_PROFILE" }, 409);
  await account.requests[2].reply({ avatarVersion: null });
  const newer = { ...first.profile, name: "Оксана", profileRevision: 4 };
  await account.requests[3].reply({ ...first, profile: newer });
  const latest = { ...newer, avatarVersion: null };
  await account.requests[4]?.reply({ ...first, profile: latest });
  assert.deepEqual(await saving, { error: "STALE_PROFILE", profile: latest });
  assert.deepEqual(await removal, { avatarVersion: null });
  assert.deepEqual(account.read().profile, latest);
});

const routes = {
  profile: resolve(src, "app/api/account/profile/route.ts"),
  avatar: resolve(src, "app/api/account/avatar/route.ts")
};
const profileWrite = {
  sessionVersion: "first-session",
  expectedRevision: 3,
  patch: { name: "Ірина" }
};
const avatarWrite = {
  sessionVersion: "first-session",
  expectedRevision: null,
  image: "aGk="
};

function cms(answer, status = 200) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), init });
    if (answer instanceof Error) throw answer;
    return Response.json(answer, { status });
  };
  return calls;
}

async function ask(name, method, { data, headers, query = "" } = {}) {
  const response = await load(routes[name])[method](
    new NextRequest(`${origin}/api/account/${name}${query}`, {
      method,
      headers: {
        cookie,
        "x-real-ip": "192.0.2.10",
        ...(data !== undefined && {
          origin,
          "content-type": "application/json",
          "x-customer-action": "1"
        }),
        ...headers
      },
      ...(data !== undefined && {
        body: typeof data === "string" ? data : JSON.stringify(data)
      })
    })
  );
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.has("set-cookie"), false);
  return response;
}

const failure = async (response) => [
  response.status,
  (await response.json()).error
];

test("profile and photo requests carry only the session digest and never a customer from the browser", async () => {
  const saved = { ...first, internal: "hidden" };
  for (const [name, method, options, operation, input, answer] of [
    ["profile", "GET", {}, "profile/read", {}, saved],
    [
      "profile",
      "PATCH",
      { data: profileWrite },
      "profile/update",
      profileWrite,
      saved
    ],
    [
      "avatar",
      "PUT",
      { data: avatarWrite },
      "avatar/put",
      avatarWrite,
      { avatarVersion: photo }
    ],
    [
      "avatar",
      "DELETE",
      { data: { sessionVersion: "first-session", expectedRevision: photo } },
      "avatar/remove",
      { sessionVersion: "first-session", expectedRevision: photo },
      { avatarVersion: null }
    ]
  ]) {
    const calls = cms(answer);
    const response = await ask(name, method, options);
    assert.equal(response.status, 200, operation);
    const visible = { ...answer };
    delete visible.internal;
    assert.deepEqual(await response.json(), visible);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "http://127.0.0.1:1337/api/customer/" + operation
    );
    assert.deepEqual(calls[0].body, {
      ip: "192.0.2.10",
      locale: "uk",
      sessionDigest: digest,
      input
    });
    assert.equal(calls[0].init.headers.Authorization, "Bearer dedicated");
    assert.equal(calls[0].init.cache, "no-store");
  }
});

test("guests, a disabled feature, foreign fields and other sites stop before the store is asked", async () => {
  const calls = cms(first);
  const guest = { cookie: "" };
  const foreign = { "sec-fetch-site": "cross-site" };
  const requests = [
    ["profile", "GET", {}, {}],
    ["profile", "PATCH", { data: profileWrite }, { origin: "https://a.test" }],
    ["avatar", "GET", { query: "?v=" + photo }, {}],
    ["avatar", "PUT", { data: avatarWrite }, { "x-customer-action": "" }],
    [
      "avatar",
      "DELETE",
      { data: { sessionVersion: "s", expectedRevision: photo } },
      { "content-type": "text/plain" }
    ]
  ];
  for (const [name, method, options, forged] of requests) {
    const send = (headers) => ask(name, method, { ...options, headers });
    assert.deepEqual(await failure(await send(guest)), [401, "SIGNED_OUT"]);
    assert.deepEqual(await failure(await send(foreign)), [403, "FORBIDDEN"]);
    if (method !== "GET")
      assert.deepEqual(await failure(await send(forged)), [403, "FORBIDDEN"]);
  }
  for (const [name, method, data] of [
    ["profile", "PATCH", { ...profileWrite, customerId: "other" }],
    ["profile", "PATCH", { ...profileWrite, email: "other@example.test" }],
    ["profile", "PATCH", { expectedRevision: 3, patch: {} }],
    ["profile", "PATCH", "{"],
    ["avatar", "PUT", { ...avatarWrite, customerId: "other" }],
    ["avatar", "DELETE", avatarWrite]
  ])
    assert.deepEqual(await failure(await ask(name, method, { data })), [
      400,
      "INVALID_INPUT"
    ]);
  assert.deepEqual(
    await failure(
      await ask("avatar", "PUT", {
        data: { ...avatarWrite, image: "a".repeat(256 * 1024) }
      })
    ),
    [413, "INVALID_INPUT"]
  );
  assert.deepEqual(
    await failure(await ask("profile", "GET", { query: "?customerId=1" })),
    [400, "INVALID_INPUT"]
  );
  assert.deepEqual(
    await failure(await ask("avatar", "GET", { query: "?v=../1" })),
    [400, "INVALID_INPUT"]
  );
  process.env.CUSTOMER_ACCOUNT_ENABLED = "false";
  for (const [name, method, options] of requests)
    assert.deepEqual(await failure(await ask(name, method, options)), [
      404,
      "UNAVAILABLE"
    ]);
  assert.equal(calls.length, 0);
});

test("the photo comes back as an uncached private image of the current session", async () => {
  const image = Buffer.from("RIFF0000WEBPprivate");
  const calls = cms({ image: image.toString("base64") });
  const response = await ask("avatar", "GET", { query: "?v=" + photo });
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0].body.input, { version: photo });
  assert.equal(calls[0].body.sessionDigest, digest);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    response.headers.get("cross-origin-resource-policy"),
    "same-origin"
  );
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), image);
});

test("only known refusals reach the browser", async () => {
  const send = {
    profile: () => ask("profile", "PATCH", { data: profileWrite }),
    avatar: () => ask("avatar", "PUT", { data: avatarWrite }),
    photo: () => ask("avatar", "GET", { query: "?v=" + photo })
  };
  for (const [name, status, error] of [
    ["profile", 409, "STALE_PROFILE"],
    ["profile", 409, "SESSION_CHANGED"],
    ["profile", 400, "INVALID_PHONE"],
    ["profile", 401, "SIGNED_OUT"],
    ["avatar", 409, "STALE_AVATAR"],
    ["avatar", 400, "INVALID_IMAGE"],
    ["avatar", 429, "RATE_LIMITED"],
    ["photo", 404, "NO_AVATAR"]
  ]) {
    cms({ error, detail: "secret" }, status);
    const response = await send[name]();
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
  }
  for (const [answer, status] of [
    [{ error: "secret" }, 400],
    [{ profile: null }, 200],
    [{ avatarVersion: 7 }, 200],
    [new Error("secret"), 200]
  ])
    for (const request of Object.values(send)) {
      cms(answer, status);
      assert.deepEqual(await failure(await request()), [503, "UNAVAILABLE"]);
    }
});

test("signing in returns only to a page of this store in the current language", () => {
  const { localReturnPath } = load(resolve(src, "lib/accountReturn.ts"));
  for (const [value, expected] of [
    ["/uk/cart/checkout", "/cart/checkout"],
    ["/ru/cart?from=account#total", "/cart?from=account#total"],
    ["/hookah", "/hookah"],
    ["/uk", "/"],
    ["/uk/hookah?filter[brand]=x", "/hookah?filter%5Bbrand%5D=x"]
  ])
    assert.equal(localReturnPath(value), expected, value);
  for (const value of [
    undefined,
    "",
    ["/uk/cart", "/uk"],
    "cart",
    "https://evil.test/uk",
    "//evil.test",
    "//",
    "///",
    "//[",
    "//store.invalid/cart",
    "/uk/%E0%A4%A",
    "/%",
    "/\\evil.test",
    "/\t/evil.test",
    "/uk//evil.test",
    "/uk/..//evil.test",
    "/uk/%2e%2e//evil.test",
    "/uk\\evil.test",
    "/uk/ cart",
    "javascript:alert(1)",
    "/api/account/profile",
    "/uk/../api/account/profile",
    "/uk/account",
    "/account/profile?returnTo=/uk",
    "/" + "a".repeat(2000)
  ])
    assert.equal(localReturnPath(value), undefined, String(value).slice(0, 40));
});

test("an edit moves to a newer profile without losing the buyer's changes", () => {
  const {
    changedFields,
    finishEdit,
    rebaseEdit,
    startEdit,
    toDraft,
    unsavedFields
  } = load(resolve(src, "lib/profileDraft.ts"));
  const base = toDraft(first.profile);
  assert.deepEqual(base, {
    name: "Олена",
    lastName: "",
    phone: "+380 67 123 45 67"
  });
  assert.equal(toDraft({ ...first.profile, phoneE164: null }).phone, "");
  assert.deepEqual(changedFields(base, base), {});
  assert.deepEqual(changedFields(base, { ...base, phone: "0671234567" }), {});
  const draft = { ...base, name: "Ірина", phone: "" };
  assert.deepEqual(changedFields(base, draft), { name: "Ірина", phone: "" });

  const edit = { ...startEdit(first.profile), draft };
  assert.deepEqual(rebaseEdit(edit, first.profile), edit);
  const newer = {
    ...first.profile,
    name: "Оксана",
    lastName: "Мельник",
    profileRevision: 5
  };
  assert.deepEqual(rebaseEdit(edit, newer), {
    base: newer,
    draft: { name: "Ірина", lastName: "Мельник", phone: "" },
    contested: ["name", "lastName"]
  });

  const written = { ...first.profile, name: "Ірина", profileRevision: 4 };
  const sent = { name: "Ірина", phone: "" };
  const typing = { ...edit, sent, draft: { ...draft, phone: "050" } };
  assert.deepEqual(finishEdit(typing, { written, profile: written }), {
    base: written,
    draft: { ...base, name: "Ірина", phone: "050" },
    contested: []
  });
  assert.deepEqual(finishEdit(typing, { written, profile: newer }), {
    base: newer,
    draft: { name: "Ірина", lastName: "Мельник", phone: "050" },
    contested: ["name", "lastName"]
  });

  const typedBack = { ...edit, sent, draft: base };
  assert.deepEqual(unsavedFields(edit), { name: "Ірина", phone: "" });
  assert.deepEqual(unsavedFields(typedBack), {
    name: base.name,
    phone: base.phone
  });
  assert.deepEqual(rebaseEdit(typedBack, first.profile), typedBack);
  assert.deepEqual(rebaseEdit(typedBack, newer), {
    base: newer,
    draft: { name: base.name, lastName: "Мельник", phone: base.phone },
    contested: ["name", "lastName"]
  });
});

test("spaces that the store drops are not a change", () => {
  const { changedFields, isStored } = load(resolve(src, "lib/profileDraft.ts"));
  const stored = { name: "Анна Марія", lastName: "", phone: "" };
  const spaced = { name: " Анна  Марія ", lastName: " ", phone: "\u00a0" };
  assert.deepEqual(changedFields(stored, spaced), {});
  assert.ok(isStored(stored, spaced));
  assert.deepEqual(changedFields(stored, { ...spaced, name: "Анна" }), {
    name: "Анна"
  });
});

const chunk = (type, data = "") => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([size, Buffer.from(type + data + "crc!", "latin1")]);
};
const png = (...chunks) =>
  Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ...chunks]);
const riff = (type, data) => {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  const padding = Buffer.alloc(data.length % 2);
  return Buffer.concat([Buffer.from(type), size, Buffer.from(data), padding]);
};
const webp = (...chunks) =>
  riff("RIFF", Buffer.concat([Buffer.from("WEBP"), ...chunks]));
const jpeg = Buffer.from("ffd8ffe000104a464946", "hex");
const file = (data, type = "image/jpeg") => new File([data], "photo", { type });

function photoTools(t, { sizes, broken = false, hold }) {
  const drawn = [];
  const attempts = [];
  const revoked = [];
  const native = globalThis.FileReader;
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        fillRect() {},
        drawImage: (...args) => drawn.push(args.slice(1))
      }),
      toBlob: async (done, type, quality) => {
        attempts.push([type, quality]);
        await hold;
        done(new Blob([new Uint8Array(sizes[attempts.length - 1])], { type }));
      }
    })
  };
  globalThis.Image = class {
    naturalWidth = 4000;
    naturalHeight = 3000;
    decode = async () => {
      if (broken) throw new Error("not an image");
    };
  };
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      const data = Buffer.from(await blob.arrayBuffer()).toString("base64");
      this.result = `data:${blob.type};base64,${data}`;
      this.onload();
    }
  };
  t.mock.method(URL, "createObjectURL", () => "blob:photo");
  t.mock.method(URL, "revokeObjectURL", (url) => revoked.push(url));
  t.after(() => {
    delete globalThis.document;
    delete globalThis.Image;
    globalThis.FileReader = native;
  });
  const { compressPhoto } = load(resolve(src, "lib/photo.ts"));
  return { attempts, compressPhoto, drawn, revoked };
}

test("a photo is cropped and compressed on the device before it is sent", async (t) => {
  const limit = 160 * 1024;
  const tools = photoTools(t, { sizes: [limit + 1, limit] });
  const source = Buffer.alloc(5 * 1024 * 1024);
  png(chunk("IHDR"), chunk("IDAT")).copy(source);
  const image = await tools.compressPhoto(file(source, "image/png"));
  assert.equal(Buffer.from(image, "base64").length, limit);
  assert.equal(tools.attempts.length, 2);
  assert.ok(tools.attempts[0][1] > tools.attempts[1][1]);
  assert.deepEqual(tools.drawn[0].slice(0, 4), [500, 0, 3000, 3000]);
  assert.deepEqual(tools.revoked, ["blob:photo"]);
});

test("a wrong, oversized or damaged photo never leaves the device", async (t) => {
  const tools = photoTools(t, { sizes: [1], broken: true });
  for (const [source, message] of [
    [file("<svg/>", "image/svg+xml"), "INVALID_IMAGE"],
    [file("GIF89a", "image/gif"), "INVALID_IMAGE"],
    [file(Buffer.alloc(5 * 1024 * 1024 + 1)), "IMAGE_TOO_LARGE"],
    [file(jpeg), "INVALID_IMAGE"]
  ])
    await assert.rejects(tools.compressPhoto(source), { message });
  assert.equal(tools.attempts.length, 0);
});

test("an animated photo is refused before the canvas flattens it, and a still one with the same words is not", async (t) => {
  const tools = photoTools(t, { sizes: Array(9).fill(1) });
  const header = chunk("IHDR", "\0".repeat(13));
  const control = chunk("acTL", "\0".repeat(8));
  const flags = (value) =>
    riff("VP8X", Buffer.concat([Buffer.from([value]), Buffer.alloc(9)]));
  const frame = riff("VP8 ", "still");
  const animation = riff("ANIM", Buffer.alloc(6));
  for (const [data, type] of [
    [png(header, control, chunk("IDAT")), "image/png"],
    [png(header, chunk("tEXt", "odd"), control, chunk("IDAT")), "image/png"],
    [png(header, control, chunk("IDAT")), "image/jpeg"],
    [webp(flags(2), animation, riff("ANMF", frame)), "image/webp"],
    [webp(flags(0), animation, riff("ANMF", frame)), "image/webp"],
    [webp(flags(2), riff("ICCP", "odd"), frame), "image/png"],
    [Buffer.from("GIF89a"), "image/png"],
    [png(header, chunk("tEXt", "cut")).subarray(0, -9), "image/png"]
  ])
    await assert.rejects(tools.compressPhoto(file(data, type)), {
      message: "INVALID_IMAGE"
    });
  assert.equal(tools.drawn.length, 0);
  const still = [
    [png(header, chunk("tEXt", "Comment\0acTL"), chunk("IDAT")), "image/png"],
    [png(header, chunk("IDAT", "acTL"), control), "image/png"],
    [webp(flags(8), frame, riff("EXIF", "ANMF ANIM")), "image/webp"],
    [webp(frame), "image/webp"],
    [jpeg, "image/jpeg"]
  ];
  for (const [data, type] of still)
    assert.ok(await tools.compressPhoto(file(data, type)));
  assert.equal(tools.drawn.length, still.length);
});

const messages = appRequire("./messages/uk.json");
const translate = (namespace) =>
  appRequire("next-intl").createTranslator({
    locale: "uk",
    messages,
    namespace
  });

function mountPart(t, name, customer) {
  const runner = createHookRunner();
  const part = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: translate },
    "@/componets/atoms": {
      Button: "button",
      Field: "input",
      FieldFormat: "masked-input"
    },
    "@/componets/molecules": { CustomerAvatar: "img" },
    "@/utils/navigation": { Link: "a" }
  })(resolve(src, `componets/organisms/AccountProfile/${name}.tsx`))[name];
  return () => {
    const view = { fields: {}, buttons: new Map() };
    const props = typeof customer === "function" ? customer() : { ...customer };
    walk(
      runner.render(() => part({ customer: props })),
      (node) => {
        const { props, type } = node;
        if (type === "input") view.fields[props.name] = props;
        if (type === "button") view.buttons.set(props.children, props);
        if (type === "form") view.form = node;
        if (type === "img") view.avatar = props.profile.avatarVersion;
        if (props?.role) view[props.role] = props.children;
      }
    );
    return view;
  };
}

test("a photo prepared for one session is never sent for the next one", async (t) => {
  const labels = messages.Account;
  for (const end of ["login", "refresh", "leave", "unmount"]) {
    const ready = deferred();
    photoTools(t, { sizes: [8], hold: ready.promise });
    const account = openAccount(t);
    await account.requests[0].reply(first);
    const render = mountPart(t, "ProfilePhoto", () => ({
      ...first,
      ...account.read()
    }));
    choosePhoto(render);
    await flush();
    await flush();
    assert.equal(render().status, labels.photo.pending);
    if (end === "leave" || end === "unmount") account[end]();
    else account.notify(end);
    if (end === "leave") account.restore();
    if (end !== "unmount") await account.requests.at(-1).reply(second);
    if (end !== "unmount" && end !== "login")
      await account.requests.at(-1).reply(second);
    ready.resolve();
    for (let turn = 0; turn < 5; turn++) await flush();
    assert.equal(account.count("/api/account/avatar"), 0, end);
    const view = render();
    assert.deepEqual([view.status, view.alert], [undefined, undefined], end);
  }
});

test("a photo that cannot be prepared or sent is explained", async (t) => {
  const { errors, photo: labels } = messages.Account;
  const answers = [
    { error: "INVALID_IMAGE" },
    { error: "canvas is broken" },
    { avatarVersion: photo }
  ];
  const render = mountPart(t, "ProfilePhoto", {
    profile: first.profile,
    changePhoto: async () => answers.shift()
  });
  const choose = async () => {
    choosePhoto(render);
    await flush();
    return render();
  };
  assert.equal((await choose()).alert, errors.INVALID_IMAGE);
  assert.equal((await choose()).alert, errors.UNAVAILABLE);
  const saved = await choose();
  assert.deepEqual([saved.status, saved.alert], [labels.saved, undefined]);
});

const labels = messages.Account;
test("photo removal restores keyboard focus only when the buyer stayed on the control", async (t) => {
  const remove = {};
  globalThis.document = { body: {}, activeElement: remove };
  t.after(() => delete globalThis.document);
  for (const outcome of [{ avatarVersion: null }, { error: "STALE_AVATAR" }]) {
    for (const moved of [true, false]) {
      const reply = deferred();
      const view = mountPart(t, "ProfilePhoto", {
        ...first,
        changePhoto: () => reply.promise
      })();
      const field = {};
      const choose = { focus: () => (document.activeElement = choose) };
      view.buttons.get(labels.photo.change).ref.current = choose;
      document.activeElement = remove;
      const pending = view.buttons
        .get(labels.photo.remove)
        .onClick({ currentTarget: remove });
      if (moved) document.activeElement = field;
      reply.resolve(outcome);
      await pending;
      assert.equal(document.activeElement, moved ? field : choose);
    }
  }
});

const until = async (ready) => {
  for (let turn = 0; !ready() && turn < 50; turn++) await flush();
  assert.ok(ready());
};
const choosePhoto = (render) =>
  render().fields.undefined.onChange({
    target: { files: [file(jpeg)], value: "photo" }
  });

async function editProfile(t) {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const customer = () => ({ ...first, ...account.read() });
  const render = mountPart(t, "ProfileForm", customer);
  return {
    account,
    render,
    renderPhoto: mountPart(t, "ProfilePhoto", customer),
    saves: () =>
      account.requests
        .filter(({ init }) => init.method === "PATCH")
        .map(({ body }) => [body.expectedRevision, body.patch]),
    type: (name, value) =>
      render().fields[name].onChange({
        target: { value },
        currentTarget: { value }
      }),
    submit: async () => {
      render().form.props.onSubmit({ preventDefault() {} });
      await flush();
      return render();
    },
    save: async (profile) => {
      await account.requests.at(-1).reply({ ...first, profile });
      return render();
    },
    refuse: async (error, profile) => {
      await account.requests.at(-1).reply({ error }, profile ? 409 : 400);
      if (profile) await account.requests.at(-1).reply({ ...first, profile });
      return render();
    }
  };
}

const shows = ({ form }, stored) =>
  JSON.stringify(form).includes(
    messages.Account.profile.savedValue.replace("{value}", stored)
  );

async function overlapPhoto(t, removing) {
  photoTools(t, { sizes: [8] });
  const page = await editProfile(t);
  const { account, renderPhoto, submit, type } = page;
  type("name", "Ірина");
  if (removing) renderPhoto().buttons.get(labels.photo.remove).onClick();
  else choosePhoto(renderPhoto);
  await until(() => account.requests.length === 2);
  await submit();
  const [, change, save] = account.requests;
  await save.reply({ error: "STALE_PROFILE" }, 409);
  return { ...page, change, read: account.requests[3] };
}

test("a photo answered after a newer read never comes back over the photo that is stored now", async (t) => {
  const { remove } = labels.photo;
  for (const [removing, stored] of [
    [false, null],
    [true, uploaded]
  ]) {
    const { account, change, read, renderPhoto } = await overlapPhoto(
      t,
      removing
    );
    const newer = {
      ...first.profile,
      name: "Оксана",
      avatarVersion: stored,
      profileRevision: 5
    };
    await read.reply({ ...first, profile: newer });
    const written = removing ? null : "c".repeat(32);
    await change.reply({ avatarVersion: written });
    await account.requests[4]?.reply({ ...first, profile: newer });
    const view = renderPhoto();
    assert.equal(view.avatar, stored);
    assert.equal(view.buttons.has(remove), stored !== null);
    assert.equal(view.status, undefined);
    assert.equal(view.alert, labels.errors.STALE_AVATAR);
  }
});

test("a photo saved after an overlapping read is shown and confirmed once a new read finds it", async (t) => {
  for (const removing of [false, true]) {
    const { account, change, read, renderPhoto } = await overlapPhoto(
      t,
      removing
    );
    const newer = { ...first.profile, name: "Оксана", profileRevision: 5 };
    await read.reply({ ...first, profile: newer });
    const avatarVersion = removing ? null : uploaded;
    await change.reply({ avatarVersion });
    assert.equal(renderPhoto().status, labels.photo.pending);
    await account.requests[4]?.reply({
      ...first,
      profile: { ...newer, avatarVersion }
    });
    const view = renderPhoto();
    assert.equal(view.avatar, avatarVersion);
    assert.equal(
      view.status,
      removing ? labels.photo.removed : labels.photo.saved
    );
    assert.equal(view.alert, undefined);
  }
});

test("a photo that cannot be read back is neither confirmed nor called unsaved", async (t) => {
  const { account, change, read, renderPhoto } = await overlapPhoto(t, false);
  await read.reply({ ...first, profile: { ...first.profile, name: "Оксана" } });
  await change.reply({ avatarVersion: uploaded });
  await account.requests[4]?.reply({ error: "UNAVAILABLE" }, 503);
  const view = renderPhoto();
  assert.equal(view.status, undefined);
  assert.ok(labels.errors.UNCONFIRMED);
  assert.equal(view.alert, labels.errors.UNCONFIRMED);
});

const isUnknown = (view) => {
  assert.equal(view.avatar, null);
  assert.equal(view.buttons.has(labels.photo.remove), false);
  assert.equal(view.status, undefined);
  assert.equal(view.alert, labels.errors.UNCONFIRMED);
};

/** Two answers contradict each other about the photo, and the read that should settle it fails. */
async function losePhoto(t, removing) {
  photoTools(t, { sizes: [8] });
  const page = await editProfile(t);
  const { account, render, renderPhoto, submit, type } = page;
  type("name", "Ірина");
  await submit();
  if (removing) renderPhoto().buttons.get(labels.photo.remove).onClick();
  else choosePhoto(renderPhoto);
  await until(() => account.requests.length === 3);
  const [, save, change] = account.requests;
  const contacts = { ...first.profile, name: "Ірина", profileRevision: 4 };
  if (removing) {
    await change.reply({ error: "STALE_AVATAR" }, 409);
    await save.reply({ ...first, profile: contacts });
    await account.requests[3].reply({
      ...first,
      profile: { ...contacts, avatarVersion: null }
    });
  } else {
    await save.reply({ error: "STALE_PROFILE" }, 409);
    await change.reply({ avatarVersion: uploaded });
    assert.equal(renderPhoto().status, labels.photo.saved);
    await account.requests[3].reply({ ...first, profile: contacts });
    assert.equal(renderPhoto().status, labels.photo.checking);
  }
  assert.equal(account.requests.length, 5);
  await account.requests[4].reply({ error: "UNAVAILABLE" }, 503);
  assert.equal(account.requests.length, 5);
  isUnknown(renderPhoto());
  assert.equal(render().status, labels.profile.saved);
  return { ...page, contacts };
}

test("a photo that two answers disagree about is unknown after a failed read, whichever action asked for it", async (t) => {
  for (const removing of [true, false]) {
    const { account, contacts, render, renderPhoto, submit, type, saves } =
      await losePhoto(t, removing);
    type("lastName", "Чернетка");
    renderPhoto().buttons.get(labels.retry).onClick();
    assert.equal(renderPhoto().status, labels.photo.checking);
    assert.equal(renderPhoto().alert, undefined);
    await account.requests.at(-1).reply({ error: "UNAVAILABLE" }, 503);
    isUnknown(renderPhoto());
    renderPhoto().buttons.get(labels.retry).onClick();
    const avatarVersion = removing ? null : uploaded;
    const profile = { ...contacts, avatarVersion };
    await account.requests.at(-1).reply({ ...first, profile });
    const view = renderPhoto();
    assert.equal(view.avatar, avatarVersion);
    assert.equal(view.buttons.has(labels.retry), false);
    assert.deepEqual(
      [view.status, view.alert],
      removing
        ? [undefined, labels.errors.STALE_AVATAR]
        : [labels.photo.saved, undefined]
    );
    assert.equal(render().fields.lastName.value, "Чернетка");
    assert.deepEqual(
      account.requests.slice(5).map(({ init }) => init.method),
      ["GET", "GET"]
    );
    await submit();
    assert.deepEqual(saves()[1], [4, { lastName: "Чернетка" }]);
  }
});

test("a contact save that is answered after the failed read shows which photo is stored", async (t) => {
  for (const [removing, avatarVersion] of [
    [true, null],
    [false, uploaded],
    [false, "c".repeat(32)]
  ]) {
    const { account, contacts, renderPhoto, save, submit, type } =
      await losePhoto(t, removing);
    type("lastName", "Мельник");
    await submit();
    isUnknown(renderPhoto());
    const profile = { ...contacts, lastName: "Мельник", profileRevision: 5 };
    const saved = await save({ ...profile, avatarVersion });
    assert.equal(saved.status, labels.profile.saved);
    const view = renderPhoto();
    assert.equal(view.avatar, avatarVersion);
    assert.deepEqual(
      [view.status, view.alert],
      avatarVersion === uploaded
        ? [labels.photo.saved, undefined]
        : [undefined, labels.errors.STALE_AVATAR]
    );
    assert.equal(account.requests.length, 6);
  }
});

test("a refused photo change is not said to show the current photo until a read brings it", async (t) => {
  const { account, renderPhoto } = await editProfile(t);
  renderPhoto().buttons.get(labels.photo.remove).onClick();
  await flush();
  await account.requests[1].reply({ error: "STALE_AVATAR" }, 409);
  await account.requests[2].reply({ error: "UNAVAILABLE" }, 503);
  isUnknown(renderPhoto());
  renderPhoto().buttons.get(labels.retry).onClick();
  const profile = { ...first.profile, avatarVersion: uploaded };
  await account.requests[3].reply({ ...first, profile });
  const view = renderPhoto();
  assert.equal(view.avatar, uploaded);
  assert.equal(view.alert, labels.errors.STALE_AVATAR);
});

test("a late answer that repeats the shown photo does not settle an earlier disagreement", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const removal = account.read().changePhoto();
  await flush();
  await account.requests[1].reply({ error: "STALE_AVATAR" }, 409);
  const saving = account.read().save(3, { name: "Ірина" });
  await account.requests[2].reply({ error: "UNAVAILABLE" }, 503);
  assert.deepEqual(await removal, { error: "STALE_AVATAR" });
  assert.equal(account.read().photoCheck, "failed");
  const written = { ...first.profile, name: "Ірина", profileRevision: 4 };
  await account.requests[3].reply({ ...first, profile: written });
  assert.equal((await saving).written.name, "Ірина");
  assert.equal(account.read().photoCheck, undefined);

  const second = account.read().changePhoto();
  await flush();
  const late = account.read().save(4, { name: "Оксана" });
  await account.requests[4].reply({ error: "STALE_AVATAR" }, 409);
  await account.requests[6].reply({ error: "UNAVAILABLE" }, 503);
  assert.deepEqual(await second, { error: "STALE_AVATAR" });
  const newer = { ...written, name: "Оксана", profileRevision: 5 };
  await account.requests[5].reply({ ...first, profile: newer });
  assert.equal(account.read().photoCheck, "failed");
  const latest = { ...newer, avatarVersion: null };
  await account.requests[7].reply({ ...first, profile: latest });
  assert.deepEqual((await late).profile, latest);
  assert.equal(account.read().photoCheck, undefined);
  assert.equal(account.requests.length, 8);
});

test("refusals that arrive together share one read at a time, and each gets a read sent after it", async (t) => {
  for (const failing of [false, true]) {
    const account = openAccount(t);
    await account.requests[0].reply(first);
    const saving = account.read().save(3, { name: "Ірина" });
    const removal = account.read().changePhoto();
    await flush();
    await account.requests[1].reply({ error: "STALE_PROFILE" }, 409);
    await account.requests[2].reply({ error: "STALE_AVATAR" }, 409);
    assert.equal(account.requests.length, 4);
    const newer = {
      ...first.profile,
      name: "Оксана",
      avatarVersion: null,
      profileRevision: 4
    };
    const reply = (request) =>
      failing
        ? request.reply({ error: "UNAVAILABLE" }, 503)
        : request.reply({ ...first, profile: newer });
    await reply(account.requests[3]);
    assert.equal(account.requests.length, 5);
    await reply(account.requests[4]);
    assert.equal(account.requests.length, 5);
    assert.deepEqual(
      await saving,
      failing
        ? { error: "STALE_PROFILE" }
        : { error: "STALE_PROFILE", profile: newer }
    );
    assert.deepEqual(await removal, { error: "STALE_AVATAR" });
    assert.equal(account.read().photoCheck, failing ? "failed" : undefined);
  }
});

test("a refused save is compared with the newer contacts even when the photo stays unknown", async (t) => {
  const { change, read, account, render, renderPhoto } = await overlapPhoto(
    t,
    true
  );
  await change.reply({ avatarVersion: null });
  const newer = { ...first.profile, name: "Оксана", profileRevision: 5 };
  await read.reply({ ...first, profile: newer });
  await account.requests[4].reply({ error: "UNAVAILABLE" }, 503);
  isUnknown(renderPhoto());
  const view = render();
  assert.equal(view.alert, labels.profile.stale);
  assert.equal(view.fields.name.value, "Ірина");
  assert.ok(shows(view, "Оксана"));
});

test("a failed photo change is not blamed once another answer shows a different photo", async (t) => {
  const { account, renderPhoto, submit, type } = await editProfile(t);
  renderPhoto().buttons.get(labels.photo.remove).onClick();
  await flush();
  await account.requests[1].reply({ error: "UNAVAILABLE" }, 503);
  assert.equal(renderPhoto().alert, labels.errors.UNAVAILABLE);
  type("name", "Ірина");
  await submit();
  const written = {
    ...first.profile,
    name: "Ірина",
    avatarVersion: null,
    profileRevision: 4
  };
  await account.requests[2].reply({ ...first, profile: written });
  const view = renderPhoto();
  assert.deepEqual(
    [view.avatar, view.status, view.alert],
    [null, undefined, undefined]
  );
});

async function overlapContacts(t) {
  const page = await editProfile(t);
  const { account, renderPhoto, submit, type } = page;
  type("name", "Ірина");
  await submit();
  renderPhoto().buttons.get(labels.photo.remove).onClick();
  await flush();
  const [, change, removal] = account.requests;
  await removal.reply({ error: "STALE_AVATAR" }, 409);
  return { ...page, change, read: account.requests[3] };
}

test("a contact save that another device replaced keeps the buyer's text next to the stored one", async (t) => {
  const { change, read, render, account, submit, saves, type } =
    await overlapContacts(t);
  const newer = {
    ...first.profile,
    name: "Оксана",
    avatarVersion: null,
    profileRevision: 5
  };
  await read.reply({ ...first, profile: newer });
  type("lastName", "Чернетка");
  await change.reply({
    ...first,
    profile: { ...first.profile, name: "Ірина", profileRevision: 4 }
  });
  await account.requests[4]?.reply({ ...first, profile: newer });
  const view = render();
  assert.equal(view.status, undefined);
  assert.equal(view.alert, labels.profile.stale);
  assert.equal(view.fields.name.value, "Ірина");
  assert.ok(shows(view, "Оксана"));
  assert.equal(view.fields.lastName.value, "Чернетка");
  await submit();
  assert.deepEqual(saves()[1], [5, { name: "Ірина", lastName: "Чернетка" }]);
});

test("a contact save stays confirmed when another device changed other fields after it", async (t) => {
  const { change, read, render, account } = await overlapContacts(t);
  const newer = {
    ...first.profile,
    name: "Ірина",
    lastName: "Мельник",
    avatarVersion: null,
    profileRevision: 5
  };
  await read.reply({ ...first, profile: newer });
  await change.reply({
    ...first,
    profile: { ...first.profile, name: "Ірина", profileRevision: 4 }
  });
  await account.requests[4]?.reply({ ...first, profile: newer });
  const view = render();
  assert.deepEqual(
    [view.status, view.alert],
    [labels.profile.saved, undefined]
  );
  assert.equal(view.fields.name.value, "Ірина");
  assert.equal(view.fields.lastName.value, "Мельник");
  assert.equal(view.buttons.has(labels.profile.useSaved), false);
});

test("the form follows a newer profile that another action brought and withdraws a confirmation it contradicts", async (t) => {
  const { account, render, renderPhoto, save, submit, saves, type } =
    await editProfile(t);
  type("name", "Ірина");
  await submit();
  const contacts = { ...first.profile, name: "Ірина", profileRevision: 4 };
  assert.equal((await save(contacts)).status, labels.profile.saved);
  type("phone", "0501234567");
  type("phone", contacts.phoneE164);
  type("lastName", "Чернетка");
  renderPhoto().buttons.get(labels.photo.remove).onClick();
  await flush();
  await account.requests.at(-1).reply({ error: "STALE_AVATAR" }, 409);
  const newer = {
    ...contacts,
    name: "Оксана",
    lastName: "Мельник",
    avatarVersion: null,
    profileRevision: 5
  };
  await account.requests.at(-1).reply({ ...first, profile: newer });
  const view = render();
  assert.equal(view.status, undefined);
  assert.equal(view.fields.name.value, "Оксана");
  assert.equal(view.fields.lastName.value, "Чернетка");
  assert.ok(shows(view, "Мельник"));
  assert.equal(renderPhoto().avatar, null);
  await submit();
  assert.deepEqual(saves()[1], [5, { lastName: "Чернетка" }]);
});

test("a refused save whose values are already stored is confirmed instead of blamed on another device", async (t) => {
  const { refuse, submit, type } = await editProfile(t);
  type("name", "Ірина");
  await submit();
  const stored = { ...first.profile, name: "Ірина", profileRevision: 4 };
  const view = await refuse("STALE_PROFILE", stored);
  assert.deepEqual(
    [view.status, view.alert],
    [labels.profile.saved, undefined]
  );
});

async function everyOrder(run) {
  const path = [];
  let runs = 0;
  do {
    let depth = 0;
    await run((steps) => {
      path[depth] ??= { index: 0 };
      path[depth].count = steps.length;
      return steps[path[depth++].index];
    });
    runs += 1;
    while (path.length && ++path.at(-1).index === path.at(-1).count) path.pop();
  } while (path.length);
  return runs;
}

/** A store that commits a request and answers it as two separate steps, so either may overtake the other. */
function createStore() {
  const profile = { ...first.profile };
  const version = () => randomBytes(16).toString("hex");
  const seen = { ...profile };
  const answer = (status, body) => {
    if (status === 200) seen.avatarVersion = profile.avatarVersion;
    if (body.profile) Object.assign(seen, body.profile);
    return [body, status];
  };
  const contacts = (patch) =>
    Object.assign(profile, patch, {
      profileRevision: profile.profileRevision + 1
    });
  return {
    contacts,
    profile,
    seen,
    replacePhoto: () => (profile.avatarVersion = version()),
    removePhoto: () => (profile.avatarVersion = null),
    commit: ({ init: { method }, body }) => {
      if (method === "PATCH") {
        if (body.expectedRevision !== profile.profileRevision)
          return answer(409, { error: "STALE_PROFILE" });
        contacts(body.patch);
      } else if (method !== "GET") {
        if (body.expectedRevision !== profile.avatarVersion)
          return answer(409, { error: "STALE_AVATAR" });
        profile.avatarVersion = method === "PUT" ? version() : null;
        return answer(200, { avatarVersion: profile.avatarVersion });
      }
      return answer(200, { ...first, profile: { ...profile } });
    }
  };
}

test("every order of a save, a photo change, another device and their answers ends with what is stored", async (t) => {
  photoTools(t, { sizes: Array(20000).fill(8) });
  const { photo: photoLabels, profile: contactLabels } = labels;
  let runs = 0;
  for (const removing of [false, true])
    for (const elsewhere of [
      (store) => (store.contacts({ name: "Оксана" }), store.removePhoto()),
      (store) => (store.contacts({ lastName: "Мельник" }), store.replacePhoto())
    ])
      runs += await everyOrder(async (choose) => {
        const store = createStore();
        const page = await editProfile(t);
        const { account, render, renderPhoto, submit, type } = page;
        const { requests } = account;
        const answers = new Map();
        const confirmed = {};
        let changedElsewhere = false;
        type("name", "Ірина");
        await submit();
        if (removing) renderPhoto().buttons.get(photoLabels.remove).onClick();
        else choosePhoto(renderPhoto);
        await until(() => requests.length === 3);
        type("lastName", "Чернетка");
        const steps = () => [
          ...(changedElsewhere
            ? []
            : [() => ((changedElsewhere = true), elsewhere(store))]),
          ...requests
            .slice(1)
            .filter((request) => answers.get(request) !== "done")
            .map((request) => () => {
              const answer = answers.get(request);
              answers.set(request, answer ? "done" : store.commit(request));
              if (answer) return request.reply(...answer);
              const [body] = answers.get(request);
              if ("avatarVersion" in body) confirmed.photo = body.avatarVersion;
              if (request.init.method === "PATCH" && body.profile)
                confirmed.name = body.profile.name;
            })
        ];
        for (let next = steps(); next.length; next = steps()) {
          await choose(next)();
          await flush();
          render();
          renderPhoto();
        }
        const { seen } = store;
        const image = renderPhoto();
        assert.equal(image.avatar, seen.avatarVersion);
        assert.equal(
          image.status,
          confirmed.photo === seen.avatarVersion
            ? removing
              ? photoLabels.removed
              : photoLabels.saved
            : undefined
        );
        const form = render();
        const { name, lastName } = form.fields;
        if (name.value !== seen.name)
          assert.equal(shows(form, seen.name), seen.name === "Оксана");
        assert.equal(
          form.status,
          confirmed.name === seen.name && !form.alert
            ? contactLabels.savedPartly
            : undefined
        );
        if (form.alert) assert.notEqual(name.value, seen.name);
        assert.equal(lastName.value, "Чернетка");
        assert.equal(shows(form, "Мельник"), seen.lastName === "Мельник");
        await submit();
        const { body } = requests.at(-1);
        assert.equal(body.expectedRevision, seen.profileRevision);
        assert.equal(body.patch.lastName, "Чернетка");
        account.unmount();
      });
  assert.ok(runs > 200, String(runs));
});

test("every order with failed reads keeps the text typed back, admits an unknown photo and recovers without repeating a write", async (t) => {
  photoTools(t, { sizes: Array(20000).fill(8) });
  const initial = first.profile.name;
  let runs = 0;
  let unknown = 0;
  for (const removing of [false, true])
    for (const elsewhere of [
      (store) => (store.contacts({ name: "Ірина" }), store.removePhoto()),
      (store) => (store.contacts({ name: "Оксана" }), store.replacePhoto())
    ])
      runs += await everyOrder(async (choose) => {
        const store = createStore();
        const page = await editProfile(t);
        const { account, render, renderPhoto, submit, type } = page;
        const { requests } = account;
        const answers = new Map();
        const sentBy = (method) =>
          requests.filter(({ init }) => init.method === method);
        let changedElsewhere = false;
        let failures = 0;
        let refused = false;
        let confirmed;
        type("name", "Ірина");
        await submit();
        if (removing) renderPhoto().buttons.get(labels.photo.remove).onClick();
        else choosePhoto(renderPhoto);
        await until(() => requests.length === 3);
        type("name", initial);
        type("lastName", "Чернетка");
        const steps = () => [
          ...(changedElsewhere
            ? []
            : [() => ((changedElsewhere = true), elsewhere(store))]),
          ...requests
            .slice(1)
            .filter((request) => answers.get(request) !== "done")
            .flatMap((request) => [
              () => {
                const answer = answers.get(request);
                answers.set(request, answer ? "done" : store.commit(request));
                if (answer) return request.reply(...answer);
                const [body] = answers.get(request);
                refused ||= body.error === "STALE_AVATAR";
                if ("avatarVersion" in body) confirmed = body.avatarVersion;
              },
              ...(request.init.method === "GET" &&
              !answers.has(request) &&
              failures < 2
                ? [
                    () => {
                      failures += 1;
                      answers.set(request, "done");
                      return request.reply({ error: "UNAVAILABLE" }, 503);
                    }
                  ]
                : [])
            ])
        ];
        for (let next = steps(); next.length; next = steps()) {
          await choose(next)();
          await flush();
          render();
          renderPhoto();
          const waiting = sentBy("GET").slice(1);
          assert.ok(
            waiting.filter((request) => answers.get(request) !== "done")
              .length <= 1
          );
        }
        let image = renderPhoto();
        if (image.alert === labels.errors.UNCONFIRMED) {
          unknown += 1;
          assert.ok(failures);
          isUnknown(image);
          image.buttons.get(labels.retry).onClick();
          await requests.at(-1).reply(...store.commit(requests.at(-1)));
          image = renderPhoto();
        }
        const { avatarVersion } = store.seen;
        assert.equal(image.avatar, avatarVersion);
        if (refused) assert.notEqual(image.avatar, photo);
        const kept = confirmed !== undefined && confirmed === avatarVersion;
        const done = removing ? labels.photo.removed : labels.photo.saved;
        assert.equal(image.status, kept ? done : undefined);
        const form = render();
        assert.equal(form.fields.name.value, initial);
        assert.equal(form.fields.lastName.value, "Чернетка");
        if (form.status) {
          assert.equal(form.status, labels.profile.savedPartly);
          assert.equal(store.seen.name, "Ірина");
        }
        let saves = 1;
        for (; render().status !== labels.profile.saved; saves++) {
          assert.ok(saves < 4);
          await submit();
          for (let known = 0; known < requests.length; ) {
            known = requests.length;
            const request = requests.at(-1);
            if (answers.has(request)) break;
            answers.set(request, "done");
            await request.reply(...store.commit(request));
          }
        }
        assert.equal(store.profile.name, initial);
        assert.equal(store.profile.lastName, "Чернетка");
        assert.equal(sentBy("PATCH").length, saves);
        assert.equal(sentBy("PUT").length + sentBy("DELETE").length, 1);
        account.unmount();
      });
  assert.ok(runs > 500 && unknown > 100, `${runs} ${unknown}`);
});

test("a field edited while a refused save is pending is still compared with the saved one", async (t) => {
  const labels = messages.Account.profile;
  const newer = { ...first.profile, lastName: "Новіше", profileRevision: 4 };
  const { refuse, render, save, saves, submit, type } = await editProfile(t);
  type("name", "Ірина");
  await submit();
  type("lastName", "Чернетка");
  const refused = await refuse("STALE_PROFILE", newer);
  assert.equal(refused.fields.lastName.value, "Чернетка");
  assert.ok(JSON.stringify(refused.form).includes("Новіше"));
  assert.ok(refused.buttons.has(labels.useSaved));
  await submit();
  assert.deepEqual(saves()[1], [4, { name: "Ірина", lastName: "Чернетка" }]);
  const again = { ...newer, name: "Оксана", profileRevision: 5 };
  const twice = await refuse("STALE_PROFILE", again);
  const text = JSON.stringify(twice.form);
  assert.ok(text.includes("Новіше") && text.includes("Оксана"));
  const compared = () =>
    JSON.stringify(render().form).split(labels.useSaved).length - 1;
  assert.equal(compared(), 2);
  type("lastName", "Новіше");
  assert.equal(compared(), 1);
  type("lastName", "Чернетка");
  assert.equal(compared(), 2);
  await submit();
  const saved = await save({
    ...again,
    name: "Ірина",
    lastName: "Чернетка",
    profileRevision: 6
  });
  assert.equal(saved.status, labels.saved);
  assert.equal(saved.buttons.has(labels.useSaved), false);
});

test("edits made while a save is pending are reported as not saved yet", async (t) => {
  const labels = messages.Account.profile;
  const { save, saves, submit, type } = await editProfile(t);
  type("name", "Ірина");
  await submit();
  type("name", "Ірина Марія");
  type("lastName", "Мельник");
  const contacts = { ...first.profile, name: "Ірина", profileRevision: 4 };
  const partly = await save(contacts);
  assert.equal(partly.status, labels.savedPartly);
  assert.ok(labels.savedPartly);
  assert.equal(partly.fields.name.value, "Ірина Марія");
  assert.equal(partly.buttons.has(labels.useSaved), false);
  await submit();
  assert.deepEqual(saves()[1], [
    4,
    { name: "Ірина Марія", lastName: "Мельник" }
  ]);
  const saved = await save({
    ...contacts,
    name: "Ірина Марія",
    lastName: "Мельник",
    profileRevision: 5
  });
  assert.equal(saved.status, labels.saved);
});

const typedBack = [
  {
    field: "name",
    initial: "Олена",
    sent: "Ірина",
    stored: { name: "Ірина" },
    other: { name: "Оксана" },
    shown: ["Ірина", "Оксана"]
  },
  {
    field: "lastName",
    initial: "",
    sent: "Мельник",
    stored: { lastName: "Мельник" },
    other: { lastName: "Коваль" },
    shown: ["Мельник", "Коваль"]
  },
  {
    field: "phone",
    initial: "+380 67 123 45 67",
    sent: "",
    stored: { phoneE164: null },
    other: { phoneE164: "+380501234567" },
    shown: [null, "+380 50 123 45 67"]
  }
];
const compares = (view, stored) =>
  stored === null
    ? JSON.stringify(view.form).includes(labels.profile.savedEmpty)
    : shows(view, stored);

test("a value typed back while a refused save is pending stays the buyer's next change", async (t) => {
  for (const { field, initial, sent, stored, other, shown } of typedBack)
    for (const [index, theirs] of [stored, other].entries()) {
      const { refuse, save, saves, submit, type } = await editProfile(t);
      type(field, sent);
      await submit();
      type(field, initial);
      const newer = { ...first.profile, ...theirs, profileRevision: 4 };
      const view = await refuse("STALE_PROFILE", newer);
      assert.equal(view.fields[field].value, initial, field);
      assert.ok(compares(view, shown[index]), field);
      assert.deepEqual(
        [view.status, view.alert],
        index
          ? [undefined, labels.profile.stale]
          : [labels.profile.savedPartly, undefined],
        field
      );
      await submit();
      assert.deepEqual(saves()[1], [4, { [field]: initial }]);
      const saved = await save({ ...first.profile, profileRevision: 5 });
      assert.equal(saved.status, labels.profile.saved);
      assert.equal(saved.fields[field].value, initial);
      assert.equal(saved.buttons.has(labels.profile.useSaved), false);
    }
});

test("a refused save whose text now matches the store says that nothing is left to save", async (t) => {
  const { refuse, saves, submit, type } = await editProfile(t);
  type("name", "Ірина");
  await submit();
  type("name", "Олена");
  const newer = { ...first.profile, lastName: "Мельник", profileRevision: 4 };
  const view = await refuse("STALE_PROFILE", newer);
  assert.deepEqual(
    [view.status, view.alert],
    [labels.profile.unchanged, undefined]
  );
  assert.equal(view.fields.lastName.value, "Мельник");
  await submit();
  assert.equal(saves().length, 1);
});

test("a value typed back after a save with an unknown outcome is sent, not called unchanged", async (t) => {
  for (const { field, initial, sent, stored, shown } of typedBack)
    for (const conflict of [false, true]) {
      const page = await editProfile(t);
      const { account, refuse, render, save, saves, submit, type } = page;
      type(field, sent);
      await submit();
      if (conflict)
        await account.requests.at(-1).reply({ error: "STALE_PROFILE" }, 409);
      type(field, initial);
      await account.requests.at(-1).reply({ error: "UNAVAILABLE" }, 503);
      assert.equal(
        render().alert,
        conflict ? labels.profile.stale : labels.errors.UNAVAILABLE
      );
      await submit();
      assert.deepEqual(saves()[1], [3, { [field]: initial }], field);
      const newer = { ...first.profile, ...stored, profileRevision: 4 };
      const compared = await refuse("STALE_PROFILE", newer);
      assert.equal(compared.fields[field].value, initial);
      assert.equal(compared.alert, labels.profile.stale);
      assert.ok(compares(compared, shown[0]));
      await submit();
      assert.deepEqual(saves()[2], [4, { [field]: initial }]);
      const saved = await save({ ...first.profile, profileRevision: 5 });
      assert.deepEqual(
        [saved.status, saved.alert],
        [labels.profile.saved, undefined]
      );
      assert.equal(saves().length, 3);
    }
});

test("a value typed back is sent again until one of its saves is answered", async (t) => {
  const { refuse, save, saves, submit, type } = await editProfile(t);
  type("name", "Ірина");
  await submit();
  type("name", "Олена");
  await refuse("UNAVAILABLE");
  await submit();
  await refuse("UNAVAILABLE");
  type("lastName", "123");
  await submit();
  await refuse("INVALID_LAST_NAME");
  type("lastName", "");
  await submit();
  assert.deepEqual(
    saves().map(([, patch]) => patch),
    [
      { name: "Ірина" },
      { name: "Олена" },
      { name: "Олена", lastName: "123" },
      { name: "Олена" }
    ]
  );
  const saved = await save({ ...first.profile, profileRevision: 4 });
  assert.equal(saved.status, labels.profile.saved);
  assert.equal((await submit()).status, labels.profile.unchanged);
  assert.equal(saves().length, 4);
});

test("a photo action that brings the profile after a lost answer keeps the value typed back and drops a wrong failure", async (t) => {
  for (const back of [true, false]) {
    const { account, render, renderPhoto, saves, submit, type } =
      await editProfile(t);
    type("name", "Ірина");
    await submit();
    if (back) type("name", "Олена");
    await account.requests.at(-1).reply({ error: "UNAVAILABLE" }, 503);
    assert.equal(render().alert, labels.errors.UNAVAILABLE);
    renderPhoto().buttons.get(labels.photo.remove).onClick();
    await flush();
    await account.requests.at(-1).reply({ error: "STALE_AVATAR" }, 409);
    const newer = {
      ...first.profile,
      name: "Ірина",
      avatarVersion: null,
      profileRevision: 4
    };
    await account.requests.at(-1).reply({ ...first, profile: newer });
    const view = render();
    assert.equal(view.fields.name.value, back ? "Олена" : "Ірина");
    assert.equal(shows(view, "Ірина"), back);
    assert.deepEqual(
      [view.status, view.alert],
      back
        ? [undefined, labels.errors.UNAVAILABLE]
        : [labels.profile.unchanged, undefined]
    );
    await submit();
    assert.deepEqual(saves()[1], back ? [4, { name: "Олена" }] : undefined);
  }
});

test("a value the store refused outright leaves nothing to save once it is typed back", async (t) => {
  const { refuse, saves, submit, type } = await editProfile(t);
  type("lastName", "123");
  await submit();
  type("lastName", "");
  await refuse("INVALID_LAST_NAME");
  assert.equal((await submit()).status, labels.profile.unchanged);
  assert.equal(saves().length, 1);
});

test("a refused save is confirmed when the store holds the same values written differently", async (t) => {
  const { refuse, submit, type } = await editProfile(t);
  type("name", " Ірина ");
  type("phone", " ");
  await submit();
  const view = await refuse("STALE_PROFILE", {
    ...first.profile,
    name: "Ірина",
    phoneE164: null,
    profileRevision: 4
  });
  assert.deepEqual(
    [view.status, view.alert],
    [labels.profile.saved, undefined]
  );
  assert.equal(view.buttons.has(labels.profile.useSaved), false);
});

test("a phone field never turns what was typed into another number", async (t) => {
  const { normalizeBuyerPhone } = load(resolve(src, "lib/phone.ts"));
  const { normalizeBuyerPhone: serverRule } = appRequire(
    "../admin/src/customer-account/phone.js"
  );
  const { errors, profile: labels } = messages.Account;
  const refused = [
    "0671234567 0501234567",
    "0671234567, 0501234567",
    "3800671234567",
    "+3806712345678",
    "06712345678",
    "0671234567x",
    "тел. 0671234567",
    "+48 67 123 45 67",
    "80671234567",
    "00380671234567",
    "0071234567",
    "+380 67 12",
    "671234567",
    "+",
    "٠٦٧١٢٣٤٥٦٧"
  ];
  const { render, save, saves, submit, type } = await editProfile(t);
  for (const value of refused) {
    assert.equal(normalizeBuyerPhone(value), null, value);
    assert.equal(serverRule(value), null, value);
    type("phone", value);
    await submit();
    const { phone } = render().fields;
    assert.equal(phone.value, value);
    assert.equal(phone.helperText, errors.INVALID_PHONE);
    assert.equal(phone.maxLength, undefined);
  }
  assert.equal(saves().length, 0);
  for (const value of [
    "+380671234567",
    "+380 67 123 45 67",
    "380671234567",
    "0671234567",
    "(067) 123-45-67",
    "067\u00a0123\u00a045\u00a067"
  ]) {
    assert.equal(normalizeBuyerPhone(value), "+380671234567", value);
    assert.equal(serverRule(value), "+380671234567", value);
    type("phone", value);
    await submit();
    assert.equal(render().status, labels.unchanged, value);
  }
  type("phone", "(050) 123-45-67");
  await submit();
  assert.deepEqual(saves(), [[3, { phone: "(050) 123-45-67" }]]);
  const saved = await save({
    ...first.profile,
    phoneE164: "+380501234567",
    profileRevision: 4
  });
  assert.equal(saved.fields.phone.value, "+380 50 123 45 67");
  assert.equal(saved.status, labels.saved);
  type("phone", " ");
  await submit();
  assert.deepEqual(saves()[1], [4, { phone: " " }]);
});

test("a stale save keeps the buyer's text next to the saved one and sends only the chosen changes", async (t) => {
  const labels = messages.Account.profile;
  const newer = {
    ...first.profile,
    name: "Оксана",
    lastName: "Мельник",
    profileRevision: 4
  };
  const { refuse, save, saves, submit, type } = await editProfile(t);
  assert.equal((await submit()).status, labels.unchanged);
  assert.equal(saves().length, 0);
  type("name", "Ірина");
  await submit();
  const refused = await refuse("STALE_PROFILE", newer);
  assert.deepEqual(saves()[0], [3, { name: "Ірина" }]);
  assert.equal(refused.alert, labels.stale);
  assert.equal(refused.fields.name.value, "Ірина");
  assert.equal(refused.fields.lastName.value, "Мельник");
  const comparison = JSON.stringify(refused.form);
  assert.ok(comparison.includes("Оксана"));
  assert.ok(refused.buttons.has(labels.useSaved));
  await submit();
  assert.deepEqual(saves()[1], [4, { name: "Ірина" }]);
  const saved = await save({ ...newer, name: "Ірина", profileRevision: 5 });
  assert.equal(saved.status, labels.saved);
  assert.equal(saved.buttons.has(labels.useSaved), false);
});

test("the saved value can replace the draft, and a refused field shows its own error", async (t) => {
  const { errors, profile: labels } = messages.Account;
  const newer = { ...first.profile, name: "Оксана", profileRevision: 4 };
  const { account, refuse, render, saves, submit, type } = await editProfile(t);
  type("name", "Ірина");
  await submit();
  const compared = await refuse("STALE_PROFILE", newer);
  compared.buttons.get(labels.useSaved).onClick();
  assert.equal(compared.alert, labels.stale);
  assert.equal(render().fields.name.value, "Оксана");
  assert.equal(render().alert, undefined);
  assert.equal((await submit()).status, labels.unchanged);
  type("phone", "+380 67 12");
  assert.equal((await submit()).fields.phone.helperText, errors.INVALID_PHONE);
  assert.equal(saves().length, 1);
  type("phone", "");
  type("lastName", "Мельник");
  await submit();
  const refused = await refuse("INVALID_LAST_NAME");
  assert.deepEqual(saves()[1], [4, { lastName: "Мельник", phone: "" }]);
  assert.equal(refused.fields.lastName.helperText, errors.INVALID_LAST_NAME);
  assert.equal(refused.fields.phone.helperText, undefined);
  await submit();
  const failed = await refuse("UNAVAILABLE");
  assert.equal(failed.alert, errors.UNAVAILABLE);
  assert.equal(failed.fields.lastName.value, "Мельник");
  await submit();
  account.notify("refresh");
  await flush();
  const dropped = render();
  assert.equal(dropped.alert, undefined);
  assert.equal(dropped.status, undefined);
});

test("each account segment sets its language itself, because a menu link renders it without the root layout", async () => {
  let language;
  const loadSegment = createLoader({
    "next-intl": { NextIntlClientProvider: () => null },
    "next-intl/server": {
      unstable_setRequestLocale: (locale) => (language = locale),
      getMessages: async () => ({ Account: {}, AccountAuth: {} }),
      getTranslations: async () => (key) => key
    },
    "next/navigation": { notFound: () => assert.fail("not found") },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/pages/AccountPage": { AccountPage: () => null },
    "@/componets/pages/AccountProfilePage": { AccountProfilePage: () => null },
    "@/lib/accountPage": { hasAccountSession: async () => false },
    "@/utils/seo/breadcrumbs": { getBreadcrumbProps: async () => ({}) }
  });
  for (const file of ["layout.tsx", "page.tsx", "profile/page.tsx"]) {
    language = undefined;
    const { default: Segment } = loadSegment(
      resolve(src, "app/[locale]/account", file)
    );
    await Segment({
      children: null,
      params: Promise.resolve({ locale: "ru" }),
      searchParams: Promise.resolve({})
    });
    assert.equal(language, "ru", file);
  }
});

test("the page asks for a sign-in only when the store says the session is over", async () => {
  let session = "B".repeat(43);
  const { hasAccountSession } = createLoader({
    "next/headers": {
      cookies: async () => ({ get: () => session && { value: session } }),
      headers: async () => new Headers({ "x-real-ip": "192.0.2.7" })
    }
  })(resolve(src, "lib/accountPage.ts"));
  const answers = [
    [Response.json(first), true],
    [Response.json({ error: "SIGNED_OUT" }, { status: 401 }), false],
    [
      Response.json({ error: { name: "UnauthorizedError" } }, { status: 401 }),
      true
    ],
    [Response.json({ error: "UNAVAILABLE" }, { status: 503 }), true]
  ];
  const sent = [];
  for (const [answer, expected] of answers) {
    globalThis.fetch = async (url, init) => {
      sent.push(JSON.parse(init.body));
      return answer;
    };
    assert.equal(await hasAccountSession("uk"), expected);
  }
  assert.deepEqual(sent[0], {
    ip: "192.0.2.7",
    locale: "uk",
    sessionDigest: digest,
    input: {}
  });
  session = undefined;
  globalThis.fetch = () => assert.fail("a guest needs no request");
  assert.equal(await hasAccountSession("uk"), false);
});

test("a delayed checkout action cannot write with the next customer session", async (t) => {
  const account = openAccount(t);
  await account.requests[0].reply(first);
  const old = account.read();
  account.notify("login");
  await account.requests[1].reply(second);
  assert.equal(account.read().sessionVersion, second.sessionVersion);
  const stale = old.save(3, { name: "old draft" });
  assert.equal(account.requests.length, 2);
  assert.equal(await stale, null);
});

test("account discount shows only active terms in the current language", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  for (const locale of ["uk", "ru"]) {
    const copy = appRequire(`./messages/${locale}.json`);
    const customer = structuredClone(first);
    const { AccountPage } = createLoader({
      "next-intl": {
        useTranslations: (namespace) =>
          appRequire("next-intl").createTranslator({
            locale,
            messages: copy,
            namespace
          })
      },
      "@/componets/molecules/CustomerAvatar": { CustomerAvatar: () => null },
      "@/componets/organisms/AccountGate": {
        AccountGate: ({ children }) => children(customer)
      },
      "@/componets/organisms/AccountHistory": { AccountHistory: () => null },
      "@/componets/organisms/OrderHistory": { OrderHistory: () => null },
      "@/utils/navigation": { Link: ({ children }) => children }
    })(resolve(src, "componets/pages/AccountPage.tsx"));
    const show = (benefit, historyEnabled = true) => {
      customer.profile.benefit = benefit;
      return renderToStaticMarkup(
        createElement(AccountPage, {
          authenticated: true,
          historyEnabled
        })
      ).replace(/<[^>]*>/g, " ");
    };
    const text = copy.Account.discount;
    assert.ok(show(null).includes(text.empty));
    const selected = show({
      mode: "percent",
      percent: 13,
      scope: "categories",
      categories: ["coal", "accessory"]
    });
    assert.match(selected, /13%/);
    assert.match(selected, locale === "uk" ? /вугілля/i : /уголь/i);
    assert.match(selected, locale === "uk" ? /аксесуари/i : /аксессуары/i);
    assert.ok(!selected.includes(text.empty));
    const terms = { mode: "personal", scope: "all", categories: [] };
    assert.ok(show(terms, false).includes(text.empty));
    const maximum = show(terms);
    assert.match(
      maximum,
      locale === "uk" ? /персональна ціна/i : /персональная цена/i
    );
    assert.match(maximum, locale === "uk" ? /пакування/i : /упаковк/i);
    assert.ok(maximum.includes(text.all));
    assert.doesNotMatch(
      maximum,
      /13%|at_cost|purchasePrice|supplier|eligibility/
    );
  }
});
