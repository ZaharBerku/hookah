import { parse } from "graphql";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const {
  MIN_MUTATION_MS,
  claimOrderNotification,
  recordOrderPart,
  strapiGraphql
} = load(resolve(src, "lib/strapi.ts"));
const { GET_ORDER_BY_KEY_QUERY } = load(resolve(src, "query/order.ts"));

const originalFetch = globalThis.fetch;
const originalEnv = {
  STRAPI_URL: process.env.STRAPI_URL,
  API_TOKEN: process.env.API_TOKEN
};
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const respondWith = (body, status = 200) => {
  process.env.STRAPI_URL = "http://strapi.test";
  process.env.API_TOKEN = "test-token";
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return Response.json(body, { status });
  };
  return requests;
};

const ATTEMPT = "0123456789abcdef01234567";
const NEXT = {
  state: "next",
  id: "d1",
  part: 2,
  total: 2,
  attempt: ATTEMPT,
  text: "part 2"
};

test("the outcome of a part goes to the action that never silences an order and brings the next step", async () => {
  const next = NEXT;
  const requests = respondWith({ data: { id: 12, delivery: next } });
  const outcome = {
    owner: "owner-1",
    id: "d1",
    part: 1,
    outcome: "sent",
    messageId: 31,
    more: true
  };
  assert.deepEqual(await recordOrderPart("12/../x", outcome, 1500), next);
  assert.equal(requests.length, 1);
  const [{ url, init, body }] = requests;
  assert.equal(
    url,
    "http://strapi.test/api/orders/12%2F..%2Fx/claim-notification"
  );
  assert.equal(init.method, "POST");
  assert.deepEqual(body, { delivery: { version: 1, ...outcome } });
  assert.equal(init.headers.Authorization, "Bearer test-token");
  assert.ok(init.signal instanceof AbortSignal);
});

test("a refused outcome carries the status and the code of the CMS", async () => {
  respondWith({ error: { details: { code: "DELIVERY_CONFLICT" } } }, 409);
  await assert.rejects(
    recordOrderPart("7", { owner: "owner-1", outcome: "not-sent" }),
    { status: 409, code: "DELIVERY_CONFLICT", message: /409/ }
  );
});

test("a claim posts the parts to its own action and reads the delivery", async () => {
  const delivery = { state: "busy" };
  const requests = respondWith({
    data: { id: 7, claimed: false, notified: false, posted: false, delivery }
  });
  const parts = [{ text: "part 1" }];
  assert.deepEqual(
    await claimOrderNotification("7", { owner: "owner-1", parts }, 1500),
    { notified: false, delivery }
  );
  const [{ url, init, body }] = requests;
  assert.equal(url, "http://strapi.test/api/orders/7/claim-notification");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer test-token");
  assert.deepEqual(body, { delivery: { version: 1, owner: "owner-1", parts } });
});

test("the answer of a CMS without deliveries by part is told apart", async () => {
  respondWith({ data: { id: 7, claimed: true, notified: false } });
  assert.deepEqual(await claimOrderNotification("7", { owner: "owner-1" }), {
    notified: false,
    delivery: null
  });
});

test("an answer that is not a delivery step is an error of the call", async () => {
  const outcome = { owner: "owner-1", outcome: "not-sent" };
  const claim = { owner: "owner-1" };
  const broken = [
    null,
    "next",
    {},
    { state: "other" },
    { state: "next" },
    { ...NEXT, id: 7 },
    { ...NEXT, part: 0 },
    { ...NEXT, attempt: undefined },
    { ...NEXT, attempt: "private details" },
    { ...NEXT, text: "" },
    { state: "uncertain", part: 1 },
    { state: "uncertain", part: 1, attempt: "private details" },
    { state: "uncertain", attempt: ATTEMPT }
  ];
  for (const delivery of broken) {
    respondWith({ data: { id: 7, claimed: true, notified: false, delivery } });
    const label = JSON.stringify(delivery);
    await assert.rejects(
      recordOrderPart("7", outcome),
      /unknown answer/,
      label
    );
    if (delivery === null) continue;
    await assert.rejects(
      claimOrderNotification("7", claim),
      /unknown answer/,
      label
    );
  }
  for (const body of [null, {}, { data: { id: 7, marked: true } }]) {
    respondWith(body);
    await assert.rejects(recordOrderPart("7", outcome), /unknown answer/);
  }
  for (const step of [
    NEXT,
    { state: "done", posts: 2 },
    { state: "uncertain", part: 1, attempt: ATTEMPT },
    { state: "paused" },
    { state: "busy" },
    { state: "none" }
  ]) {
    respondWith({ data: { id: 7, delivery: step } });
    assert.deepEqual(await recordOrderPart("7", outcome), step);
  }
});

