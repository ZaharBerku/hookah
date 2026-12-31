import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { load, mocks, src } from "./helpers/load-ts.mjs";
import { createLoader } from "./support/load-tsx.mjs";

const ref = "R".repeat(43);
const sessionVersion = "current";
const line = {
  name: "Coal",
  compositeId: "A",
  lineId: 1,
  unitKop: 30000,
  lineKop: 60000,
  quantity: 2,
  benefitLabel: "at_cost",
  notice: null
};
const second = {
  ...line,
  name: "Accessory",
  compositeId: "B",
  lineId: 2,
  unitKop: 20000,
  lineKop: 20000,
  quantity: 1
};
const terms = {
  choice: "personal",
  goodsKop: 80000,
  savingsKop: 1500,
  personalSavingsKop: 0,
  lines: [line, second],
  pricingVersion: 1,
  minimumLost: false
};
const proposal = {
  ...terms,
  proposalId: "P".repeat(43),
  revision: 3,
  sessionVersion,
  kind: "packing",
  previousTotalKop: null,
  previousPackingKop: null,
  unavailable: false,
  totalKop: 83500,
  packingState: "final",
  packingKop: 3500,
  parcels: [
    {
      packingKop: 2000,
      carrierPaid: false,
      allocations: [{ lineId: 1, quantity: 1 }],
      parcelId: "internal"
    },
    {
      packingKop: 1500,
      carrierPaid: false,
      allocations: [
        { lineId: 1, quantity: 1 },
        { lineId: 2, quantity: 1 }
      ]
    }
  ],
  ordinary: {
    ...terms,
    lines: [
      { ...line, benefitLabel: "base", unitKop: 30750, lineKop: 61500 },
      { ...second, benefitLabel: "base" }
    ],
    choice: "ordinary",
    packingState: "none",
    packingKop: 0,
    goodsKop: 81500,
    totalKop: 81500
  }
};

test("packing proposal permits an unknown previous amount, verifies quantities and strips private parcel data", () => {
  const schema = load(resolve(src, "lib/customerQuote.ts")).proposal;
  const parsed = schema.parse(proposal);
  assert.equal(parsed.ordinary.totalKop, 81500);
  assert.equal(parsed.parcels[0].parcelId, undefined);
  for (const patch of [
    { totalKop: 80000 },
    { parcels: [proposal.parcels[0]] },
    {
      parcels: [
        { ...proposal.parcels[0], carrierPaid: true },
        proposal.parcels[1]
      ]
    },
    {
      parcels: [
        { ...proposal.parcels[0], allocations: [{ lineId: 1, quantity: 2 }] },
        proposal.parcels[1]
      ]
    },
    { ordinary: { ...proposal.ordinary, totalKop: 82000 } }
  ])
    assert.equal(schema.safeParse({ ...proposal, ...patch }).success, false);
});

test("pending personal checkout supports both payment methods without enabling unpriced guest options", () => {
  const session = load(resolve(src, "lib/orderPortal.ts")).protectedCheckout(
    false
  );
  const checkout = {
    version: 2,
    pricingVersion: 1,
    quoteId: ref,
    contactMode: "noCall",
    expectedGoodsKop: 80000,
    expectedTotalKop: 82000,
    packingState: "estimated"
  };
  for (const paymentMethod of ["transfer", "cod"]) {
    assert.ok(session.safeParse({ ...checkout, paymentMethod }).success);
    assert.ok(
      session.safeParse({
        ...checkout,
        paymentMethod,
        packingState: "unknown",
        expectedTotalKop: null
      }).success
    );
    assert.equal(
      session.safeParse({
        version: 2,
        contactMode: "noCall",
        paymentMethod,
        expectedTotal: 800
      }).success,
      false
    );
  }
});

test("buyer decisions and private transfer copy use the account cookie with fresh revision and no cached details", async (t) => {
  const env = {
    CUSTOMER_ACCOUNT_ENABLED: "true",
    CUSTOMER_ACCOUNT_API_TOKEN: "customer",
    ORDER_PORTAL_ENABLED: "true",
    ORDER_PORTAL_API_TOKEN: "portal",
    STRAPI_URL: "http://127.0.0.1:1337"
  };
  const previous = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  const { POST } = load(resolve(src, "app/api/orders/action/route.ts"));
  const origin = "https://store.test";
  const call = (command) =>
    POST(
      new NextRequest(origin + "/api/orders/action", {
        method: "POST",
        headers: {
          origin,
          "x-customer-action": "1",
          "content-type": "application/json",
          cookie: "__Host-customer=" + ref
        },
        body: JSON.stringify({ command })
      })
    );
  const action = { ref, expectedRevision: 3, sessionVersion };
  const receipt = { details: "TEST ONLY", amountKop: 83500, revision: 3 };
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const { command, customerSessionDigest, sessionDigest } = JSON.parse(
      request.body
    );
    assert.ok(customerSessionDigest);
    assert.equal(sessionDigest, undefined);
    return Response.json(
      command.kind === "paymentDetails"
        ? { ...receipt, privateTerms: {} }
        : {
            outcome: { accepted: command.decision === "ordinary" },
            view: {
              ref,
              status: null,
              revision: 4,
              contentRevision: 2,
              allowedActions: []
            }
          }
    );
  });
  for (const decision of [
    "ordinary",
    "change",
    "decline",
    "cancel",
    "accept"
  ]) {
    assert.equal(
      (
        await call({
          ...action,
          kind: "decideProposal",
          proposalId: proposal.proposalId,
          decision
        })
      ).status,
      200
    );
  }
  for (const intent of ["view", "copy"]) {
    const command = { ...action, kind: "paymentDetails", intent };
    const response = await call(command);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await response.json(), receipt);
    assert.equal((await call({ ...command, amountKop: 1 })).status, 400);
  }
});

