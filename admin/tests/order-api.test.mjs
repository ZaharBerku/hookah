import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import {
  CANCELLED,
  CONFIRMED,
  DONE,
  ORDER_UID,
  PROCESSING,
  SHIPPED,
  assertRejected,
  captureErrorLogs,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const addDeliveryFields = require("../database/migrations/2026.12.11T00.00.00.000.add-order-delivery-fields.js");
const {
  NOTIFY_CLAIM_TTL_MS,
  claimOrderNotification,
  markOrderNotified,
} = require("../src/api/order/utils/order-notification.js");

const CREATE_ORDER_MUTATION = `
  mutation CreateOrder($data: OrderInput!) {
    createOrder(data: $data) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          status: orderStatus
          order
          department
          deliveryType
          street
          house
          apartment
          promocode
          promocodeDiscount
          notifiedAt
          publishedAt
        }
      }
    }
  }
`;

const GET_ORDER_PRODUCTS_QUERY = `
  query GetOrderProducts($locale: I18NLocaleCode!, $compositeIds: [String]!) {
    products: products_connection(
      locale: $locale
      filters: { compositeId: { in: $compositeIds } }
      sort: "compositeId:asc"
      pagination: { limit: 100 }
    ) {
      data {
        id
        attributes {
          compositeId
          odId
          name
          numberOf
        }
      }
    }
  }
`;

const GET_ORDER_BY_KEY_QUERY = `
  query GetOrderByKey($key: String!) {
    orders: orders_connection(
      filters: { idempotencyKey: { eq: $key } }
      pagination: { limit: 1 }
    ) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          department
          deliveryType
          street
          house
          apartment
          order
          promocode
          promocodeDiscount
          requestHash
          stockReserved
          notifiedAt
          status: orderStatus
          createdAt
        }
      }
    }
  }
`;

const GET_ORDER_BY_DOCUMENT_ID_QUERY = `
  query GetOrderByDocumentId($documentId: ID!) {
    orders: orders_connection(
      filters: { documentId: { eq: $documentId } }
      pagination: { limit: 1 }
    ) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          department
          deliveryType
          street
          house
          apartment
          order
          promocode
          promocodeDiscount
          stockReserved
          notifiedAt
          notifyClaimedAt
          postedAt
          status: orderStatus
          createdAt
        }
      }
    }
  }
`;

const GET_UNNOTIFIED_ORDERS_QUERY = `
  query GetUnnotifiedOrders($limit: Int!) {
    orders: orders_connection(
      filters: {
        notifiedAt: { null: true }
        stockReserved: { eq: true }
        idempotencyKey: { notNull: true }
        orderStatus: { eq: "В обробці" }
      }
      sort: "createdAt:asc"
      pagination: { limit: $limit }
    ) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          department
          deliveryType
          street
          house
          apartment
          order
          promocode
          promocodeDiscount
          notifiedAt
          notifyClaimedAt
        }
      }
    }
  }
`;

const STOREFRONT_PERMISSIONS = [
  "api::order.order.find",
  "api::order.order.create",
  "api::order.order.claimNotification",
  "api::order.order.markNotified",
  "api::product.product.find",
];

let app;
let strapi;
let f;
let storefrontToken;
let readOnlyToken;
let admin;

const createContentApiToken = async (permissions) =>
  (
    await strapi.service("admin::api-token-content-api").create({
      name: `token-${randomUUID()}`,
      description: "",
      type: "custom",
      lifespan: null,
      permissions,
    })
  ).accessKey;

const createAdmin = async () => {
  const roles = strapi.service("admin::role");
  await roles.createRolesIfNoneExist();
  const superAdmin = await roles.getSuperAdmin();
  const email = `admin-${randomUUID()}@example.com`;
  const password = "Test-password-123";
  const user = await strapi.service("admin::user").create({
    email,
    firstname: "Test",
    lastname: "Admin",
    password,
    isActive: true,
    roles: [superAdmin.id],
  });
  return {
    user: await strapi.db
      .query("admin::user")
      .findOne({ where: { id: user.id }, populate: ["roles"] }),
    email,
    password,
  };
};

const request = async (path, { token, method = "POST", body } = {}) => {
  const response = await fetch(`${app.url}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, body: json, text };
};

const graphql = async (query, variables, token = storefrontToken) => {
  const { status, body } = await request("/graphql", {
    token,
    body: { query, variables },
  });
  assert.equal(status, 200, JSON.stringify(body));
  return body;
};

const errorDetails = (response) =>
  response.errors?.[0]?.extensions?.error?.details;

/** The text of a part the way every sender writes it: the second line names the order and the part. */
const postText = (order, part = 1, total = 1) =>
  `${part === 1 ? `🔄 ${PROCESSING}` : ""}\n    № ${order.id}${total > 1 ? ` (${part}/${total})` : ""}\nКлієнт`;

let phoneSequence = 1000000;

const storefrontOrder = (items, extra = {}) => ({
  name: "Taras",
  lastName: "Shevchenko",
  phoneNumber: `+38050${phoneSequence++}`,
  address: "Kyiv",
  department: "Branch 1",
  order: items,
  promocode: null,
  idempotencyKey: `key-${randomUUID()}`,
  requestHash: "hash",
  publishedAt: new Date().toISOString(),
  ...extra,
});

before(async () => {
  app = await startStrapi({
    name: "order_api",
    listen: true,
    env: { MCP_ENABLED: "true" },
  });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  storefrontToken = await createContentApiToken(STOREFRONT_PERMISSIONS);
  readOnlyToken = await createContentApiToken([
    "api::order.order.find",
    "api::order.order.create",
  ]);
  admin = await createAdmin();
});
after(() => app?.stop());

describe("storefront GraphQL with the API token", () => {
  test("the storefront checkout runs end to end and moves stock once on every row", async () => {
    const bamboo = await f.catalog.bamboo();
    const coal = await f.catalog.coal();
    const products = await graphql(GET_ORDER_PRODUCTS_QUERY, {
      locale: "uk",
      compositeIds: [bamboo.compositeId, coal.compositeId],
    });
    assert.equal(products.errors, undefined, JSON.stringify(products.errors));
    const found = products.data.products.data;
    assert.equal(found.length, 2);
    const items = found.map(({ id, attributes }) => ({
      id,
      compositeId: attributes.compositeId,
      odId: attributes.odId ?? null,
      quantity: attributes.compositeId === bamboo.compositeId ? 2 : 1,
    }));
    const data = storefrontOrder(items);
    const created = await graphql(CREATE_ORDER_MUTATION, { data });
    assert.equal(created.errors, undefined, JSON.stringify(created.errors));
    const order = created.data.createOrder.data;
    assert.match(String(order.id), /^\d+$/);
    const row = await strapi.db.query("api::order.order").findOne({ where: { id: order.id }, select: ["documentId"] });
    assert.ok(row.documentId);
    assert.equal(order.attributes.documentId, row.documentId);
    assert.equal(order.attributes.status, "V_obrobczi");
    assert.equal(order.attributes.promocodeDiscount, 0);
    assert.equal(order.attributes.deliveryType, null);
    assert.equal(order.attributes.department, "Branch 1");
    assert.deepEqual(
      order.attributes.order.map((item) => [
        item.compositeId,
        item.quantity,
        item.name,
      ]),
      [
        [bamboo.compositeId, 2, "Bamboo"],
        [coal.compositeId, 1, "Coal"],
      ].sort((a, b) => (a[0] < b[0] ? -1 : 1))
    );
    assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);

    const lookup = await graphql(GET_ORDER_BY_KEY_QUERY, {
      key: data.idempotencyKey,
    });
    assert.equal(lookup.errors, undefined, JSON.stringify(lookup.errors));
    const [stored] = lookup.data.orders.data;
    assert.equal(String(stored.id), String(order.id));
    assert.equal(stored.attributes.documentId, row.documentId);
    assert.equal(stored.attributes.stockReserved, true);
    assert.equal(stored.attributes.status, "V_obrobczi");
    assert.equal(stored.attributes.requestHash, "hash");
    assert.ok(Number.isFinite(Date.parse(stored.attributes.createdAt)));

    const unnotified = async () =>
      (
        await graphql(GET_UNNOTIFIED_ORDERS_QUERY, { limit: 100 })
      ).data.orders.data.map((row) => String(row.id));
    assert.ok((await unnotified()).includes(String(order.id)));

    const claim = await request(`/api/orders/${order.id}/claim-notification`, {
      token: storefrontToken,
    });
    assert.equal(claim.status, 200);
    assert.deepEqual(claim.body, {
      data: { id: Number(order.id), claimed: true, notified: false },
    });
    const second = await request(`/api/orders/${order.id}/claim-notification`, {
      token: storefrontToken,
    });
    assert.deepEqual(second.body.data, {
      id: Number(order.id),
      claimed: false,
      notified: false,
    });
    const unnotifiedRows = (
      await graphql(GET_UNNOTIFIED_ORDERS_QUERY, { limit: 100 })
    ).data.orders.data;
    const claimed = unnotifiedRows.find(
      (row) => String(row.id) === String(order.id)
    );
    assert.ok(Number.isFinite(Date.parse(claimed.attributes.notifyClaimedAt)));
    assert.equal(claimed.attributes.documentId, row.documentId);

    const mark = await request(`/api/orders/${order.id}/mark-notified`, {
      token: storefrontToken,
    });
    assert.deepEqual(mark.body, {
      data: { id: Number(order.id), marked: true },
    });
    assert.equal((await unnotified()).includes(String(order.id)), false);
  });

  test("the storefront reads one order by document id with its post time and status", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
    const read = async () => {
      const lookup = await graphql(GET_ORDER_BY_DOCUMENT_ID_QUERY, { documentId: order.documentId });
      assert.equal(lookup.errors, undefined, JSON.stringify(lookup.errors));
      return lookup.data.orders.data;
    };

    const [fresh] = await read();
    assert.equal(String(fresh.id), String(order.id));
    assert.equal(fresh.attributes.documentId, order.documentId);
    assert.equal(fresh.attributes.status, "V_obrobczi");
    assert.equal(fresh.attributes.postedAt, null);
    assert.equal(fresh.attributes.stockReserved, true);

    const mark = await request(`/api/orders/${order.id}/mark-notified`, {
      token: storefrontToken,
      body: { posts: [{ messageId: 987001, text: postText(order) }] },
    });
    assert.equal(mark.status, 200, JSON.stringify(mark.body));
    await f.updateOrder(order, { orderStatus: SHIPPED });

    const [posted] = await read();
    assert.ok(Number.isFinite(Date.parse(posted.attributes.postedAt)));
    assert.equal(posted.attributes.status, "Vidpravleno");

    const unknown = await graphql(GET_ORDER_BY_DOCUMENT_ID_QUERY, { documentId: "nosuchdocument" });
    assert.equal(unknown.errors, undefined, JSON.stringify(unknown.errors));
    assert.deepEqual(unknown.data.orders.data, []);
  });

  test("a courier order keeps its delivery type and address", async () => {
    const coal = await f.catalog.coal();
    const courier = storefrontOrder([{ compositeId: coal.compositeId, quantity: 1 }], {
      department: null,
      deliveryType: "courier",
      street: "Khreshchatyk",
      house: "22",
      apartment: "5",
    });
    const created = await graphql(CREATE_ORDER_MUTATION, { data: courier });
    assert.equal(created.errors, undefined, JSON.stringify(created.errors));
    const { attributes } = created.data.createOrder.data;
    assert.deepEqual(
      [attributes.deliveryType, attributes.street, attributes.house, attributes.apartment, attributes.department],
      ["courier", "Khreshchatyk", "22", "5", null]
    );
    const [stored] = (await graphql(GET_ORDER_BY_KEY_QUERY, { key: courier.idempotencyKey })).data.orders.data;
    assert.equal(stored.attributes.deliveryType, "courier");
    assert.equal(stored.attributes.street, "Khreshchatyk");
    const unnotified = (await graphql(GET_UNNOTIFIED_ORDERS_QUERY, { limit: 100 })).data.orders.data.find(
      (row) => String(row.id) === String(created.data.createOrder.data.id)
    );
    assert.equal(unnotified.attributes.house, "22");

    const orders = await f.orderCount();
    const unknown = await request("/graphql", {
      token: storefrontToken,
      body: {
        query: CREATE_ORDER_MUTATION,
        variables: {
          data: storefrontOrder([{ compositeId: coal.compositeId, quantity: 1 }], { deliveryType: "drone" }),
        },
      },
    });
    assert.equal(unknown.status, 400);
    assert.match(unknown.text, /ENUM_ORDER_DELIVERYTYPE/);
    assert.equal(await f.orderCount(), orders);
  });

  test("every order status reads back with its GraphQL enum name and filters by its label", async () => {
    const coal = await f.catalog.coal(3);
    const created = [];
    for (const label of [PROCESSING, CANCELLED, CONFIRMED, DONE]) {
      const data = storefrontOrder([
        { compositeId: coal.compositeId, quantity: 1 },
      ]);
      await graphql(CREATE_ORDER_MUTATION, { data });
      const [row] = await f
        .orders()
        .where("idempotency_key", data.idempotencyKey);
      if (label !== PROCESSING) {
        await f.updateOrder(
          { documentId: row.document_id },
          { orderStatus: label }
        );
      }
      created.push({ label, key: data.idempotencyKey, id: String(row.id) });
    }
    const read = await graphql(
      `
        query ($keys: [String]!) {
          orders: orders_connection(
            filters: { idempotencyKey: { in: $keys } }
            sort: "id:asc"
          ) {
            data {
              id
              attributes {
                orderStatus
                stockReserved
              }
            }
          }
        }
      `,
      { keys: created.map(({ key }) => key) }
    );
    assert.equal(read.errors, undefined, JSON.stringify(read.errors));
    assert.deepEqual(
      read.data.orders.data.map(({ attributes }) => [
        attributes.orderStatus,
        attributes.stockReserved,
      ]),
      [
        ["V_obrobczi", true],
        ["Skasovano", false],
        ["Pidtverdzheno", true],
        ["Vikonano", true],
      ]
    );
    const lookup = await graphql(GET_ORDER_BY_KEY_QUERY, {
      key: created[1].key,
    });
    assert.equal(lookup.data.orders.data[0].attributes.status, "Skasovano");
    for (const { label, key, id } of created) {
      const filtered = await graphql(
        `
          query ($keys: [String]!, $label: String!) {
            orders: orders_connection(
              filters: {
                idempotencyKey: { in: $keys }
                orderStatus: { eq: $label }
              }
            ) {
              data {
                id
              }
            }
          }
        `,
        { keys: created.map((order) => order.key), label }
      );
      assert.equal(filtered.errors, undefined, JSON.stringify(filtered.errors));
      assert.deepEqual(
        filtered.data.orders.data.map((order) => String(order.id)),
        [id],
        `${label} ${key}`
      );
    }
    assert.deepEqual(await f.stock(coal), [0, 0, 0, 0]);
  });

  test("errors keep the codes and details the storefront reads", async () => {
    const coal = await f.catalog.coal();
    const orders = await f.orderCount();
    const short = await graphql(CREATE_ORDER_MUTATION, {
      data: storefrontOrder([
        { compositeId: coal.compositeId, quantity: 3 },
        { compositeId: "unknown", quantity: 1 },
      ]),
    });
    assert.equal(errorDetails(short).code, "OUT_OF_STOCK");
    assert.deepEqual(errorDetails(short).items, [
      {
        compositeId: coal.compositeId,
        odId: coal.odId,
        name: "Coal",
        requested: 3,
        available: 2,
      },
      {
        compositeId: "unknown",
        odId: null,
        name: null,
        requested: 1,
        available: 0,
        missing: true,
      },
    ]);
    const promocode = await graphql(CREATE_ORDER_MUTATION, {
      data: storefrontOrder([{ compositeId: coal.compositeId, quantity: 1 }], {
        promocode: "MISSING",
      }),
    });
    assert.equal(errorDetails(promocode).code, "PROMOCODE_INVALID");
    const invalid = await graphql(CREATE_ORDER_MUTATION, {
      data: storefrontOrder([{ compositeId: coal.compositeId, quantity: 21 }]),
    });
    assert.equal(errorDetails(invalid).code, "INVALID_ORDER");
    const savepoint = strapi.db.savepoint;
    strapi.db.savepoint = () =>
      Promise.reject(Object.assign(new Error("busy"), { code: "55P03" }));
    let busy;
    try {
      busy = await graphql(CREATE_ORDER_MUTATION, {
        data: storefrontOrder([{ compositeId: coal.compositeId, quantity: 1 }]),
      });
    } finally {
      strapi.db.savepoint = savepoint;
    }
    assert.equal(errorDetails(busy).code, "STOCK_BUSY");
    assert.equal(await f.orderCount(), orders);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  });

  test(
    "a create whose commit the database rejects answers busy, not created",
    {
      skip:
        dialect !== "postgres" &&
        "ending the order's connection needs Postgres",
    },
    async () => {
      const coal = await f.catalog.coal();
      const data = storefrontOrder([
        { compositeId: coal.compositeId, quantity: 1 },
      ]);
      const orders = await f.orderCount();
      const unsubscribe = strapi.db.lifecycles.subscribe({
        models: [ORDER_UID],
        async afterCreate() {
          await strapi.db.transaction(async ({ trx }) => {
            const { rows } = await trx.raw("select pg_backend_pid() as pid");
            await f.db.raw("select pg_terminate_backend(?)", [rows[0].pid]);
          });
        },
      });
      const logs = captureErrorLogs(strapi);
      let created;
      try {
        created = await graphql(CREATE_ORDER_MUTATION, { data });
      } finally {
        unsubscribe();
        logs.restore();
      }
      assert.equal(created.data?.createOrder ?? null, null);
      assert.equal(errorDetails(created).code, "STOCK_BUSY");
      assert.equal(logs.logged.length, 1);
      assert.match(String(logs.logged[0][0]), /did not commit/);
      assert.equal(await f.orderCount(), orders);
      assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
      const lookup = await graphql(GET_ORDER_BY_KEY_QUERY, {
        key: data.idempotencyKey,
      });
      assert.equal(lookup.data.orders.data.length, 0);
      const retried = await graphql(CREATE_ORDER_MUTATION, { data });
      assert.equal(retried.errors, undefined, JSON.stringify(retried.errors));
      assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
    }
  );

  test(
    "a retry with the same key during a slow create waits for it and then finds the first order",
    {
      skip:
        dialect !== "postgres" && "holding a product row lock needs Postgres",
    },
    async () => {
      const coal = await f.catalog.coal();
      const data = storefrontOrder([
        { compositeId: coal.compositeId, quantity: 1 },
      ]);
      const waiting = async (count) => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const { rows } = await f.db.raw(
            "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()"
          );
          if (rows[0].n >= count) return;
          await new Promise((done) => setTimeout(done, 5));
        }
        throw new Error(`fewer than ${count} requests waited for a lock`);
      };
      const holder = await f.db.transaction();
      await holder(strapi.db.metadata.get("api::product.product").tableName)
        .where("document_id", coal.documentId)
        .forUpdate()
        .select("id");
      let first;
      let second;
      try {
        first = graphql(CREATE_ORDER_MUTATION, { data });
        await waiting(1);
        const during = await graphql(GET_ORDER_BY_KEY_QUERY, {
          key: data.idempotencyKey,
        });
        assert.equal(during.data.orders.data.length, 0);
        second = graphql(CREATE_ORDER_MUTATION, { data });
        await waiting(2);
      } finally {
        await holder.rollback();
      }
      const logs = captureErrorLogs(strapi);
      let created;
      let retried;
      try {
        [created, retried] = await Promise.all([first, second]);
      } finally {
        logs.restore();
      }
      assert.equal(created.errors, undefined, JSON.stringify(created.errors));
      assert.ok(retried.errors?.length, JSON.stringify(retried.data));
      assert.equal(
        [
          "OUT_OF_STOCK",
          "PROMOCODE_INVALID",
          "INVALID_ORDER",
          "STOCK_BUSY",
        ].includes(errorDetails(retried)?.code),
        false,
        JSON.stringify(retried.errors)
      );
      const lookup = await graphql(GET_ORDER_BY_KEY_QUERY, {
        key: data.idempotencyKey,
      });
      assert.equal(lookup.data.orders.data.length, 1);
      assert.equal(
        String(lookup.data.orders.data[0].id),
        String(created.data.createOrder.data.id)
      );
      assert.equal(lookup.data.orders.data[0].attributes.stockReserved, true);
      assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
    }
  );

  test("a repeated idempotency key is refused and the lookup finds the first order", async () => {
    const coal = await f.catalog.coal();
    const data = storefrontOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const first = await graphql(CREATE_ORDER_MUTATION, { data });
    const results = await Promise.all(
      Array.from({ length: 3 }, () => graphql(CREATE_ORDER_MUTATION, { data }))
    );
    for (const result of results) {
      assert.ok(result.errors?.length, JSON.stringify(result.data));
      assert.notEqual(errorDetails(result)?.code, "OUT_OF_STOCK");
    }
    const lookup = await graphql(GET_ORDER_BY_KEY_QUERY, {
      key: data.idempotencyKey,
    });
    assert.equal(lookup.data.orders.data.length, 1);
    assert.equal(
      String(lookup.data.orders.data[0].id),
      String(first.data.createOrder.data.id)
    );
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
  });

  test("a draft-only product and a draft price never reach a GraphQL order", async () => {
    const bamboo = await f.catalog.bamboo();
    await strapi.documents("api::product.product").update({
      documentId: bamboo.documentId,
      locale: "uk",
      data: { price: 1 },
    });
    const draft = await f.createProduct({
      name: "Draft",
      stock: 5,
      publish: false,
    });
    const refused = await graphql(CREATE_ORDER_MUTATION, {
      data: storefrontOrder([{ compositeId: draft.compositeId, quantity: 1 }]),
    });
    assert.equal(errorDetails(refused).code, "OUT_OF_STOCK");
    assert.equal(errorDetails(refused).items[0].missing, true);
    const created = await graphql(CREATE_ORDER_MUTATION, {
      data: storefrontOrder([{ compositeId: bamboo.compositeId, quantity: 1 }]),
    });
    assert.equal(created.data.createOrder.data.attributes.order[0].price, 300);
    assert.deepEqual(await f.stock(draft), [5]);
    assert.deepEqual(await f.stock(bamboo), [4, 4, 4, 4]);
  });
});

describe("notification routes by numeric order id", () => {
  test("the routes validate the id and answer with the claim and mark state", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const post = (path) => request(path, { token: storefrontToken });
    assert.equal((await post("/api/orders/abc/mark-notified")).status, 400);
    assert.equal((await post("/api/orders/0/mark-notified")).status, 400);
    assert.equal((await post("/api/orders/x/claim-notification")).status, 400);
    const unknownMark = await post("/api/orders/999999/mark-notified");
    assert.equal(unknownMark.status, 404);
    const unknownClaim = await post("/api/orders/999999/claim-notification");
    assert.equal(unknownClaim.status, 404);
    assert.equal(unknownClaim.body.error.details.code, "ORDER_NOT_FOUND");
    assert.deepEqual(
      (await post(`/api/orders/${order.id}/mark-notified`)).body,
      {
        data: { id: order.id, marked: true },
      }
    );
    assert.deepEqual(
      (await post(`/api/orders/${order.id}/mark-notified`)).body,
      {
        data: { id: order.id, marked: false },
      }
    );
    assert.deepEqual(
      (await post(`/api/orders/${order.id}/claim-notification`)).body,
      {
        data: { id: order.id, claimed: false, notified: true },
      }
    );
  });

  test("mark-notified stores the posts of the order", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const path = `/api/orders/${order.id}/mark-notified`;
    const posts = [{ messageId: 4101, text: postText(order) }];
    const first = await request(path, {
      token: storefrontToken,
      body: { posts },
    });
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(first.body, {
      data: { id: order.id, marked: true, posts: 1 },
    });
    const stored = await strapi.db
      .query("api::order-post.order-post")
      .findMany({ where: { channelMessageId: 4101 }, populate: { order: true } });
    assert.equal(stored.length, 1);
    assert.equal(stored[0].order.id, order.id);
    assert.equal(stored[0].header, "🔄 В обробці");

    const second = await request(path, {
      token: storefrontToken,
      body: { posts },
    });
    assert.deepEqual(second.body, {
      data: { id: order.id, marked: false, posts: 1 },
    });
  });

  test("mark-notified refuses malformed or incomplete posts and leaves the order unnotified", async () => {
    const bad = {
      "too many posts without display data": (text) => Array.from({ length: 11 }, (_, i) => ({ messageId: 4300 + i, text: text(i + 1, 11) })),
      "a negative message ID": (text) => [{ messageId: -5, text: text() }],
      "a message ID of 0": (text) => [{ messageId: 0, text: text() }],
      "a fractional message ID": (text) => [{ messageId: 1.5, text: text() }],
      "a message ID in a string": (text) => [{ messageId: "7", text: text() }],
      "an empty text": () => [{ messageId: 4202, text: "" }],
      "a text over the limit": (text) => [{ messageId: 4203, text: text().padEnd(16385, "x") }],
      "a text that is no string": () => [{ messageId: 4204, text: 5 }],
      "a post that is no object": (text) => [{ messageId: 4201, text: text(1, 2) }, null],
      "no posts": () => [],
      "no list": () => "nope",
      "the first part only": (text) => [{ messageId: 4204, text: text(1, 2) }],
      "the parts in another order": (text) => [{ messageId: 4201, text: text(2, 2) }, { messageId: 4204, text: text(1, 2) }],
      "a part twice": (text) => [{ messageId: 4201, text: text(1, 2) }, { messageId: 4204, text: text(1, 2) }],
      "two whole orders": (text) => [{ messageId: 4201, text: text() }, { messageId: 4204, text: text() }],
      "a fraction of one part": (text, mark) => [{ messageId: 4204, text: text().replace(mark, `${mark} (1/1)`) }],
      "a broken fraction": (text, mark) => [{ messageId: 4204, text: text().replace(mark, `${mark} (1/x)`) }],
      "no order number": (text, mark) => [{ messageId: 4204, text: text().replace(mark, "") }],
      "the number of another order": (text, mark) => [{ messageId: 4204, text: text().replace(mark, "№ 9999999") }],
      "the number one line lower": (text, mark) => [{ messageId: 4204, text: text().replace(mark, `\n    ${mark}`) }],
      "a wrong number above the right one": (text, mark) => [{ messageId: 4204, text: text().replace(mark, `№ 9999999 (1/x)\n    ${mark}`) }],
    };
    for (const [label, build] of Object.entries(bad)) {
      const coal = await f.catalog.coal();
      const order = await f.createOrder([
        { compositeId: coal.compositeId, quantity: 1 },
      ]);
      const posts = build((part, total) => postText(order, part, total), `№ ${order.id}`);
      const response = await request(`/api/orders/${order.id}/mark-notified`, {
        token: storefrontToken,
        body: { posts },
      });
      assert.equal(response.status, 400, label);
      assert.equal(response.body.error.message, "Posts are invalid", label);
      const row = await f.orderRow(order);
      assert.deepEqual([row.notified_at, row.posted_at], [null, null], label);
    }
    assert.equal(
      await strapi.db
        .query("api::order-post.order-post")
        .count({ where: { channelMessageId: { $in: [4201, 4202, 4203, 4204, 4300] } } }),
      0
    );

    const unknown = await request("/api/orders/999999/mark-notified", {
      token: storefrontToken,
      body: { posts: "nope" },
    });
    assert.equal(unknown.status, 404);
  });

  test("only an empty request silences an order, any other body without posts is refused", async () => {
    const coal = await f.catalog.coal(20);
    const newOrder = () => f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
    const mark = (order, body) =>
      request(`/api/orders/${order.id}/mark-notified`, { token: storefrontToken, body });
    const order = await newOrder();
    const posts = [{ messageId: 4601, text: postText(order) }];
    const delivery = { version: 1, owner: "o".repeat(16), outcome: "not-sent" };
    for (const body of [
      { post: posts }, { delivery }, { posts, delivery }, { posts: null }, [], [{}], { silence: true },
    ]) {
      const response = await mark(order, body);
      const label = JSON.stringify(body);
      assert.equal(response.status, 400, label);
      const row = await f.orderRow(order);
      assert.deepEqual([row.notified_at, row.posted_at], [null, null], label);
    }
    for (const body of [undefined, {}]) {
      const silenced = await newOrder();
      const response = await mark(silenced, body);
      assert.deepEqual(response.body, { data: { id: silenced.id, marked: true } });
    }
  });

  test("mark-notified registers a batch as a whole or not at all", async () => {
    const coal = await f.catalog.coal();
    const [owner, order] = [
      await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]),
      await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]),
    ];
    const mark = (target, posts) =>
      request(`/api/orders/${target.id}/mark-notified`, { token: storefrontToken, body: { posts } });
    const taken = { messageId: 4252, text: postText(owner) };
    assert.equal((await mark(owner, [taken])).status, 200);
    const response = await mark(order, [
      { messageId: 4251, text: postText(order, 1, 2) },
      { messageId: taken.messageId, text: postText(order, 2, 2) },
    ]);
    assert.equal(response.status, 409, response.text);
    const row = await f.orderRow(order);
    assert.deepEqual([row.notified_at, row.posted_at], [null, null]);
    assert.equal(
      await strapi.db.query("api::order-post.order-post").count({ where: { channelMessageId: 4251 } }),
      0
    );
  });

  test("mark-notified accepts a post source longer than the Telegram text limit", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const text = `${postText(order)}\n${"&amp;".repeat(1000)}`.slice(0, 5000);
    const response = await request(`/api/orders/${order.id}/mark-notified`, {
      token: storefrontToken,
      body: { posts: [{ messageId: 4401, text }] },
    });
    assert.equal(response.status, 200, response.text);
    assert.deepEqual(response.body, {
      data: { id: order.id, marked: true, posts: 1 },
    });
    const stored = await strapi.db
      .query("api::order-post.order-post")
      .findOne({ where: { channelMessageId: 4401 } });
    assert.equal(stored.text.length, 5000);
    assert.equal(stored.text, text);
  });

  test("mark-notified with posts refreshes the header of an order whose status already changed", async () => {
    const edits = [];
    const config = strapi.config.get("order-telegram");
    strapi.config.set("order-telegram", {
      ...config,
      botToken: "test-token",
      channelId: "-1001234567890",
    });
    strapi.orderTelegramClient = {
      async call(method, params) {
        if (method === "editMessageText") edits.push(params);
        return true;
      },
    };
    try {
      const coal = await f.catalog.coal();
      const changed = await f.createOrder([
        { compositeId: coal.compositeId, quantity: 1 },
      ]);
      await f.updateOrder(changed, { orderStatus: SHIPPED });
      const fresh = await f.createOrder([
        { compositeId: coal.compositeId, quantity: 1 },
      ]);
      const settle = () => strapi.db.settleTransactionHooks();
      await settle();
      edits.length = 0;

      for (const [order, messageId] of [[changed, 4501], [fresh, 4502]]) {
        const response = await request(`/api/orders/${order.id}/mark-notified`, {
          token: storefrontToken,
          body: { posts: [{ messageId, text: postText(order) }] },
        });
        assert.equal(response.status, 200, response.text);
      }
      await settle();

      assert.equal(edits.length, 1);
      assert.equal(edits[0].message_id, 4501);
      assert.ok(edits[0].text.startsWith(`📦 ${SHIPPED} · адмінка · `), edits[0].text);
    } finally {
      delete strapi.orderTelegramClient;
      strapi.config.set("order-telegram", config);
    }
  });

  test("a token without the notification permissions is refused", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    for (const action of ["claim-notification", "mark-notified"]) {
      const response = await request(`/api/orders/${order.id}/${action}`, {
        token: readOnlyToken,
      });
      assert.equal(response.status, 403, action);
    }
    const anonymous = await request(
      `/api/orders/${order.id}/claim-notification`
    );
    assert.equal(anonymous.status, 401);
    assert.equal((await f.orderRow(order)).notify_claimed_at, null);
  });

  test("marking an order notified sets the timestamp once and runs no update hooks", async () => {
    const bamboo = await f.catalog.bamboo();
    const order = await f.createOrder([
      { compositeId: bamboo.compositeId, quantity: 2 },
    ]);
    const before = await f.orderRow(order);
    let hooks = 0;
    const unsubscribe = strapi.db.lifecycles.subscribe({
      models: [ORDER_UID],
      beforeUpdate: () => {
        hooks += 1;
      },
    });
    try {
      assert.deepEqual(await markOrderNotified(strapi, order.id), {
        found: true,
        marked: true,
      });
      const first = await f.orderRow(order);
      assert.notEqual(first.notified_at, null);
      assert.deepEqual(await markOrderNotified(strapi, order.id), {
        found: true,
        marked: false,
      });
      assert.equal(
        new Date((await f.orderRow(order)).notified_at).getTime(),
        new Date(first.notified_at).getTime()
      );
      await claimOrderNotification(strapi, order.id);
    } finally {
      unsubscribe();
    }
    const after = await f.orderRow(order);
    assert.equal(hooks, 0);
    assert.equal(before.notified_at, null);
    assert.equal(after.status, before.status);
    assert.deepEqual(after.order, before.order);
    assert.equal(Boolean(after.stock_reserved), true);
    assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  });

  test("marking a cancelled order notified does not move stock or status", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    await f.updateOrder(order, { orderStatus: CANCELLED });
    await markOrderNotified(strapi, order.id);
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.equal(await f.isReserved(order), false);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
    assert.deepEqual(await markOrderNotified(strapi, 999999), {
      found: false,
      marked: false,
    });
  });

  test("only one sender can claim a notification until the claim expires", async () => {
    assert.ok(NOTIFY_CLAIM_TTL_MS >= 60 * 1000);
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const now = new Date("2026-01-02T03:04:05.000Z");
    assert.deepEqual(await claimOrderNotification(strapi, order.id, now), {
      found: true,
      claimed: true,
      notified: false,
    });
    const later = new Date(now.getTime() + NOTIFY_CLAIM_TTL_MS - 1000);
    assert.deepEqual(await claimOrderNotification(strapi, order.id, later), {
      found: true,
      claimed: false,
      notified: false,
    });
    const expired = new Date(now.getTime() + NOTIFY_CLAIM_TTL_MS + 1000);
    assert.equal(
      (await claimOrderNotification(strapi, order.id, expired)).claimed,
      true
    );
  });

  test("concurrent claims of one order are granted once", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        request(`/api/orders/${order.id}/claim-notification`, {
          token: storefrontToken,
        })
      )
    );
    assert.equal(
      results.filter((result) => result.body.data.claimed).length,
      1
    );
  });

  test("a notified, unreserved or unknown order cannot be claimed", async () => {
    const coal = await f.catalog.coal();
    const notified = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    await markOrderNotified(strapi, notified.id);
    assert.deepEqual(await claimOrderNotification(strapi, notified.id), {
      found: true,
      claimed: false,
      notified: true,
    });
    const cancelled = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    await f.updateOrder(cancelled, { orderStatus: CANCELLED });
    assert.equal(
      (await claimOrderNotification(strapi, cancelled.id)).claimed,
      false
    );
    assert.deepEqual(await claimOrderNotification(strapi, 999999), {
      found: false,
      claimed: false,
      notified: false,
    });
  });
});

describe("admin edits through the Content Manager and MCP", () => {
  let adminToken;
  let mcpToken;

  before(async () => {
    const login = await request("/admin/login", {
      body: { email: admin.email, password: admin.password },
    });
    assert.equal(login.status, 200, login.text);
    adminToken = login.body.data.token ?? login.body.data.accessToken;
    const token = await strapi.service("admin::api-token-admin").create(
      {
        name: `mcp-${randomUUID()}`,
        description: "",
        lifespan: null,
        adminPermissions: [
          "plugin::content-manager.explorer.read",
          "plugin::content-manager.explorer.create",
          "plugin::content-manager.explorer.update",
        ].map((action) => ({
          action,
          subject: ORDER_UID,
          properties: {},
          conditions: [],
        })),
      },
      admin.user
    );
    mcpToken = token.accessKey;
  });

  const contentManager = (order, body) =>
    request(
      `/content-manager/collection-types/${ORDER_UID}/${order.documentId}`,
      {
        token: adminToken,
        method: "PUT",
        body,
      }
    );

  const mcp = async (method, params, id = 1) => {
    const response = await fetch(`${app.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${mcpToken}`,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const text = await response.text();
    const payload =
      text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5))
        .join("") || text;
    return { status: response.status, body: JSON.parse(payload) };
  };

  const callTool = async (name, args) => {
    await mcp("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "order-tests", version: "0" },
    });
    const { status, body } = await mcp(
      "tools/call",
      { name, arguments: args },
      2
    );
    assert.equal(status, 200, JSON.stringify(body));
    return body.result;
  };

  test("a Content Manager save of the whole form cancels and restores through the stock logic", async () => {
    const bamboo = await f.catalog.bamboo();
    const order = await f.createOrder(
      [{ compositeId: bamboo.compositeId, quantity: 2 }],
      {
        idempotencyKey: `cm-${randomUUID()}`,
      }
    );
    await claimOrderNotification(strapi, order.id);
    await markOrderNotified(strapi, order.id);
    const before = await f.orderRow(order);
    const notifiedAt = new Date(before.notified_at).getTime();
    const claimedAt = new Date(before.notify_claimed_at).getTime();
    const form = {
      name: order.data.name,
      lastName: null,
      address: "Changed address",
      department: null,
      phoneNumber: null,
      order: order.data.order,
      promocode: null,
      promocodeDiscount: 0,
      idempotencyKey: order.data.idempotencyKey,
      requestHash: null,
      stockReserved: false,
      notifiedAt: null,
      notifyClaimedAt: null,
    };
    const cancelled = await contentManager(order, {
      ...form,
      orderStatus: CANCELLED,
    });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.equal(await f.isReserved(order), false);
    assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
    const row = await f.orderRow(order);
    assert.equal(row.address, "Changed address");
    assert.equal(new Date(row.notified_at).getTime(), notifiedAt);
    assert.equal(new Date(row.notify_claimed_at).getTime(), claimedAt);

    const stale = await contentManager(order, { ...form, orderStatus: PROCESSING, statusChangedAt: null });
    assert.equal(stale.status, 409, stale.text);
    assert.match(stale.body.error.message, /reload/i);
    assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
    const restored = await contentManager(order, {
      ...form,
      statusChangedAt: cancelled.body.data.statusChangedAt,
      orderStatus: PROCESSING,
    });
    assert.equal(restored.status, 200, restored.text);
    assert.equal(await f.isReserved(order), true);
    assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);

    const edit = await contentManager(order, {
      ...form,
      statusChangedAt: restored.body.data.statusChangedAt,
      orderStatus: PROCESSING,
      order: [{ ...order.data.order[0], quantity: 1 }],
    });
    assert.equal(edit.status, 400, edit.text);
    assert.equal(edit.body.error.details.code, "INVALID_ORDER");
    const bogus = await contentManager(order, {
      ...form,
      orderStatus: "published",
    });
    assert.equal(bogus.status, 400, bogus.text);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(await f.stock(bamboo), [3, 3, 3, 3]);
  });

  test("a matching status timestamp alone cannot overwrite a newer reason through the Content Manager", async () => {
    const product = await f.catalog.bamboo();
    const order = await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]);
    const { statusChangedAt } = await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "client_refused" });
    const version = { status: CANCELLED, at: statusChangedAt, reason: "client_refused" };
    const correction = await contentManager(order, { orderStatusVersion: version, cancelReason: "supplier_out" });
    assert.equal(correction.status, 200, correction.text);
    assert.equal(correction.body.data.cancelReason, "supplier_out");
    const echo = { orderStatus: CANCELLED, statusChangedAt, cancelReason: "client_refused" };
    const unversioned = await contentManager(order, echo);
    assert.equal(unversioned.status, 200, unversioned.text);
    assert.equal(unversioned.body.data.cancelReason, "supplier_out");
    const rename = await contentManager(order, { name: "Renamed", statusChangedAt, cancelReason: "client_refused" });
    assert.equal(rename.status, 200, rename.text);
    assert.equal(rename.body.data.name, "Renamed");
    assert.equal(rename.body.data.cancelReason, "supplier_out");
    const stale = await contentManager(order, { ...echo, orderStatusVersion: version });
    assert.equal(stale.status, 409, stale.text);
    assert.match(stale.body.error.message, /reload/i);
    assert.equal((await f.orderRow(order)).cancel_reason, "supplier_out");
    assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  });

  test("the order form sends only changed fields and conflicts on stale status edits", async () => {
    const { loadNativeFormTransforms } = await import("./support/admin-form.mjs");
    const { transformDocument, handleInvisibleAttributes } = loadNativeFormTransforms();
    const read = (path) => request(path, { token: adminToken, method: "GET" });
    const init = (await read("/content-manager/init")).body.data;
    const schema = init.contentTypes.find((entry) => entry.uid === ORDER_UID);
    const components = Object.fromEntries(init.components.map((entry) => [entry.uid, entry]));
    const bamboo = await f.catalog.bamboo();
    const order = await f.createOrder([{ compositeId: bamboo.compositeId, quantity: 1 }]);
    const open = async () => {
      const result = await read(`/content-manager/collection-types/${ORDER_UID}/${order.documentId}`);
      assert.equal(result.status, 200);
      return transformDocument(schema, components)(result.body.data);
    };
    const { orderPatch } = await import("../src/admin/order-form.mjs");
    const patch = (initialValues, changes) => orderPatch(initialValues, handleInvisibleAttributes(
      { ...initialValues, ...changes }, { schema, components, initialValues }
    ).data);
    const stale = await open();
    await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "supplier_out" });
    const rename = patch(stale, { name: "New name" });
    assert.deepEqual(rename, { name: "New name" });
    assert.equal((await contentManager(order, rename)).status, 200);
    const conflict = await contentManager(order, patch(stale, { orderStatus: SHIPPED }));
    assert.equal(conflict.status, 409, conflict.text);
    const current = await open();
    assert.equal(current.name, "New name");
    assert.equal(current.orderStatus, CANCELLED);
    assert.equal(current.cancelReason, "supplier_out");
    assert.deepEqual(await f.stock(bamboo), [5, 5, 5, 5]);
    const restore = await contentManager(order, patch(current, { orderStatus: PROCESSING }));
    assert.equal(restore.status, 200, restore.text);
    assert.equal(restore.body.data.cancelReason, null);
    assert.deepEqual(await f.stock(bamboo), [4, 4, 4, 4]);
  });

  test("the order form shows the delivery loss read-only and has no control for the stamps of its last command", async () => {
    const form = await request(`/content-manager/content-types/${ORDER_UID}/configuration`, { token: adminToken, method: "GET" });
    assert.equal(form.status, 200, form.text);
    const { metadatas, layouts } = form.body.data.contentType;
    const inForm = layouts.edit.flat().map(({ name }) => name);
    assert.deepEqual([metadatas.deliveryLoss.edit.visible, metadatas.deliveryLoss.edit.editable], [true, false]);
    assert.equal(inForm.includes("deliveryLoss"), true);
    for (const field of ["deliveryLossChangedAt", "deliveryLossMessageId"]) {
      assert.deepEqual([metadatas[field].edit.visible, metadatas[field].edit.editable], [false, false], field);
      assert.deepEqual([metadatas[field].list.searchable, metadatas[field].list.sortable], [false, false], field);
      assert.equal(inForm.includes(field), false, field);
      assert.equal(layouts.list.includes(field), false, field);
    }
  });

  test("an order list saved with two columns gains the delivery loss on upgrade and no stamp of its last command", async () => {
    const service = strapi.plugin("content-manager").service("content-types");
    const contentType = service.findContentType(ORDER_UID);
    const { settings, metadatas, layouts } = await service.findConfiguration(contentType);
    const added = ["deliveryLoss", "deliveryLossChangedAt", "deliveryLossMessageId"];
    try {
      await service.updateConfiguration(contentType, {
        settings,
        metadatas: Object.fromEntries(Object.entries(metadatas).filter(([name]) => !added.includes(name))),
        layouts: {
          list: ["id", "name"],
          edit: layouts.edit.map((row) => row.filter(({ name }) => !added.includes(name))).filter((row) => row.length > 0),
        },
      });
      const saved = await service.findConfiguration(contentType);
      assert.deepEqual(added.filter((name) => name in saved.metadatas), []);
      await service.syncConfigurations();
      const upgraded = await service.findConfiguration(contentType);
      assert.deepEqual(upgraded.layouts.list, ["id", "name", "deliveryLoss"]);
      const inForm = upgraded.layouts.edit.flat().map(({ name }) => name);
      assert.deepEqual(added.filter((name) => inForm.includes(name)), ["deliveryLoss"]);
    } finally {
      await service.updateConfiguration(contentType, { settings, metadatas, layouts });
    }
  });

  test("a number searched in the order list finds an order by its delivery loss, never by the message of its last ↩️", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }], { name: `Searched ${randomUUID()}` });
    await f.orders().where("id", order.id).update({ delivery_loss: 7391, delivery_loss_message_id: "4928156043" });
    const finds = async (query) => {
      const list = await request(
        `/content-manager/collection-types/${ORDER_UID}?page=1&pageSize=100&_q=${query}`,
        { token: adminToken, method: "GET" }
      );
      assert.equal(list.status, 200, list.text);
      return list.body.results.some((row) => row.documentId === order.documentId);
    };
    assert.deepEqual([await finds("7391"), await finds("4928156043"), await finds("92815604")], [true, false, false]);
  });

  test("the Content Manager shows, sorts and filters the order status", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder(
      [{ compositeId: coal.compositeId, quantity: 1 }],
      {
        name: `Listed ${randomUUID()}`,
      }
    );
    await f.updateOrder(order, { orderStatus: CANCELLED });
    const one = await request(
      `/content-manager/collection-types/${ORDER_UID}/${order.documentId}`,
      { token: adminToken, method: "GET" }
    );
    assert.equal(one.status, 200, one.text);
    assert.equal(one.body.data.orderStatus, CANCELLED);
    const list = await request(
      `/content-manager/collection-types/${ORDER_UID}?page=1&pageSize=100&sort=id:DESC`,
      { token: adminToken, method: "GET" }
    );
    const listed = list.body.results.find(
      (row) => row.documentId === order.documentId
    );
    assert.equal(listed.orderStatus, CANCELLED);
    const sorted = async (direction) =>
      (
        await request(
          `/content-manager/collection-types/${ORDER_UID}?page=1&pageSize=100&sort=orderStatus:${direction}`,
          { token: adminToken, method: "GET" }
        )
      ).body.results.map((row) => row.orderStatus);
    const ascending = await sorted("ASC");
    assert.ok(new Set(ascending).size > 1, JSON.stringify(ascending));
    assert.deepEqual(ascending, [...ascending].sort());
    assert.deepEqual(await sorted("DESC"), [...ascending].reverse());
    const filtered = await request(
      `/content-manager/collection-types/${ORDER_UID}?page=1&pageSize=100&filters[$and][0][orderStatus][$eq]=${encodeURIComponent(
        CANCELLED
      )}`,
      { token: adminToken, method: "GET" }
    );
    assert.equal(filtered.status, 200, filtered.text);
    assert.ok(filtered.body.results.length > 0);
    assert.ok(
      filtered.body.results.every((row) => row.orderStatus === CANCELLED)
    );
    assert.ok(
      filtered.body.results.some((row) => row.documentId === order.documentId)
    );
  });

  test("an order created in the Content Manager reserves its stock unless created cancelled", async () => {
    const coal = await f.catalog.coal();
    const create = (orderStatus) =>
      request(`/content-manager/collection-types/${ORDER_UID}`, {
        token: adminToken,
        body: {
          name: "Phone order",
          orderStatus,
          order: [{ compositeId: coal.compositeId, quantity: 1 }],
        },
      });
    const active = await create(PROCESSING);
    assert.equal(active.status, 201, active.text);
    assert.equal(active.body.data.orderStatus, PROCESSING);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
    const cancelled = await create(CANCELLED);
    assert.equal(cancelled.status, 201, cancelled.text);
    assert.equal(cancelled.body.data.orderStatus, CANCELLED);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
    const short = await request(
      `/content-manager/collection-types/${ORDER_UID}`,
      {
        token: adminToken,
        body: {
          name: "Phone order",
          order: [{ compositeId: coal.compositeId, quantity: 5 }],
        },
      }
    );
    assert.equal(short.status, 400, short.text);
    assert.equal(short.body.error.details.code, "OUT_OF_STOCK");
  });

  test("an operator can silence a stuck order by setting notifiedAt by hand", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const handSet = "2026-03-04T05:06:07.000Z";
    await f.updateOrder(order, {
      notifiedAt: handSet,
      notifyClaimedAt: handSet,
    });
    const row = await f.orderRow(order);
    assert.equal(new Date(row.notified_at).toISOString(), handSet);
    assert.equal(row.notify_claimed_at, null);
    assert.deepEqual(await claimOrderNotification(strapi, order.id), {
      found: true,
      claimed: false,
      notified: true,
    });
  });

  test("MCP update_order and create_order go through the same stock logic", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const cancel = await callTool("update_order", {
      documentId: order.documentId,
      data: { orderStatus: CANCELLED },
    });
    assert.notEqual(cancel.isError, true, JSON.stringify(cancel));
    assert.equal(cancel.structuredContent.data.orderStatus, CANCELLED);
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
    const read = await callTool("get_order", { documentId: order.documentId });
    assert.equal(read.structuredContent.data.orderStatus, CANCELLED);
    const listed = await callTool("list_order", {
      pageSize: 100,
      sort: "id:desc",
    });
    assert.equal(
      listed.structuredContent.results.find(
        (row) => row.documentId === order.documentId
      ).orderStatus,
      CANCELLED
    );

    const restore = await callTool("update_order", {
      documentId: order.documentId,
      data: { orderStatus: PROCESSING, stockReserved: false },
    });
    assert.notEqual(restore.isError, true, JSON.stringify(restore));
    assert.equal(await f.isReserved(order), true);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);

    const orders = await f.orderCount();
    const tooMany = await callTool("create_order", {
      data: {
        name: "MCP",
        order: [{ compositeId: coal.compositeId, quantity: 5 }],
      },
    });
    assert.equal(tooMany.isError, true);
    assert.match(JSON.stringify(tooMany), /Not enough stock/);
    assert.equal(await f.orderCount(), orders);

    const created = await callTool("create_order", {
      data: {
        name: "MCP",
        stockReserved: false,
        order: [{ compositeId: coal.compositeId, quantity: 1 }],
      },
    });
    assert.notEqual(created.isError, true, JSON.stringify(created));
    assert.equal(await f.orderCount(), orders + 1);
    assert.deepEqual(await f.stock(coal), [0, 0, 0, 0]);
    const [row] = await f.orders().where("name", "MCP");
    assert.equal(Boolean(row.stock_reserved), true);
  });

  test("field permissions decide who can change the order status in the Content Manager and MCP", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const permissions = (updateFields) => [
      {
        action: "plugin::content-manager.explorer.read",
        subject: ORDER_UID,
        properties: {},
        conditions: [],
      },
      {
        action: "plugin::content-manager.explorer.update",
        subject: ORDER_UID,
        properties: { fields: updateFields },
        conditions: [],
      },
    ];
    const roleToken = async (updateFields) => {
      const role = await strapi
        .service("admin::role")
        .create({ name: `orders-${randomUUID()}`, description: "" });
      await strapi
        .service("admin::role")
        .assignPermissions(role.id, permissions(updateFields));
      const email = `clerk-${randomUUID()}@example.com`;
      const password = "Test-password-123";
      await strapi.service("admin::user").create({
        email,
        firstname: "Order",
        lastname: "Clerk",
        password,
        isActive: true,
        roles: [role.id],
      });
      const login = await request("/admin/login", {
        body: { email, password },
      });
      assert.equal(login.status, 200, login.text);
      return login.body.data.token ?? login.body.data.accessToken;
    };
    const save = (token, body) =>
      request(
        `/content-manager/collection-types/${ORDER_UID}/${order.documentId}`,
        { token, method: "PUT", body }
      );

    const addressOnly = await roleToken(["address"]);
    const limited = await save(addressOnly, {
      address: "Clerk address",
      name: "Renamed by clerk",
      orderStatus: CANCELLED,
    });
    assert.equal(limited.status, 200, limited.text);
    const afterLimited = await f.orderRow(order);
    assert.equal(afterLimited.address, "Clerk address");
    assert.notEqual(afterLimited.name, "Renamed by clerk");
    assert.equal(afterLimited.status, PROCESSING);
    assert.equal(await f.isReserved(order), true);
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);

    const statusEditor = await roleToken(["orderStatus"]);
    const allowed = await save(statusEditor, { orderStatus: CANCELLED });
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);

    const limitedMcp = await strapi.service("admin::api-token-admin").create(
      {
        name: `mcp-address-${randomUUID()}`,
        description: "",
        lifespan: null,
        adminPermissions: permissions(["address"]),
      },
      admin.user
    );
    const previousToken = mcpToken;
    mcpToken = limitedMcp.accessKey;
    try {
      const refused = await callTool("update_order", {
        documentId: order.documentId,
        data: { address: "Refused address", orderStatus: PROCESSING },
      });
      assert.equal(refused.isError, true, JSON.stringify(refused));
      assert.match(JSON.stringify(refused), /Unrecognized key.*orderStatus/);
      const address = await callTool("update_order", {
        documentId: order.documentId,
        data: { address: "MCP address" },
      });
      assert.notEqual(address.isError, true, JSON.stringify(address));
    } finally {
      mcpToken = previousToken;
    }
    assert.equal((await f.orderRow(order)).address, "MCP address");
    assert.equal(await f.statusOf(order), CANCELLED);
    assert.equal(await f.isReserved(order), false);
    assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
  });

  test("the migration lets roles that edit the branch also see and edit the delivery address", async () => {
    const role = await strapi
      .service("admin::role")
      .create({ name: `delivery-${randomUUID()}`, description: "" });
    await strapi.service("admin::role").assignPermissions(role.id, [
      {
        action: "plugin::content-manager.explorer.read",
        subject: ORDER_UID,
        properties: { fields: ["name", "department"] },
        conditions: [],
      },
      {
        action: "plugin::content-manager.explorer.update",
        subject: ORDER_UID,
        properties: { fields: ["orderStatus"] },
        conditions: [],
      },
    ]);

    await addDeliveryFields.up(f.db);
    await addDeliveryFields.up(f.db);

    const granted = await strapi.db
      .query("admin::permission")
      .findMany({ where: { role: role.id, subject: ORDER_UID } });
    const fieldsOf = (action) =>
      granted.find((permission) => permission.action === action).properties
        .fields;
    assert.deepEqual(fieldsOf("plugin::content-manager.explorer.read"), [
      "name",
      "department",
      "deliveryType",
      "street",
      "house",
      "apartment",
    ]);
    assert.deepEqual(fieldsOf("plugin::content-manager.explorer.update"), [
      "orderStatus",
    ]);
  });

  test("an MCP edit of a reserved order's items is refused and moves nothing", async () => {
    const coal = await f.catalog.coal();
    const order = await f.createOrder([
      { compositeId: coal.compositeId, quantity: 1 },
    ]);
    const result = await callTool("update_order", {
      documentId: order.documentId,
      data: { order: [{ ...order.data.order[0], quantity: 2 }] },
    });
    assert.equal(result.isError, true);
    assert.match(
      JSON.stringify(result),
      /Cancel the order and create a new one/
    );
    assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
    await assertRejected(
      f.updateOrder(order, {
        order: [{ ...order.data.order[0], quantity: 2 }],
      }),
      "INVALID_ORDER"
    );
  });
});
