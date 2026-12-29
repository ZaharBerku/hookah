import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { createHookRunner, deferred, flush } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { mergeDefaults, initialCheckoutValues, toOrderContact } = load(
  resolve(src, "lib/checkoutForm.ts")
);
const delivery = () => load(resolve(src, "lib/customerDelivery.ts"));
const [kyiv, kharkiv] = load(
  resolve(src, "lib/popularCities.ts")
).POPULAR_CITIES;
const ref = "deca0001-0001-4200-8123-000000000024";
const saved = {
  deliveryType: "warehouse",
  settlementRef: kyiv.value,
  deliveryCityRef: kyiv.deliveryCity,
  cityLabel: "Old city",
  warehouseLabel: "Old #24",
  warehouseRef: ref
};
const profile = {
  name: "Alice",
  lastName: "Winter",
  phoneE164: "+380671234567",
  defaultDelivery: saved,
  profileRevision: 3
};
const resolved = {
  deliveryType: "warehouse",
  selectedCity: kyiv,
  selectedBranch: { label: "Branch 24", value: ref }
};
const branch = {
  Ref: ref,
  CityRef: kyiv.deliveryCity,
  SettlementRef: kyiv.value,
  SettlementDescription: kyiv.name,
  SettlementAreaDescription: kyiv.area,
  SettlementTypeDescription: "м.",
  Description: "Branch 24",
  DescriptionRu: "Отделение №24",
  WarehouseStatus: "Working"
};

test("typed city wins even when defaults arrive after the whole address", () => {
  const typed = {
    ...initialCheckoutValues,
    city: kharkiv.label,
    settlementRef: kharkiv.value,
    selectedCity: kharkiv,
    selectedBranch: { label: "Locker 23", value: "locker-23" },
    warehouses: "Locker 23",
    name: "Bob"
  };
  const result = mergeDefaults(
    typed,
    new Set(["city", "name"]),
    profile,
    resolved
  );
  assert.equal(result.values.city, typed.city);
  assert.equal(result.selectedCity.value, typed.settlementRef);
  assert.equal(result.values.warehouses, "Locker 23");
  assert.equal(result.selectedBranch.value, "locker-23");
  assert.equal(result.values.name, "Bob");
  assert.equal(result.values.lastName, "Winter");
  assert.equal(result.values.phone, "+380 67 123 45 67");
});

test("manual clearing and courier edits keep the entire delivery together", () => {
  for (const key of [
    "city",
    "street",
    "deliveryType",
    "warehouses",
    "house",
    "apartment"
  ]) {
    const current = {
      ...initialCheckoutValues,
      deliveryType: "courier",
      street: "Elm"
    };
    const { values } = mergeDefaults(
      current,
      new Set([key, "phone"]),
      profile,
      resolved
    );
    assert.equal(values.city, "");
    assert.equal(values.street, "Elm");
    assert.equal(values.phone, "");
    assert.equal(values.deliveryType, "courier");
    assert.equal(values.name, "Alice");
  }
  assert.deepEqual(
    mergeDefaults(initialCheckoutValues, new Set(), null, resolved).values,
    initialCheckoutValues
  );
});