test("a refused claim is reported as an error carrying the HTTP status", async () => {
  for (const status of [403, 500]) {
    globalThis.fetch = async () => ({
      ok: false,
      status,
      json: async () => ({ error: { status, details: {} } })
    });
    await assert.rejects(
      claimOrderNotification("7", { owner: "owner-1" }),
      (error) => {
        assert.equal(error.status, status);
        assert.match(error.message, new RegExp(String(status)));
        return true;
      }
    );
  }
});

test("only known delivery codes can appear in a Strapi error", async () => {
  for (const code of [
    "PARTS_INVALID",
    "DELIVERY_CONFLICT",
    "private details"
  ]) {
    globalThis.fetch = async () =>
      Response.json({ error: { details: { code } } }, { status: 400 });
    await assert.rejects(
      claimOrderNotification("7", { owner: "owner-1" }),
      (error) => {
        assert.equal(error.code, code === "private details" ? undefined : code);
        assert.doesNotMatch(error.message, /private/);
        return true;
      }
    );
  }
});

test("a claim route that Strapi does not know is reported with its HTTP status", async () => {
  const unknownRoutes = [
    {
      status: 404,
      json: async () => ({
        data: null,
        error: {
          status: 404,
          name: "NotFoundError",
          message: "Not Found",
          details: {}
        }
      })
    },
    {
      status: 405,
      json: async () => {
        throw new SyntaxError("Unexpected token M");
      }
    }
  ];
  for (const answer of unknownRoutes) {
    globalThis.fetch = async () => ({ ok: false, ...answer });
    await assert.rejects(
      claimOrderNotification("7", { owner: "owner-1" }),
      (error) => {
        assert.equal(error.status, answer.status);
        return true;
      }
    );
  }
});

test("a 404 whose body cannot be read blocks the claim instead of counting as a missing route", async () => {
  const timeout = new DOMException(
    "The operation was aborted due to timeout",
    "TimeoutError"
  );
  globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    json: async () => {
      throw timeout;
    }
  });
  await assert.rejects(
    claimOrderNotification("7", { owner: "owner-1" }),
    (error) => {
      assert.equal(error, timeout);
      assert.equal(error.status, undefined);
      return true;
    }
  );
});

test("a claim for an order that no longer exists is refused without an error", async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    json: async () => ({
      data: null,
      error: {
        status: 404,
        name: "NotFoundError",
        message: "Order not found",
        details: { code: "ORDER_NOT_FOUND" }
      }
    })
  });
  assert.deepEqual(await claimOrderNotification("7", { owner: "owner-1" }), {
    notified: false,
    delivery: { state: "none" }
  });
});

const START = 1_000_000;
const FOUND = { data: { orders: { data: [] } } };
const BUSY = { errors: [{ message: "busy" }] };

const answer = (status, body, retryAfter) => () =>
  new Response(JSON.stringify(body), {
    status,
    headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter }
  });

const notStarted =
  (marker = "1", retryAfter = "1") =>
  () =>
    new Response(JSON.stringify(BUSY), {
      status: 503,
      headers: {
        ...(retryAfter !== null && { "Retry-After": retryAfter }),
        ...(marker !== null && { "X-Request-Not-Started": marker })
      }
    });

