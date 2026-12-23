import { print } from "graphql";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";
import { appRequire, createLoader } from "./support/load-tsx.mjs";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

const { readLikesResult, toggleLike, toLikesCount, isLiked } = load(
  resolve(src, "lib/likes.ts")
);
const { findAllowedGraphqlOperation, isAllowedGraphqlRequest } = load(
  resolve(src, "lib/graphqlAllowlist.ts")
);
const { CHANGE_LIKES_MUTATION, GET_TOP_PRODUCTS_QUERY } = load(
  resolve(src, "query/schema.ts")
);

const KEY = "likes";
const changeQuery = print(CHANGE_LIKES_MUTATION);

const createStorage = (initial) => {
  const values = new Map(
    initial === undefined ? [] : [[KEY, JSON.stringify(initial)]]
  );
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, value),
    stored: () => JSON.parse(values.get(KEY) ?? "null")
  };
};

const answer = (likes) => ({
  data: {
    changeProductLikesByOdId: { likes, __typename: "ProductLikesPayload" }
  }
});

const run = async ({ storage, count = 10, odId = 42, send }) => {
  const sent = [];
  const renders = [];
  const result = await toggleLike({
    odId,
    count,
    storage,
    key: KEY,
    send: (delta) => {
      sent.push(delta);
      return send(delta);
    },
    render: (state) => renders.push(state)
  });
  return { result, sent, renders };
};

describe("like button logic", () => {
  test("a like sends +1 and shows the count the server answered", async () => {
    const storage = createStorage([7]);
    const { result, sent, renders } = await run({
      storage,
      count: 11,
      send: async () => answer(10)
    });
    assert.equal(result, 1);
    assert.deepEqual(sent, [1]);
    assert.deepEqual(renders, [
      { liked: true, count: 12 },
      { liked: true, count: 10 }
    ]);
    assert.deepEqual(storage.stored(), [7, 42]);
  });

  test("an unlike sends -1 and removes the product from the visitor's likes", async () => {
    const storage = createStorage([42, "7"]);
    const { result, sent, renders } = await run({
      storage,
      odId: "42",
      send: async () => answer(9)
    });
    assert.equal(result, -1);
    assert.deepEqual(sent, [-1]);
    assert.deepEqual(renders.at(-1), { liked: false, count: 9 });
    assert.deepEqual(storage.stored(), ["7"]);
  });

  test("an unlike on a page showing zero never sends or shows a negative count", async () => {
    const storage = createStorage([42]);
    const { sent, renders } = await run({
      storage,
      count: 0,
      send: async () => answer(0)
    });
    assert.deepEqual(sent, [-1]);
    assert.deepEqual(renders, [
      { liked: false, count: 0 },
      { liked: false, count: 0 }
    ]);
  });

  test("a rejected request resolves, restores the count and the visitor's likes", async () => {
    const storage = createStorage([5]);
    const { result, renders } = await run({
      storage,
      count: 3,
      send: async () => {
        throw new Error("Operation not allowed");
      }
    });
    assert.equal(result, null);
    assert.deepEqual(renders, [
      { liked: true, count: 4 },
      { liked: false, count: 3 }
    ]);
    assert.deepEqual(storage.stored(), [5]);
  });

  test("a failed unlike keeps the product liked", async () => {
    const storage = createStorage([42]);
    const { result, renders } = await run({
      storage,
      send: async () => {
        throw new Error("network");
      }
    });
    assert.equal(result, null);
    assert.deepEqual(renders.at(-1), { liked: true, count: 10 });
    assert.deepEqual(storage.stored(), [42]);
  });

  test("an answer without a count is treated as a failure", async () => {
    const storage = createStorage();
    const { result, renders } = await run({
      storage,
      send: async () => ({ data: { changeProductLikesByOdId: null } })
    });
    assert.equal(result, null);
    assert.deepEqual(renders.at(-1), { liked: false, count: 10 });
    assert.deepEqual(storage.stored(), []);
  });

  test("works when storage is unavailable or broken", async () => {
    const { result } = await run({
      storage: null,
      send: async () => answer(11)
    });
    assert.equal(result, 1);
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      }
    };
    const failed = await run({
      storage: broken,
      send: async () => {
        throw new Error("network");
      }
    });
    assert.equal(failed.result, null);
  });

  test("corrupt stored likes are treated as empty", async () => {
    const storage = {
      ...createStorage(),
      getItem: () => "{not json"
    };
    const { sent } = await run({ storage, send: async () => answer(11) });
    assert.deepEqual(sent, [1]);
  });

  test("a liked product is matched by its whole id", () => {
    const storage = createStorage(["123", 4]);
    assert.equal(isLiked(storage, KEY, 12), false);
    assert.equal(isLiked(storage, KEY, 123), true);
    assert.equal(isLiked(storage, KEY, "4"), true);
  });

  test("server counts and rendered counts are normalized", () => {
    assert.equal(readLikesResult(answer(5)), 5);
    assert.equal(readLikesResult(answer(-1)), null);
    assert.equal(readLikesResult(answer("5")), null);
    assert.equal(readLikesResult(undefined), null);
    assert.equal(toLikesCount("12"), 12);
    assert.equal(toLikesCount(12.0), 12);
    assert.equal(toLikesCount("10.00"), 10);
    assert.equal(toLikesCount(-3), 0);
    assert.equal(toLikesCount(undefined), 0);
  });
});