test("a full profile fills the order without leaking carrier IDs or profile fields", () => {
  const { values } = mergeDefaults(
    initialCheckoutValues,
    new Set(),
    profile,
    resolved
  );
  assert.deepEqual(toOrderContact(values), {
    name: "Alice",
    lastName: "Winter",
    phone: "+380 67 123 45 67",
    city: kyiv.label,
    deliveryType: "warehouse",
    warehouses: "Branch 24"
  });
  assert.deepEqual(delivery().toDefaultDelivery(values), {
    ...saved,
    cityLabel: kyiv.label,
    warehouseLabel: "Branch 24"
  });
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function carrier(answer) {
  const queries = [];
  globalThis.fetch = async (url, init) => {
    queries.push({ url, method: init.method, ...JSON.parse(init.body) });
    const data = answer(queries.at(-1));
    return Response.json(
      { success: !!data, data },
      { status: data ? 200 : 502 }
    );
  };
  return queries;
}

test("valid branch outside page one is checked directly and localized", async () => {
  const requests = carrier(({ warehouseRef }) =>
    warehouseRef === ref ? [branch] : []
  );
  const result = await delivery().resolveDefaultDelivery(saved, "ru");
  assert.deepEqual(requests, [
    {
      url: "/api/novaposhta",
      method: "getWarehouses",
      location: "ru",
      settlementRef: kyiv.value,
      warehouseRef: ref
    }
  ]);
  assert.equal(result.selectedCity.value, kyiv.value);
  assert.equal(result.selectedCity.deliveryCity, kyiv.deliveryCity);
  assert.equal(result.selectedBranch.value, ref);
  assert.equal(result.selectedBranch.label, "Отделение №24");
});

test("courier without branch uses the settlement and forgets any incompatible fields", async () => {
  const calls = carrier(() => [branch]);
  const result = await delivery().resolveDefaultDelivery(
    { ...saved, deliveryType: "courier", street: "Elm", house: "17" },
    "uk"
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].warehouseRef, undefined);
  const { values, selectedBranch } = mergeDefaults(
    { ...initialCheckoutValues, warehouses: "Branch 1" },
    new Set(),
    profile,
    result
  );
  assert.equal(selectedBranch, null);
  assert.equal(values.warehouses, "");
  assert.equal(values.street, "Elm");
  assert.equal(values.house, "17");
  assert.equal(values.apartment, "");
  assert.deepEqual(delivery().toDefaultDelivery(values), {
    cityLabel: result.selectedCity.label,
    settlementRef: kyiv.value,
    deliveryCityRef: kyiv.deliveryCity,
    deliveryType: "courier",
    street: "Elm",
    house: "17"
  });
});

test("closed, moved or mismatched branch retains a verified city and asks for another pick", async () => {
  for (const records of [
    [],
    [{ ...branch, Ref: "other" }],
    [{ ...branch, WarehouseStatus: "Closed" }],
    [{ ...branch, SettlementRef: kharkiv.value }],
    [{ ...branch, CityRef: kharkiv.deliveryCity }]
  ]) {
    carrier(({ warehouseRef }) =>
      warehouseRef ? records : [{ ...branch, Ref: "another" }]
    );
    const result = await delivery().resolveDefaultDelivery(saved, "uk");
    const { values } = mergeDefaults(
      initialCheckoutValues,
      new Set(),
      profile,
      result
    );
    assert.equal(values.selectedCity.value, kyiv.value);
    assert.equal(values.name, "Alice");
    assert.equal(values.warehouses, "");
    assert.equal(values.selectedBranch, null);
    assert.equal(delivery().toDefaultDelivery(values), null);
  }
});

test("a settlement with no listed branches still allows courier delivery only for matching refs", async () => {
  const address = {
    Ref: kyiv.value,
    DeliveryCity: kyiv.deliveryCity,
    Present: kyiv.label,
    MainDescription: kyiv.name,
    Area: kyiv.area
  };
  const calls = carrier(({ method }) =>
    method === "searchSettlements" ? [{ Addresses: [address] }] : []
  );
  const courier = {
    ...saved,
    cityLabel: kyiv.label,
    deliveryType: "courier",
    street: "Elm",
    house: "17"
  };
  const { resolveDefaultDelivery } = delivery();
  const result = await resolveDefaultDelivery(courier, "uk");
  assert.equal(result?.selectedCity.label, kyiv.label);
  assert.equal(result.street, "Elm");
  assert.equal(calls[1].cityName, kyiv.name);
  assert.ok(!JSON.stringify(calls).includes("Elm"));
  address.DeliveryCity = kharkiv.deliveryCity;
  assert.equal(await resolveDefaultDelivery(courier, "uk"), null);
});

test("an offline directory can be retried and legacy text cannot select a branch", async () => {
  const calls = carrier(() => null);
  const { resolveDefaultDelivery } = delivery();
  assert.equal(
    await resolveDefaultDelivery(
      { cityLabel: "Kyiv", warehouseLabel: "Branch 24" },
      "uk"
    ),
    null
  );
  assert.equal(calls.length, 0);
  await assert.rejects(resolveDefaultDelivery(saved, "uk"));
  carrier(() => [branch]);
  assert.equal(
    (await resolveDefaultDelivery(saved, "uk")).selectedBranch.value,
    ref
  );
});

test("save after order failed retries only the reviewed profile patch and keeps its revision", async () => {
  const { orderDefaults, saveOrderDefaults } = delivery();
  const { values } = mergeDefaults(
    initialCheckoutValues,
    new Set(),
    profile,
    resolved
  );
  const intent = orderDefaults(
    {
      ...values,
      name: "Eve",
      recipient: { name: "Wrong" },
      comment: "Private",
      payment: "Cash",
      promocode: "Extra"
    },
    { profile, sessionVersion: "one" },
    true
  );
  const writes = [];
  const customer = {
    profile,
    sessionVersion: "one",
    save: async (revision, patch) => {
      writes.push({ revision, patch });
      if (writes.length === 1) return { error: "UNAVAILABLE" };
      const updated = {
        ...profile,
        name: "Eve",
        defaultDelivery: patch.defaultDelivery,
        profileRevision: 4
      };
      return { profile: updated, written: updated };
    }
  };
  assert.equal(await saveOrderDefaults(intent, customer), "failed");
  assert.equal(await saveOrderDefaults(intent, customer), "saved");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  assert.deepEqual(writes[0], {
    revision: 3,
    patch: {
      name: "Eve",
      lastName: "Winter",
      phone: "+380 67 123 45 67",
      defaultDelivery: {
        ...saved,
        cityLabel: kyiv.label,
        warehouseLabel: "Branch 24"
      }
    }
  });
  assert.equal(
    await saveOrderDefaults(intent, { ...customer, sessionVersion: "two" }),
    null
  );
  assert.equal(
    await saveOrderDefaults(intent, {
      ...customer,
      profile: { ...profile, profileRevision: 4 }
    }),
    "stale"
  );
  assert.equal(writes.length, 2);
});

test("no consent, session or verified selection can silently replace stored data", async () => {
  const { orderDefaults, saveOrderDefaults } = delivery();
  const { values } = mergeDefaults(
    initialCheckoutValues,
    new Set(),
    profile,
    resolved
  );
  const customer = {
    profile,
    sessionVersion: "one",
    save: () => assert.fail("unexpected write")
  };
  assert.equal(orderDefaults(values, customer).save, false);
  const guest = orderDefaults(values, null, true);
  assert.equal(guest.save, false);
  assert.equal(await saveOrderDefaults(guest, customer), null);
  const changed = orderDefaults(
    { ...values, warehouses: "Not selected" },
    customer,
    true
  );
  assert.equal(changed.patch.defaultDelivery, undefined);
  assert.equal(changed.save, false);
});

function checkout(t) {
  const runner = createHookRunner();
  t.after(runner.unmount);
  const { useCheckoutDefaults } = createLoader({ react: runner.react })(
    resolve(src, "hooks/useCheckoutDefaults.ts")
  );
  let state = { values: initialCheckoutValues };
  const update = (fn) => {
    state = fn(state);
  };
  const view = (current = profile) =>
    runner.render(() => useCheckoutDefaults(current, "uk", update));
  return {
    view,
    get values() {
      return state.values;
    },
    edit(key, value) {
      view().edit(key);
      state.values = { ...state.values, [key]: value };
    }
  };
}

test("late defaults preserve an erased contact and the edited delivery until explicit replacement", async (t) => {
  const response = deferred();
  globalThis.fetch = () => response.promise;
  const form = checkout(t);
  form.view(null);
  form.view();
  assert.equal(form.values.name, "Alice");
  form.edit("name", "");
  form.edit("city", "Typing");
  response.resolve(Response.json({ success: true, data: [branch] }));
  await flush();
  assert.equal(form.values.name, "");
  assert.equal(form.values.city, "Typing");
  assert.equal(form.values.warehouses, "");
  form.view().replace();
  assert.equal(form.values.name, "Alice");
  assert.equal(form.values.selectedBranch.value, ref);
});

test("retrying after a directory outage keeps a manual draft pending explicit replacement", async (t) => {
  carrier(() => null);
  const form = checkout(t);
  form.view();
  await flush();
  assert.equal(form.view().status, "offline");
  form.edit("city", "New");
  assert.equal(form.view().status, "offline");
  carrier(() => [branch]);
  form.view().retry();
  form.view();
  await flush();
  assert.equal(form.values.city, "New");
  assert.equal(form.view().status, null);
  form.view().replace();
  assert.equal(form.values.selectedBranch.value, ref);
});

test("abandoned defaults cannot overwrite a newer delivery even if the carrier ignores abort", async (t) => {
  const requests = [];
  globalThis.fetch = (_, init) => {
    const request = deferred();
    requests.push({ ...request, signal: init.signal });
    return request.promise;
  };
  const form = checkout(t);
  form.view();
  form.view({
    ...profile,
    name: "Ben",
    defaultDelivery: {
      ...saved,
      deliveryType: "courier",
      street: "Elm",
      house: "1"
    }
  });
  assert.equal(requests[0].signal.aborted, true);
  for (const index of [1, 0]) {
    requests[index].resolve(Response.json({ success: true, data: [branch] }));
    await flush();
  }
  assert.equal(form.values.name, "Ben");
  assert.equal(form.values.deliveryType, "courier");
  assert.equal(form.values.street, "Elm");
  assert.equal(form.values.warehouses, "");
});

test("checkout keeps a guest draft only for its own sign-in and invalidates requests on session changes", (t) => {
  const runner = createHookRunner();
  const page = (globalThis.window = new EventTarget());
  t.after(() => {
    runner.unmount();
    delete globalThis.window;
  });
  const modules = createLoader({ react: runner.react });
  const { useCheckoutSession } = modules(
    resolve(src, "hooks/useCheckoutDefaults.ts")
  );
  const { applyAccountChange } = modules(resolve(src, "lib/accountChanges.ts"));
  const read = () => runner.render(() => useCheckoutSession(false));
  const guest = read();
  guest.signingIn();
  applyAccountChange("login", page);
  assert.equal(read().key, guest.key);
  assert.equal(guest.current(), false);
  for (const event of ["logout", "login", "refresh", "hide"]) {
    const before = read();
    applyAccountChange(event, page);
    assert.equal(before.current(), false);
    assert.notEqual(read().key, before.key);
  }
});

test("a disposed subscription cannot unregister a later page observer", (t) => {
  const { subscribeAccountChange, notifyAccountChange } = load(
    resolve(src, "lib/accountChanges.ts")
  );
  const page = new EventTarget();
  const stop = subscribeAccountChange(() => {}, page);
  stop();
  const changes = [];
  t.after(subscribeAccountChange((change) => changes.push(change), page));
  stop();
  notifyAccountChange("logout", page);
  assert.deepEqual(changes, ["logout"]);
});

test("an authentication change cannot keep a draft or completion with previous private data", (t) => {
  const runner = createHookRunner();
  globalThis.window = new EventTarget();
  const modules = createLoader({
    react: runner.react,
    "@/utils/variables": { modalNames: { ModalCompletionOrder: "completed" } }
  });
  const { useCheckoutSession } = modules(
    resolve(src, "hooks/useCheckoutDefaults.ts")
  );
  const { notifyAccountChange } = modules(
    resolve(src, "lib/accountChanges.ts")
  );
  const { Modal } = modules(resolve(src, "stores/modal.ts"));
  const modal = new Modal();
  t.after(() => {
    runner.unmount();
    modal.closeModal("completed");
    delete globalThis.window;
  });
  const read = (ready) => runner.render(() => useCheckoutSession(ready));
  for (const event of ["guestLogout", "login"]) {
    const privateDraft = read(true);
    modal.openModal("completed", {
      details: { owner: "buyer", patch: { name: "Alice" } }
    });
    read(false);
    notifyAccountChange(event);
    assert.notEqual(read(false).key, privateDraft.key);
    assert.equal(modal.data?.completed, undefined);
  }
});

test("a stale cookie on the first profile read keeps the draft, an expired buyer loses it", async (t) => {
  const runner = createHookRunner();
  globalThis.window = new EventTarget();
  t.after(() => {
    runner.unmount();
    delete globalThis.window;
  });
  const modules = createLoader({ react: runner.react });
  const { useCheckoutSession } = modules(
    resolve(src, "hooks/useCheckoutDefaults.ts")
  );
  const { useCustomer } = modules(resolve(src, "hooks/useCustomer.ts"));
  const { applyAccountChange } = modules(resolve(src, "lib/accountChanges.ts"));
  const read = () =>
    runner.render(() => {
      const customer = useCustomer(true);
      return {
        customer,
        session: useCheckoutSession(customer.status === "ready")
      };
    });
  const expired = () => Response.json({ error: "SIGNED_OUT" }, { status: 401 });
  globalThis.fetch = async () => expired();
  const guest = read();
  assert.equal(guest.customer.status, "loading");
  await flush();
  assert.equal(read().customer.status, "signedOut");
  assert.equal(read().session.key, guest.session.key);
  assert.equal(guest.session.current(), false);
  globalThis.fetch = async () =>
    Response.json({ profile, sessionVersion: "one" });
  read().session.signingIn();
  applyAccountChange("login");
  await flush();
  const buyer = read();
  assert.equal(buyer.customer.status, "ready");
  globalThis.fetch = async () => expired();
  await buyer.customer.save(3, { name: "Eve" });
  assert.equal(read().customer.status, "signedOut");
  assert.notEqual(read().session.key, buyer.session.key);
});

test("a second purchase keeps its session listener and never echoes its own sign-in", async (t) => {
  globalThis.window = Object.assign(new EventTarget(), { BroadcastChannel });
  const modules = createLoader({
    "@/utils/variables": { modalNames: { ModalCompletionOrder: "completed" } }
  });
  const { Modal } = modules(resolve(src, "stores/modal.ts"));
  const { subscribeAccountChange, notifyAccountChange } = modules(
    resolve(src, "lib/accountChanges.ts")
  );
  const modal = new Modal();
  const details = { patch: { name: "Alice" } };
  const stopFirst = subscribeAccountChange(() => {});
  modal.openModal("completed", { details });
  modal.closeModal("completed");
  stopFirst();
  const changes = [];
  const stopSecond = subscribeAccountChange((change) => changes.push(change));
  const tab = new BroadcastChannel("customer-session-change");
  t.after(() => {
    tab.close();
    stopSecond();
    modal.closeModal("completed");
    delete globalThis.window;
  });
  modal.openModal("completed", { details });
  const received = new Promise((done) => {
    tab.onmessage = done;
  });
  modal.data.completed.signingIn();
  notifyAccountChange("login");
  assert.deepEqual(changes, ["login"]);
  assert.equal((await received).data, "login");
  await flush();
  assert.equal(modal.data?.completed?.details.patch.name, "Alice");
  const logout = new Promise((done) => {
    const stop = subscribeAccountChange((event) => {
      if (event === "logout") {
        stop();
        done();
      }
    });
  });
  tab.postMessage("logout");
  await logout;
  assert.deepEqual(changes, ["login", "logout"]);
  assert.equal(modal.data?.completed, undefined);
});

test("success details are erased on logout, other sign-in, hide and close even outside checkout", (t) => {
  const page = (globalThis.window = new EventTarget());
  t.after(() => {
    delete globalThis.window;
  });
  const modules = createLoader({
    "@/utils/variables": { modalNames: { ModalCompletionOrder: "completed" } }
  });
  const { Modal } = modules(resolve(src, "stores/modal.ts"));
  const { applyAccountChange } = modules(resolve(src, "lib/accountChanges.ts"));
  const modal = new Modal();
  for (const event of ["logout", "login", "hide", "refresh", "close"]) {
    modal.openModal("completed", { details: { patch: { name: "Alice" } } });
    assert.equal(modal.data.completed.details.patch.name, "Alice");
    if (event === "close") modal.closeModal("completed");
    else applyAccountChange(event, page);
    assert.equal(modal.data?.completed, undefined);
  }
  modal.openModal("completed", { details: { patch: { name: "Alice" } } });
  modal.data.completed.signingIn();
  applyAccountChange("login", page);
  assert.equal(modal.data.completed.details.patch.name, "Alice");
  applyAccountChange("login", page);
  assert.equal(modal.data?.completed, undefined);
  modal.closeModal("completed");
});

test("a profile delivery requires a confirmed city, matching branch and complete courier address", () => {
  const { deliveryErrors } = delivery();
  const errors = (values) =>
    deliveryErrors({ ...initialCheckoutValues, ...values }, "required", "pick");
  assert.deepEqual(errors({ city: "text", warehouses: "text" }), {
    city: "pick",
    warehouses: "pick"
  });
  assert.deepEqual(
    errors({
      city: kyiv.label,
      selectedCity: kyiv,
      deliveryType: "courier",
      house: "17"
    }),
    { street: "required" }
  );
  assert.deepEqual(
    errors({
      city: kyiv.label,
      selectedCity: kyiv,
      deliveryType: "courier",
      house: "17",
      street: "Elm"
    }),
    {}
  );
  assert.deepEqual(
    errors({
      city: kyiv.label,
      selectedCity: kyiv,
      warehouses: "text",
      selectedBranch: { value: ref, label: "another" }
    }),
    { warehouses: "pick" }
  );
});

test("a late newer profile supersedes the written order defaults, without false success", async () => {
  const { orderDefaults, saveOrderDefaults } = delivery();
  const { values } = mergeDefaults(
    initialCheckoutValues,
    new Set(),
    profile,
    resolved
  );
  const intent = orderDefaults(
    { ...values, name: "Eve" },
    { profile, sessionVersion: "one" },
    true
  );
  const customer = {
    profile,
    sessionVersion: "one",
    save: async () => ({
      written: {
        ...profile,
        name: "Eve",
        profileRevision: 4,
        defaultDelivery: intent.patch.defaultDelivery
      },
      profile: { ...profile, name: "Other", profileRevision: 5 }
    })
  };
  assert.equal(await saveOrderDefaults(intent, customer), "stale");
});

function activeCheckout(t) {
  const runner = createHookRunner();
  let formRunner = createHookRunner();
  let activeRunner = runner;
  let generation = 0;
  let entries = 0;
  const { values } = mergeDefaults(
    initialCheckoutValues,
    new Set(),
    profile,
    resolved
  );
  const events = [];
  const answers = [];
  let active = true;
  let form;
  let completion;
  const customer = {
    status: "ready",
    sessionVersion: "one",
    profile,
    save: async () => {
      events.push("save");
      return { error: "UNAVAILABLE" };
    }
  };
  const cart = {
    selectedProducts: {
      sku: { attributes: { compositeId: "sku" }, quantity: 2 }
    },
    refreshedWithin: () => false,
    refetchProductsInTheCart: async () => {},
    clearCart: () => events.push("clear")
  };
  const modal = {
    openModal: (_, data) => {
      completion = data;
      events.push("accepted");
    }
  };
  const storage = new Map();
  const sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key)
  };
  globalThis.window = { sessionStorage, crypto: globalThis.crypto };
  t.after(() => {
    runner.unmount();
    formRunner.unmount();
    delete globalThis.window;
  });
  const helpers = {
    ...load(resolve(src, "utils/helpers/pendingOrder.ts")),
    ...load(resolve(src, "utils/helpers/shouldKeepIdempotencyKey.ts")),
    getLocale: ({ locale }) => locale
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const { CheckoutPage } = createLoader({
    react: Object.fromEntries(
      Object.keys(runner.react).map((name) => [
        name,
        (...args) => activeRunner.react[name](...args)
      ])
    ),
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/componets/atoms": {},
    "@/componets/organisms": { SaveDefault: "save" },
    "@/hooks": { useStores: () => ({ cart, modal }) },
    "@/hooks/useCustomer": { useCustomer: () => customer },
    "@/hooks/useCheckoutDefaults": {
      useCheckoutDefaults: () => ({}),
      useCheckoutSession: () => ({ key: generation, current: () => active })
    },
    "@/lib/cartAnalytics": {
      takeCheckoutEntry: () => "direct",
      trackCheckoutEntry: () => entries++,
      trackPurchase: () => events.push("purchase")
    },
    "@/utils/helpers": helpers,
    "@/utils/variables": {
      modalNames: { ModalCompletionOrder: "completed" },
      cookiesKeys: {}
    },
    "next-intl": { useLocale: () => "uk", useTranslations: () => (key) => key },
    "cookies-next": { getCookie: () => null, deleteCookie: () => {} },
    "mobx-react-lite": { observer: (component) => component },
    "next/dynamic": () => () => null,
    "react-hot-toast": { toast: { error: (message) => events.push(message) } },
    formik: { useFormik: (options) => (form = { ...options, values }) }
  })(resolve(src, "componets/pages/CheckoutPage.tsx"));
  globalThis.fetch = async (url) => {
    events.push(url);
    return answers.shift();
  };
  const render = () =>
    runner.render(() => {
      let view = CheckoutPage({
        account: { authenticated: true, messages: {} }
      });
      while (typeof view.type === "function") {
        if (view.key === undefined) view = view.type(view.props);
        else {
          activeRunner = formRunner;
          view = formRunner.render(() => view.type(view.props));
          activeRunner = runner;
        }
      }
      const findSave = (node) =>
        node?.type === "save"
          ? node.props
          : node?.props?.children &&
            [node.props.children].flat().map(findSave).find(Boolean);
      return findSave(view);
    });
  assert.equal(render().checked, false);
  render().onChange(true);
  assert.equal(render().checked, true);
  return {
    cart,
    events,
    answers,
    customer,
    helpers,
    entries: () => entries,
    switchBuyer: () => {
      generation++;
      formRunner.unmount();
      formRunner = createHookRunner();
      return render();
    },
    submit: () => form.onSubmit(values),
    revoke: () => {
      active = false;
    },
    completion: () => completion
  };
}