const stubCms = (t, answers) => {
  const cms = {
    now: START,
    bodies: [],
    timeouts: [],
    waits: [],
    warnings: []
  };
  t.mock.method(console, "warn", (...args) => cms.warnings.push(args));
  t.mock.method(Date, "now", () => cms.now);
  t.mock.method(globalThis, "setTimeout", (run, ms) => {
    cms.waits.push(ms);
    cms.now += ms;
    queueMicrotask(run);
  });
  t.mock.method(AbortSignal, "timeout", (ms) => {
    cms.timeouts.push(ms);
    return new AbortController().signal;
  });
  globalThis.fetch = async (_url, init) => {
    cms.bodies.push(init.body);
    return answers[Math.min(cms.bodies.length, answers.length) - 1]();
  };
  return cms;
};

const lookup = (timeoutMs, retryUntil, onRetry) =>
  strapiGraphql(
    GET_ORDER_BY_KEY_QUERY,
    { key: "key-1" },
    timeoutMs,
    retryUntil,
    onRetry
  );

test("a request turned away before it started is sent again within the deadline", async (t) => {
  let released = false;
  const refusal = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify(BUSY)));
          controller.close();
        },
        cancel() {
          released = true;
        }
      }),
      { status: 503, headers: { "Retry-After": "1" } }
    );
  const cms = stubCms(t, [refusal, answer(200, FOUND)]);
  assert.deepEqual(await lookup(3000, START + 5500), FOUND);
  assert.equal(cms.bodies.length, 2);
  assert.equal(cms.bodies[0], cms.bodies[1]);
  assert.deepEqual(cms.waits, [1000]);
  assert.equal(released, true);
});

test("a request turned away three times is given up after two retries", async (t) => {
  const cms = stubCms(t, [answer(503, BUSY, "1")]);
  assert.deepEqual(await lookup(3000, START + 60_000), BUSY);
  assert.equal(cms.bodies.length, 3);
  assert.deepEqual(cms.waits, [1000, 1000]);
});

test("the wait follows Retry-After between 200 ms and one second", async (t) => {
  const waits = {
    0: 200,
    0.1: 200,
    0.4: 400,
    0.5: 500,
    1: 1000,
    30: 1000,
    abc: 500,
    "-5": 500,
    "": 500,
    "1, 1": 500,
    "Wed, 23 Dec 2026 10:00:00 GMT": 500
  };
  for (const [header, wait] of Object.entries(waits)) {
    await t.test(`Retry-After: ${header}`, async (t) => {
      const cms = stubCms(t, [answer(503, BUSY, header), answer(200, FOUND)]);
      assert.deepEqual(await lookup(3000, START + 5500), FOUND);
      assert.deepEqual(cms.waits, [wait]);
    });
  }
});

test("a retry is made only when the wait and 300 ms for the call fit before the deadline", async (t) => {
  await t.test("exactly enough", async (t) => {
    const cms = stubCms(t, [answer(503, BUSY, "1"), answer(200, FOUND)]);
    assert.deepEqual(await lookup(3000, START + 1300), FOUND);
    assert.deepEqual(cms.timeouts, [3000, 300]);
  });
  await t.test("one millisecond short", async (t) => {
    const cms = stubCms(t, [answer(503, BUSY, "1"), answer(200, FOUND)]);
    assert.deepEqual(await lookup(3000, START + 1299), BUSY);
    assert.equal(cms.bodies.length, 1);
    assert.deepEqual(cms.waits, []);
  });
});

test("the caller is told about every retry and about nothing else", async (t) => {
  const cases = {
    "answered at once": [[answer(200, FOUND)], 60_000, 0],
    "refused once": [[answer(503, BUSY, "1"), answer(200, FOUND)], 60_000, 1],
    "refused every time": [[answer(503, BUSY, "1")], 60_000, 2],
    "refused with no time left": [[answer(503, BUSY, "1")], 1000, 0]
  };
  for (const [name, [answers, budget, retries]] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      stubCms(t, answers);
      const onRetry = t.mock.fn();
      await lookup(3000, START + budget, onRetry);
      assert.equal(onRetry.mock.callCount(), retries);
    });
  }
});

test("a retried call never runs past the deadline or its own timeout", async (t) => {
  const cms = stubCms(t, [answer(503, BUSY, "1")]);
  await lookup(1500, START + 3200);
  assert.deepEqual(cms.timeouts, [1500, 1500, 1200]);
});