describe("like button rendering", () => {
  const React = appRequire("react");
  const { renderToStaticMarkup } = appRequire("react-dom/server");
  const mutations = [];
  const { Liker } = createLoader({
    "@/componets/atoms": {
      Icon: () => null,
      Button: ({ children }) => React.createElement("button", null, children)
    },
    "@apollo/client": {
      ...appRequire("@apollo/client"),
      useMutation: (document) => {
        mutations.push(document);
        return [async () => answer(0)];
      }
    },
    "next-intl": { useTranslations: () => (key) => key },
    "@/hooks": { useStores: () => ({ favorites: { sync: () => {} } }) },
    "react-hot-toast": { __esModule: true, default: { success: () => {} } },
    "@/utils/variables": { localStorageKeys: { likes: KEY } }
  })(resolve(src, "componets/molecules/Liker/index.tsx"));

  test("shows the stored count and uses the delta mutation", () => {
    const html = renderToStaticMarkup(
      React.createElement(Liker, { likes: "11", odId: 42, id: "1" })
    );
    assert.match(html, />11<\/span><\/button>$/);
    assert.equal(print(mutations[0]), changeQuery);
  });
});

describe("GraphQL allowlist for likes", () => {
  test("accepts a delta of 1 or -1 for one product", () => {
    assert.equal(
      isAllowedGraphqlRequest(changeQuery, { odId: 42, delta: 1 }),
      true
    );
    assert.equal(
      isAllowedGraphqlRequest(changeQuery, { odId: 42, delta: -1 }),
      true
    );
    const withTypename = changeQuery.replace(
      "likes",
      "likes\n      __typename"
    );
    assert.equal(
      isAllowedGraphqlRequest(withTypename, { odId: 42, delta: 1 }),
      true
    );
  });

  const invalidVariables = [
    ["a zero delta", { odId: 42, delta: 0 }],
    ["a delta of 2", { odId: 42, delta: 2 }],
    ["a delta of -2", { odId: 42, delta: -2 }],
    ["a fractional delta", { odId: 42, delta: 0.5 }],
    ["a string delta", { odId: 42, delta: "1" }],
    ["a missing delta", { odId: 42 }],
    ["a missing odId", { delta: 1 }],
    ["a string odId", { odId: "42", delta: 1 }],
    ["a negative odId", { odId: -1, delta: 1 }],
    ["an absolute count", { odId: 42, delta: 1, likes: 11 }],
    ["a data object", { odId: 42, delta: 1, data: { likes: 11 } }]
  ];
  for (const [name, variables] of invalidVariables) {
    test(`rejects ${name}`, () => {
      assert.equal(isAllowedGraphqlRequest(changeQuery, variables), false);
    });
  }

  test("rejects the absolute likes mutation", () => {
    const absolute = `mutation UpdateProductLikes($odId: Int!, $data: ProductInput!) {
      updateProductByOdId(odId: $odId, data: $data) { data { attributes { likes } } }
    }`;
    assert.equal(
      isAllowedGraphqlRequest(absolute, { odId: 42, data: { likes: 9 } }),
      false
    );
  });

  test("rejects other fields on the delta mutation", () => {
    const wider = changeQuery.replace("likes", "likes\n      odId");
    assert.equal(isAllowedGraphqlRequest(wider, { odId: 42, delta: 1 }), false);
  });

  test("only the likes mutation is rate limited", () => {
    assert.equal(
      findAllowedGraphqlOperation(changeQuery, { odId: 42, delta: 1 })
        .rateLimited,
      true
    );
    assert.equal(
      findAllowedGraphqlOperation(print(GET_TOP_PRODUCTS_QUERY), {
        pageSize: 48
      }).rateLimited,
      undefined
    );
  });
});

describe("GraphQL proxy", () => {
  let clientIp = "1.2.3.4";
  mocks.set("@/utils/helpers/getClientIp", { getClientIp: () => clientIp });
  const { POST } = load(resolve(src, "app/api/graphql/route.ts"));
  const forwarded = [];
  globalThis.fetch = async (url, init) => {
    forwarded.push(JSON.parse(init.body));
    return new Response(JSON.stringify(answer(1)), { status: 200 });
  };
  const post = (body) =>
    POST(
      new NextRequest("http://localhost/api/graphql", {
        method: "POST",
        body: JSON.stringify(body)
      })
    );

  test("forwards a valid like and limits repeated likes per visitor", async () => {
    clientIp = "10.0.0.1";
    const body = { query: changeQuery, variables: { odId: 42, delta: 1 } };
    for (let index = 0; index < 30; index += 1) {
      assert.equal((await post(body)).status, 200);
    }
    const blocked = await post(body);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("Retry-After")) > 0);
    assert.equal(forwarded.length, 30);
    assert.deepEqual(forwarded[0].variables, { odId: 42, delta: 1 });

    clientIp = "10.0.0.2";
    assert.equal((await post(body)).status, 200);
  });

  test("does not limit read queries", async () => {
    clientIp = "10.0.0.1";
    const response = await post({
      query: print(GET_TOP_PRODUCTS_QUERY),
      variables: { pageSize: 48 }
    });
    assert.equal(response.status, 200);
  });

  test("refuses an absolute likes write before it reaches Strapi", async () => {
    clientIp = "10.0.0.3";
    const before = forwarded.length;
    const response = await post({
      query: changeQuery,
      variables: { odId: 42, delta: -5 }
    });
    assert.equal(response.status, 403);
    assert.equal(forwarded.length, before);
  });
});