test("a different buyer gets a fresh form without a second checkout entry", async (t) => {
  const checkout = activeCheckout(t);
  await flush();
  assert.equal(checkout.entries(), 1);
  assert.equal(checkout.switchBuyer().checked, false);
  await flush();
  assert.equal(checkout.entries(), 1);
});

test("only an accepted checkout can start the profile save, and retry cannot repeat purchase or order", async (t) => {
  const checkout = activeCheckout(t);
  const { answers, events, submit } = checkout;
  answers.push(
    Response.json({ error: "ORDERS_PAUSED" }, { status: 503 }),
    Response.json({ ok: true, receipt: {} })
  );
  await submit();
  assert.deepEqual(events, ["/api/sendOrder", "CheckOut.ordersPaused"]);
  await submit();
  const { details, result } = checkout.completion();
  assert.equal(await result, "failed");
  assert.equal(
    await delivery().saveOrderDefaults(details, checkout.customer),
    "failed"
  );
  assert.deepEqual(events.slice(2), [
    "/api/sendOrder",
    "purchase",
    "clear",
    "save",
    "accepted",
    "save"
  ]);
});

test("signing out while checking stock cannot remove another checkout's pending order", async (t) => {
  const { cart, helpers, submit, events, revoke } = activeCheckout(t);
  const pending = deferred();
  cart.refetchProductsInTheCart = () => pending.promise;
  const submitted = submit();
  revoke();
  helpers.savePendingOrderKey("new");
  pending.resolve();
  await submitted;
  assert.equal(helpers.readPendingOrderKey(), "new");
  assert.deepEqual(events, []);
});

test("a late accepted order never offers the previous buyer's details or updates their profile", async (t) => {
  const checkout = activeCheckout(t);
  const response = deferred();
  checkout.answers.push(response.promise);
  const submitted = checkout.submit();
  await flush();
  checkout.revoke();
  checkout.helpers.savePendingOrderKey("new");
  response.resolve(Response.json({ ok: true, receipt: {} }));
  await submitted;
  assert.deepEqual(checkout.events, [
    "/api/sendOrder",
    "purchase",
    "clear",
    "accepted"
  ]);
  assert.equal(checkout.completion(), undefined);
  assert.equal(checkout.helpers.readPendingOrderKey(), "new");
});