test("only a 503 with Retry-After is sent again", async (t) => {
  const cases = {
    "503 without Retry-After": answer(503, BUSY),
    "502 with Retry-After": answer(502, BUSY, "1"),
    "500 with Retry-After": answer(500, BUSY, "1"),
    "429 with Retry-After": answer(429, BUSY, "1"),
    "200 with GraphQL errors": answer(200, BUSY, "1")
  };
  for (const [name, respond] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      const cms = stubCms(t, [respond, answer(200, FOUND)]);
      assert.deepEqual(await lookup(3000, START + 5500), BUSY);
      assert.equal(cms.bodies.length, 1);
    });
  }
  const failures = {
    timeout: new DOMException("timed out", "TimeoutError"),
    "network error": new TypeError("fetch failed")
  };
  for (const [name, failure] of Object.entries(failures)) {
    await t.test(name, async (t) => {
      const fail = () => {
        throw failure;
      };
      const cms = stubCms(t, [fail, answer(200, FOUND)]);
      await assert.rejects(
        lookup(3000, START + 5500),
        (error) => error === failure
      );
      assert.equal(cms.bodies.length, 1);
    });
  }
});

test("a caller that gives no deadline gets a refusal back after one call", async (t) => {
  const cms = stubCms(t, [answer(503, BUSY, "1"), answer(200, FOUND)]);
  assert.deepEqual(await lookup(3000), BUSY);
  assert.equal(cms.bodies.length, 1);
  assert.deepEqual(cms.waits, []);
});

const SAVE = parse(
  "mutation SaveBasket($key: String!) { saveBasket(key: $key) }"
);
const SAVED = { data: { saveBasket: true } };

const send = (document, timeoutMs, retryUntil) =>
  strapiGraphql(document, { key: "key-1" }, timeoutMs, retryUntil);

test("a mutation is sent again when the CMS says it never started", async (t) => {
  for (const marker of ["1", " 1 "]) {
    await t.test(`marker "${marker}"`, async (t) => {
      const cms = stubCms(t, [notStarted(marker), answer(200, SAVED)]);
      assert.deepEqual(await send(SAVE, 3000, START + 5500), SAVED);
      assert.equal(cms.bodies.length, 2);
      assert.equal(cms.bodies[0], cms.bodies[1]);
      assert.deepEqual(cms.waits, [1000]);
    });
  }
});

test("a mutation refused without the not-started marker comes back after one request", async (t) => {
  for (const marker of [null, "", "0", "true", "1, 1"]) {
    await t.test(`marker ${JSON.stringify(marker)}`, async (t) => {
      const cms = stubCms(t, [notStarted(marker), answer(200, SAVED)]);
      assert.deepEqual(await send(SAVE, 3000, START + 5500), BUSY);
      assert.equal(cms.bodies.length, 1);
      assert.deepEqual(cms.waits, []);
    });
  }
});

test("a mutation not sent again for lack of the marker leaves one line in the log", async (t) => {
  const document = parse(
    "mutation SaveBasket($key: String!) { saveBasket(key: $key) }"
  );
  const secret = "customer-secret";
  const refusal = () =>
    new Response(JSON.stringify({ errors: [{ message: "body-secret" }] }), {
      status: 503,
      headers: { "Retry-After": "1", "X-Trace": "header-secret" }
    });
  const cms = stubCms(t, [refusal]);
  await strapiGraphql(document, { key: secret }, 3000, START + 5500);
  assert.deepEqual(cms.warnings, [
    [
      "Strapi refused a mutation without the not-started marker, it was not sent again",
      503
    ]
  ]);
  assert.doesNotMatch(
    JSON.stringify(cms.warnings),
    /secret|SaveBasket|saveBasket/
  );
});

test("other answers to a mutation or a query leave no such line", async (t) => {
  const cases = {
    "no time left": [SAVE, notStarted(), START + 1000],
    "retries used up": [SAVE, notStarted(), START + 60_000],
    "no Retry-After": [SAVE, notStarted(null, null), START + 5500],
    "another status": [SAVE, answer(500, BUSY, "1"), START + 5500],
    "no deadline": [SAVE, notStarted(null), undefined],
    "a query": [GET_ORDER_BY_KEY_QUERY, answer(503, BUSY, "1"), START + 5500]
  };
  for (const [name, [document, respond, retryUntil]] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      const cms = stubCms(t, [respond]);
      await send(document, 3000, retryUntil);
      assert.deepEqual(cms.warnings, []);
    });
  }
});