test("the offer displays quantities, each actual fee, the cheaper ordinary total and distinct decisions", () => {
  const { OrderProposal } = createLoader({
    "next-intl": { useLocale: () => "uk", useTranslations: () => (key) => key },
    "@/componets/atoms/Button": {
      Button: ({ children }) => createElement("button", {}, children)
    }
  })(resolve(src, "componets/organisms/OrderDialog/OrderProposal.tsx"));
  const markup = renderToStaticMarkup(
    createElement(OrderProposal, {
      order: { ref, proposal, revision: 3, money: { paidKop: 0 } }
    })
  );
  const text = markup.replace(/<[^>]*>/g, " ");
  const actions = [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(
    ([, action]) => action.replace(/<[^>]*>/g, "")
  );
  assert.ok(
    actions.some(
      (label) => label.includes("ordinaryChoice") && label.includes("815 ₴")
    )
  );
  assert.ok(
    actions.some(
      (label) => label.includes("acceptAmount") && label.includes("835 ₴")
    )
  );
  for (const key of [
    "acceptAmount",
    "changeOrder",
    "cancelOrder",
    "ordinaryChoice",
    "815 ₴",
    "835 ₴",
    "20 ₴",
    "15 ₴"
  ]) {
    assert.ok(text.includes(key), key);
  }
  assert.doesNotMatch(text, /internal/);
});

test("the personal offer and the fixed cost code need a deliberate choice without stacking packing", async (t) => {
  mocks.set("@/lib/accountChanges", { subscribeAccountChange: () => () => {} });
  mocks.set("@/lib/accountClient", {
    requestAccount: async (_, { body }) => ({
      ...terms,
      choice: body.choice ?? "personal",
      excludesCostCode: true,
      canSubmit: true,
      packingKop: 2000,
      packingState: "estimated",
      totalKop: 82000,
      issuedAt: Date.now(),
      expiresAt: Date.now() + 60000
    })
  });
  const { CartPricing } = load(resolve(src, "stores/cartPricing.ts"));
  const store = new CartPricing({
    promo: { confirmation: "c", name: "SAVE" },
    pricingContext: "cart",
    orderItems: [line]
  });
  t.after(store.connect(sessionVersion, "warehouse"));
  await new Promise(setImmediate);
  assert.equal(store.blocked, true);
  assert.equal(store.current(sessionVersion, "warehouse"), null);
  store.choose("personal");
  await new Promise(setImmediate);
  assert.equal(store.current(sessionVersion, "warehouse").totalKop, 82000);
  assert.equal(store.blocked, false);
});

test("no-call reservation keeps the order link and changed basket notice without promising contact", () => {
  const Wrapper = ({ children }) => createElement("div", {}, children);
  const { ModalCompletionOrder } = createLoader({
    "next-intl": { useLocale: () => "uk", useTranslations: () => (key) => key },
    "next/dynamic": () => Wrapper,
    "@/utils/navigation": { useRouter: () => ({}) },
    "@/componets/atoms/Modal": {
      Modal: Object.assign(Wrapper, {
        Header: Wrapper,
        Body: Wrapper,
        Footer: Wrapper
      })
    },
    "@/componets/atoms/Button": { Button: Wrapper },
    "@/hooks/useCheckoutReadMessages": {
      useCheckoutReadMessages: () => ({
        followOrder: "Follow order",
        previousBasketAccepted: "Basket preserved"
      })
    }
  })(resolve(src, "componets/molecules/Modals/ModalCompletionOrder/index.tsx"));
  const render = (extra) =>
    renderToStaticMarkup(
      createElement(ModalCompletionOrder, {
        open: true,
        data: { orderRef: ref, confirmation: "Reserved", ...extra }
      })
    );
  assert.match(render({}), /managerContact/);
  for (const basketChanged of [false, true]) {
    const text = render({ noCall: true, basketChanged });
    assert.match(text, /Reserved.*Follow order.*viewOrder/s);
    assert.doesNotMatch(text, /managerContact/);
    assert.equal(text.includes("Basket preserved"), basketChanged);
  }
});
