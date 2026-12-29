import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

test("contacts and the photo saved at the same time never bring an older version of each other back", async (t) => {
  const uploaded = "b".repeat(32);
  const contacts = { ...first.profile, name: "Ірина", profileRevision: 4 };
  for (const [prepare, avatarVersion] of [
    [undefined, null],
    [async () => "aGk=", uploaded]
  ])
    for (const photoFirst of [true, false]) {
      const account = openAccount(t);
      await account.requests[0].reply(first);
      const saving = account.read().save(3, { name: "Ірина" });
      const changing = account.read().changePhoto(prepare);
      await flush();
      const [, patch, picture] = account.requests;
      const answers = [
        () => picture.reply({ avatarVersion }),
        () =>
          patch.reply({
            ...first,
            profile: photoFirst ? contacts : { ...contacts, avatarVersion }
          })
      ];
      for (const answer of photoFirst ? answers : answers.reverse())
        await answer();
      await Promise.all([saving, changing]);
      assert.deepEqual(account.read().profile, { ...contacts, avatarVersion });
    }
});

test("a late contact answer does not replace a photo and contacts read after it was sent", async (t) => {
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
  await account.requests[1].reply({
    ...first,
    profile: { ...first.profile, name: "Ірина", profileRevision: 4 }
  });
  assert.equal((await saving).profile.profileRevision, 4);
  assert.deepEqual(account.read().profile, newer);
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

test("a refused draft keeps what the buyer typed and shows only the fields that differ", () => {
  const { changedFields, mergeDraft, toDraft } = load(
    resolve(src, "lib/profileDraft.ts")
  );
  const base = toDraft(first.profile);
  assert.deepEqual(base, {
    name: "Олена",
    lastName: "",
    phone: "+380 67 123 45 67"
  });
  assert.equal(toDraft({ ...first.profile, phoneE164: null }).phone, "");
  assert.deepEqual(changedFields(base, base), {});
  const draft = { ...base, name: "Ірина", phone: "" };
  assert.deepEqual(changedFields(base, draft), { name: "Ірина", phone: "" });
  const saved = { name: "Оксана", lastName: "Мельник", phone: base.phone };
  assert.deepEqual(mergeDraft(draft, base, saved), {
    name: "Ірина",
    lastName: "Мельник",
    phone: ""
  });
  assert.deepEqual(changedFields(base, { ...base, phone: "0671234567" }), {});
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
    render().fields.undefined.onChange({
      target: { files: [file(jpeg)], value: "photo" }
    });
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
    render().fields.undefined.onChange({
      target: { files: [file(jpeg)], value: "photo" }
    });
    await flush();
    return render();
  };
  assert.equal((await choose()).alert, errors.INVALID_IMAGE);
  assert.equal((await choose()).alert, errors.UNAVAILABLE);
  const saved = await choose();
  assert.deepEqual([saved.status, saved.alert], [labels.saved, undefined]);
});

function editProfile(t, answers) {
  const saves = [];
  const render = mountPart(t, "ProfileForm", {
    profile: first.profile,
    save: (...args) => {
      saves.push(args);
      const answer = deferred();
      answers.push(answer);
      return answer.promise;
    }
  });
  return {
    render,
    saves,
    type: (name, value) =>
      render().fields[name].onChange({
        target: { value },
        currentTarget: { value }
      }),
    submit: async () => {
      render().form.props.onSubmit({ preventDefault() {} });
      await flush();
    },
    answer: async (value) => {
      answers.shift().resolve(value);
      await flush();
      return render();
    }
  };
}

test("a field edited while a refused save is pending is still compared with the saved one", async (t) => {
  const labels = messages.Account.profile;
  const newer = { ...first.profile, lastName: "Новіше", profileRevision: 4 };
  const { answer, render, saves, submit, type } = editProfile(t, []);
  type("name", "Ірина");
  await submit();
  type("lastName", "Чернетка");
  const refused = await answer({ error: "STALE_PROFILE", profile: newer });
  assert.equal(refused.fields.lastName.value, "Чернетка");
  assert.ok(JSON.stringify(refused.form).includes("Новіше"));
  assert.ok(refused.buttons.has(labels.useSaved));
  await submit();
  assert.deepEqual(saves[1], [4, { name: "Ірина", lastName: "Чернетка" }]);
  const again = { ...newer, name: "Оксана", profileRevision: 5 };
  const twice = await answer({ error: "STALE_PROFILE", profile: again });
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
  const saved = await answer({
    ...first,
    profile: {
      ...again,
      name: "Ірина",
      lastName: "Чернетка",
      profileRevision: 6
    }
  });
  assert.equal(saved.status, labels.saved);
  assert.equal(saved.buttons.has(labels.useSaved), false);
});

test("edits made while a save is pending are reported as not saved yet", async (t) => {
  const labels = messages.Account.profile;
  const { answer, saves, submit, type } = editProfile(t, []);
  type("name", "Ірина");
  await submit();
  type("name", "Ірина Марія");
  type("lastName", "Мельник");
  const contacts = { ...first.profile, name: "Ірина", profileRevision: 4 };
  const partly = await answer({ ...first, profile: contacts });
  assert.equal(partly.status, labels.savedPartly);
  assert.ok(labels.savedPartly);
  assert.equal(partly.fields.name.value, "Ірина Марія");
  assert.equal(partly.buttons.has(labels.useSaved), false);
  await submit();
  assert.deepEqual(saves[1], [4, { name: "Ірина Марія", lastName: "Мельник" }]);
  const saved = await answer({
    ...first,
    profile: {
      ...contacts,
      name: "Ірина Марія",
      lastName: "Мельник",
      profileRevision: 5
    }
  });
  assert.equal(saved.status, labels.saved);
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
  const { answer, render, saves, submit, type } = editProfile(t, []);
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
  assert.equal(saves.length, 0);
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
  assert.deepEqual(saves, [[3, { phone: "(050) 123-45-67" }]]);
  const saved = await answer({
    ...first,
    profile: {
      ...first.profile,
      phoneE164: "+380501234567",
      profileRevision: 4
    }
  });
  assert.equal(saved.fields.phone.value, "+380 50 123 45 67");
  assert.equal(saved.status, labels.saved);
  type("phone", " ");
  await submit();
  assert.deepEqual(saves[1], [4, { phone: " " }]);
});

test("a stale save keeps the buyer's text next to the saved one and sends only the chosen changes", async (t) => {
  const labels = messages.Account.profile;
  const newer = {
    ...first.profile,
    name: "Оксана",
    lastName: "Мельник",
    profileRevision: 4
  };
  const answers = [
    { error: "STALE_PROFILE", profile: newer },
    { ...first, profile: { ...newer, name: "Ірина", profileRevision: 5 } }
  ];
  const saves = [];
  const customer = {
    profile: first.profile,
    save: async (...args) => (saves.push(args), answers.shift())
  };
  const render = mountPart(t, "ProfileForm", customer);
  const type = (name, value) =>
    render().fields[name].onChange({
      target: { value },
      currentTarget: { value }
    });
  const submit = async () => {
    render().form.props.onSubmit({ preventDefault() {} });
    await flush();
    return render();
  };
  assert.equal((await submit()).status, labels.unchanged);
  assert.equal(saves.length, 0);
  type("name", "Ірина");
  const refused = await submit();
  assert.deepEqual(saves[0], [3, { name: "Ірина" }]);
  assert.equal(refused.alert, labels.stale);
  assert.equal(refused.fields.name.value, "Ірина");
  assert.equal(refused.fields.lastName.value, "Мельник");
  const comparison = JSON.stringify(refused.form);
  assert.ok(comparison.includes("Оксана"));
  assert.ok(refused.buttons.has(labels.useSaved));
  const saved = await submit();
  assert.deepEqual(saves[1], [4, { name: "Ірина" }]);
  assert.equal(saved.status, labels.saved);
  assert.equal(saved.buttons.has(labels.useSaved), false);
});

test("the saved value can replace the draft, and a refused field shows its own error", async (t) => {
  const { errors, profile: labels } = messages.Account;
  const newer = { ...first.profile, name: "Оксана", profileRevision: 4 };
  const answers = [
    { error: "STALE_PROFILE", profile: newer },
    { error: "INVALID_LAST_NAME" },
    { error: "UNAVAILABLE" },
    null
  ];
  const saves = [];
  const customer = {
    profile: first.profile,
    save: async (...args) => (saves.push(args), answers.shift())
  };
  const render = mountPart(t, "ProfileForm", customer);
  const type = (name, value) =>
    render().fields[name].onChange({
      target: { value },
      currentTarget: { value }
    });
  const submit = async () => {
    render().form.props.onSubmit({ preventDefault() {} });
    await flush();
    return render();
  };
  type("name", "Ірина");
  (await submit()).buttons.get(labels.useSaved).onClick();
  assert.equal(render().fields.name.value, "Оксана");
  assert.equal((await submit()).status, labels.unchanged);
  type("phone", "+380 67 12");
  assert.equal((await submit()).fields.phone.helperText, errors.INVALID_PHONE);
  assert.equal(saves.length, 1);
  type("phone", "");
  type("lastName", "Мельник");
  const refused = await submit();
  assert.deepEqual(saves[1], [4, { lastName: "Мельник", phone: "" }]);
  assert.equal(refused.fields.lastName.helperText, errors.INVALID_LAST_NAME);
  assert.equal(refused.fields.phone.helperText, undefined);
  const failed = await submit();
  assert.equal(failed.alert, errors.UNAVAILABLE);
  assert.equal(failed.fields.lastName.value, "Мельник");
  const dropped = await submit();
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