test("every refusal of a mutation needs its own marker", async (t) => {
  const cms = stubCms(t, [notStarted(), notStarted(null), answer(200, SAVED)]);
  assert.deepEqual(await send(SAVE, 3000, START + 60_000), BUSY);
  assert.equal(cms.bodies.length, 2);
});

test("the marker alone does not make a mutation repeatable", async (t) => {
  const cases = {
    "503 without Retry-After": notStarted("1", null),
    "500 with both headers": () =>
      new Response(JSON.stringify(BUSY), {
        status: 500,
        headers: { "Retry-After": "1", "X-Request-Not-Started": "1" }
      })
  };
  for (const [name, respond] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      const cms = stubCms(t, [respond, answer(200, SAVED)]);
      assert.deepEqual(await send(SAVE, 3000, START + 5500), BUSY);
      assert.equal(cms.bodies.length, 1);
    });
  }
});

test("a mutation is given up after two retries", async (t) => {
  const cms = stubCms(t, [notStarted()]);
  assert.deepEqual(await send(SAVE, 3000, START + 60_000), BUSY);
  assert.equal(cms.bodies.length, 3);
});

test("a mutation is sent again only when the wait and 1500 ms for the call fit before the deadline", async (t) => {
  assert.equal(MIN_MUTATION_MS, 1500);
  await t.test("exactly enough", async (t) => {
    const cms = stubCms(t, [notStarted(), answer(200, SAVED)]);
    assert.deepEqual(await send(SAVE, 3000, START + 2500), SAVED);
    assert.deepEqual(cms.timeouts, [3000, 1500]);
  });
  await t.test("one millisecond short", async (t) => {
    const cms = stubCms(t, [notStarted(), answer(200, SAVED)]);
    assert.deepEqual(await send(SAVE, 3000, START + 2499), BUSY);
    assert.equal(cms.bodies.length, 1);
    assert.deepEqual(cms.waits, []);
  });
});

test("the operation type decides the rule, not the operation name", async (t) => {
  const cases = {
    "a query named like a create": [parse("query CreateOrder { orders }"), 2],
    "an unnamed query": [parse("{ orders }"), 2],
    "an unnamed mutation": [parse("mutation { saveBasket }"), 1],
    "a subscription": [parse("subscription { orders }"), 1],
    "a query next to a mutation": [
      parse("query Read { orders } mutation Write { saveBasket }"),
      1
    ],
    "two queries": [
      parse("query ReadOne { orders } query ReadTwo { products }"),
      1
    ],
    "no operation": [parse("fragment Parts on Order { id }"), 1]
  };
  for (const [name, [document, requests]] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      const cms = stubCms(t, [answer(503, BUSY, "1"), answer(200, SAVED)]);
      await send(document, 3000, START + 5500);
      assert.equal(cms.bodies.length, requests);
    });
  }
});

test("a mutation without a deadline comes back after one request even when marked", async (t) => {
  const cms = stubCms(t, [notStarted(), answer(200, SAVED)]);
  assert.deepEqual(await send(SAVE, 3000), BUSY);
  assert.equal(cms.bodies.length, 1);
});

const htmlRefusal = () =>
  new Response("<html><body>Service Unavailable</body></html>", {
    status: 503,
    headers: { "Content-Type": "text/html", "Retry-After": "1" }
  });

test("a refusal with an HTML body is sent again like any other", async (t) => {
  const cms = stubCms(t, [htmlRefusal, answer(200, FOUND)]);
  assert.deepEqual(await lookup(3000, START + 5500), FOUND);
  assert.equal(cms.bodies.length, 2);
});

test("an HTML body on the last attempt is reported as an error", async (t) => {
  const cms = stubCms(t, [htmlRefusal]);
  await assert.rejects(lookup(3000, START + 60_000), SyntaxError);
  assert.equal(cms.bodies.length, 3);
});
