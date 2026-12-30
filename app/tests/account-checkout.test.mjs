import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { load as loadTs } from "./helpers/load-ts.mjs";
import { mountForm, walk } from "./support/contact-form.mjs";
import { createHookRunner, deferred, flush } from "./support/hook-runner.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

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
const resolved = {
  deliveryType: "warehouse",
  selectedCity: kyiv,
  selectedBranch: delivery().warehouseOption(branch, "uk")
};
const address = {
  Ref: kyiv.value,
  DeliveryCity: kyiv.deliveryCity,
  Present: kyiv.label,
  MainDescription: kyiv.name,
  Area: kyiv.area
};
const directory = ({ method }) =>
  method === "searchSettlements" ? [{ Addresses: [address] }] : [branch];

test("ordinary guest searches use public GET and account delivery lookups stay private", async () => {
  for (const props of [{}, { privateLookup: true }, { deliveryOnly: true }]) {
    const form = mountForm(props);
    form.settlements.push(address);
    form.settlementBranches[kyiv.value] = [branch];
    const [city] = await form.list.search({
      cityName: kyiv.name,
      location: "uk"
    });
    await form.chooseCity(city);
    assert.equal(form.view().warehouses.options[0].value, ref);
    const method = props.privateLookup || props.deliveryOnly ? "POST" : "GET";
    assert.deepEqual(form.methods, [method, method]);
  }
});

test("a localized branch choice submits the canonical department and omits hidden courier fields", async () => {
  const form = mountForm({ locale: "ru" });
  const values = form.formik.values;
  await form.chooseCity(kyiv);
  form.view().courier.onChange();
  Object.assign(values, { street: "Elm", house: "4", apartment: "12" });
  form.view().warehouse.onChange();
  form.settlementBranches[kyiv.value] = [branch];
  form.view().warehouses.setOpen(true);
  await flush();
  const field = form.view().warehouses;
  field.handleOptionClick(field.options[0]);
  const request = toOrderContact(values);
  assert.equal(request.warehouses, "Branch 24");
  assert.equal(request.street, undefined);
  assert.equal(delivery().toDefaultDelivery(values).street, undefined);
});

test("switching back to courier restores the guest street, house and apartment", async () => {
  const form = mountForm();
  await form.chooseCity(kyiv);
  form.view().courier.onChange();
  const values = form.formik.values;
  Object.assign(values, { street: "Elm", house: "4", apartment: "12" });
  form.view().warehouse.onChange();
  form.view().courier.onChange();
  const stored = delivery().toDefaultDelivery(values);
  assert.deepEqual(stored, {
    deliveryType: "courier",
    settlementRef: kyiv.value,
    deliveryCityRef: kyiv.deliveryCity,
    cityLabel: kyiv.label,
    street: "Elm",
    house: "4",
    apartment: "12"
  });
  assert.equal(toOrderContact(values).warehouses, undefined);
});

for (const locale of ["uk", "ru"]) {
  for (const source of ["map", "list"]) {
    test(`${locale} ${source} needs exact working delivery for both saves, not for one-off checkout`, async () => {
      const { toDefaultDelivery, orderDefaults, deliveryErrors } = delivery();
      for (const change of [
        { CityRef: kharkiv.deliveryCity },
        { WarehouseStatus: undefined },
        null
      ]) {
        const record = { ...branch, ...change };
        const form = mountForm({ locale, privateLookup: true });
        form.settlements.push(address);
        if (source === "map") {
          form.map.options.onSelect({
            externalId: ref,
            name: branch.Description
          });
          await form.answerLookup(record);
        } else {
          form.settlementBranches[kyiv.value] = [record];
          await form.chooseCity(kyiv);
          const field = form.view().warehouses;
          field.handleOptionClick(field.options[0]);
        }
        const { values } = form.formik;
        assert.equal(toOrderContact(values).warehouses, branch.Description);
        assert.ok(!JSON.stringify(toOrderContact(values)).includes(ref));
        const defaults = orderDefaults(
          values,
          { profile, sessionVersion: "one" },
          true
        );
        const errors = deliveryErrors(values, "required", "pick", "reselect");
        if (change) {
          assert.equal(toDefaultDelivery(values), null);
          assert.ok(Object.values(errors).includes("reselect"));
          assert.equal(defaults.save, false);
          assert.ok(!("defaultDelivery" in defaults.patch));
        } else {
          assert.deepEqual(errors, {});
          assert.equal(defaults.save, true);
          assert.equal(defaults.patch.defaultDelivery.warehouseRef, ref);
          assert.equal(
            defaults.patch.defaultDelivery.deliveryCityRef,
            kyiv.deliveryCity
          );
          carrier(directory);
          const hydrated = await delivery().resolveDefaultDelivery(
            defaults.patch.defaultDelivery,
            locale
          );
          assert.deepEqual(hydrated.selectedBranch, values.selectedBranch);
        }
      }
    });
  }
}

test("an unverified, swapped or relocated branch cannot become a default", () => {
  const option = resolved.selectedBranch;
  for (const selectedBranch of [
    { label: option.label, value: ref },
    { ...option, value: "swapped" },
    delivery().warehouseOption(
      { ...branch, SettlementRef: kharkiv.value },
      "uk"
    ),
    delivery().warehouseOption({ ...branch, SettlementRef: undefined }, "uk")
  ]) {
    const { values } = mergeDefaults(
      initialCheckoutValues,
      new Set(),
      profile,
      { ...resolved, selectedBranch }
    );
    assert.equal(delivery().toDefaultDelivery(values), null);
  }
});

test("neither map nor list can select a denied branch", async () => {
  const form = mountForm();
  const denied = { ...branch, DenyToSelect: "1" };
  form.settlementBranches[kyiv.value] = [denied];
  await form.chooseCity(kyiv);
  assert.deepEqual(form.view().warehouses.options, []);
  form.map.options.onSelect({ externalId: ref, name: "Branch 24" });
  await form.answerLookup(denied);
  assert.equal(form.formik.values.selectedBranch, null);
  assert.equal(form.formik.values.warehouses, "");
  assert.equal(form.formik.values.selectedCity.value, kyiv.value);
});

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
    assert.equal(init.method, "POST");
    assert.equal(init.cache, "no-store");
    assert.equal(url, "/api/novaposhta");
    queries.push({ url, ...JSON.parse(init.body) });
    const data = answer(queries.at(-1));
    return Response.json(
      { success: !!data, data },
      { status: data ? 200 : 502 }
    );
  };
  return queries;
}

test("profile orders keep the full listed settlement and canonical department in both locales", async () => {
  const city = {
    ...address,
    MainDescription: "Іванівка",
    Present: "с. Іванівка, Харківська обл.",
    Area: "Харківська"
  };
  const record = {
    ...branch,
    SettlementDescription: "Іванівка",
    SettlementAreaDescription: "Харківська",
    SettlementDescriptionRu: "Ивановка",
    SettlementTypeDescription: "с.",
    Description: "Відділення №24"
  };
  const other = {
    ...city,
    DeliveryCity: kharkiv.deliveryCity,
    Present: "Wrong city"
  };
  for (const locale of ["uk", "ru"]) {
    for (const deliveryType of ["warehouse", "courier"]) {
      const calls = carrier(({ method }) =>
        method === "searchSettlements"
          ? [{ Addresses: [other, city] }]
          : [record]
      );
      const selected = await delivery().resolveDefaultDelivery(
        { ...saved, deliveryType, street: "Elm", house: "4" },
        locale
      );
      const { values } = mergeDefaults(
        initialCheckoutValues,
        new Set(),
        profile,
        selected
      );
      const contact = toOrderContact(values);
      assert.equal(contact.city, "с. Іванівка, Харківська обл.");
      assert.equal(calls.at(-1).cityName, "Іванівка");
      assert.equal(calls.at(-1).location, "uk");
      if (deliveryType === "warehouse") {
        assert.equal(contact.warehouses, "Відділення №24");
        assert.equal(
          values.warehouses,
          locale === "ru" ? "Отделение №24" : "Відділення №24"
        );
        assert.equal(
          toOrderContact({ ...values, warehouses: "Typed" }).warehouses,
          "Typed"
        );
      } else assert.equal(contact.street, "Elm");
    }
  }
});

test("a branch cannot supply a shortened city when the listed identifiers disagree", async () => {
  for (const mismatch of [
    { Ref: kharkiv.value },
    { DeliveryCity: kharkiv.deliveryCity },
    { Present: "" }
  ]) {
    carrier(({ method }) =>
      method === "searchSettlements"
        ? [{ Addresses: [{ ...address, ...mismatch }] }]
        : [branch]
    );
    assert.equal(await delivery().resolveDefaultDelivery(saved, "uk"), null);
  }
});

test("a working but denied or unconfirmed branch never fills the checkout", async () => {
  for (const restriction of [
    { DenyToSelect: "1" },
    { DenyToSelect: 1 },
    { WarehouseStatus: undefined }
  ]) {
    carrier((query) =>
      query.method === "getWarehouses"
        ? [
            { ...branch, ...restriction },
            { ...branch, Ref: "other" }
          ]
        : directory(query)
    );
    const result = await delivery().resolveDefaultDelivery(saved, "uk");
    assert.equal(result?.selectedBranch, null);
    assert.equal(result.selectedCity.label, kyiv.label);
  }
});

const namesakes = Array.from({ length: 15 }, (_, i) => ({
  ...address,
  Ref: "other-" + i,
  MainDescription: "Нове",
  Present: "с. Нове"
}));
test("courier finds a namesake beyond page one without a branch or a dotted prefix", async () => {
  for (const prefix of ["смт", "селище", "с-ще", "с.", "місто", "село"]) {
    const listed = {
      ...address,
      MainDescription: "Нове",
      Present: "селище Нове, Київська обл."
    };
    const calls = carrier(({ method, cityName, page }) => {
      if (method !== "searchSettlements" || cityName !== "Нове") return [];
      return [
        { Addresses: page === "2" ? [listed] : namesakes, TotalCount: 16 }
      ];
    });
    const result = await delivery().resolveDefaultDelivery(
      {
        ...saved,
        cityLabel: prefix + " Нове, old",
        deliveryType: "courier",
        street: "Elm",
        house: "5"
      },
      "ru"
    );
    assert.equal(result?.selectedCity.label, listed.Present);
    assert.equal(result.street, "Elm");
    assert.equal(calls.length, 3);
    assert.equal(JSON.stringify(calls).includes("Elm"), false);
  }
});

test("courier stops on exhausted or repeated settlements and at the carrier page cap", async () => {
  for (const [kind, expected] of [
    ["total", 1],
    ["short", 1],
    ["repeat", 2],
    ["cap", 50]
  ]) {
    const calls = carrier(({ method, page = "1" }) => {
      if (method === "getWarehouses") return [];
      if (Number(page) > 50) throw new Error("invalid carrier page");
      if (kind === "total") return [{ Addresses: namesakes, TotalCount: "15" }];
      if (kind === "short") return [{ Addresses: namesakes.slice(1) }];
      if (kind === "repeat") return [{ Addresses: namesakes }];
      return [
        {
          Addresses: namesakes.map((row) => ({
            ...row,
            Ref: row.Ref + "-" + page
          }))
        }
      ];
    });
    const result = await delivery().resolveDefaultDelivery(
      {
        ...saved,
        cityLabel: "с. Нове",
        deliveryType: "courier",
        street: "Elm",
        house: "5"
      },
      "uk"
    );
    assert.equal(result, null);
    assert.equal(
      calls.filter((query) => query.method === "searchSettlements").length,
      expected,
      kind
    );
  }
});

test("valid branch outside page one is checked directly and localized", async () => {
  const requests = carrier((query) =>
    query.method === "searchSettlements" || query.warehouseRef === ref
      ? directory(query)
      : []
  );
  const result = await delivery().resolveDefaultDelivery(saved, "ru");
  assert.deepEqual(requests, [
    {
      url: "/api/novaposhta",
      method: "getWarehouses",
      location: "ru",
      settlementRef: kyiv.value,
      warehouseRef: ref
    },
    {
      url: "/api/novaposhta",
      method: "searchSettlements",
      location: "uk",
      cityName: kyiv.name,
      page: "1"
    }
  ]);
  assert.equal(result.selectedCity.value, kyiv.value);
  assert.equal(result.selectedCity.deliveryCity, kyiv.deliveryCity);
  assert.equal(result.selectedBranch.value, ref);
  assert.equal(result.selectedBranch.label, "Отделение №24");
});

test("courier without branch uses the settlement and forgets any incompatible fields", async () => {
  const calls = carrier(directory);
  const result = await delivery().resolveDefaultDelivery(
    { ...saved, deliveryType: "courier", street: "Elm", house: "17" },
    "uk"
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].warehouseRef, undefined);
  assert.equal(calls[1].method, "searchSettlements");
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
    carrier((query) => {
      if (query.method === "searchSettlements") return directory(query);
      return query.warehouseRef ? records : [{ ...branch, Ref: "another" }];
    });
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
  carrier(directory);
  assert.equal(
    (await resolveDefaultDelivery(saved, "uk")).selectedBranch.value,
    ref
  );
});

test("a rejected post-order write leaves a recoverable failure in the receipt", async () => {
  const { orderDefaults, saveOrderDefaults } = delivery();
  const customer = {
    sessionVersion: "one",
    profile,
    save: async () => {
      throw new Error("Unable to confirm the profile write");
    }
  };
  const intent = orderDefaults(
    { ...initialCheckoutValues, name: "Eve" },
    customer
  );
  assert.equal(await saveOrderDefaults(intent, customer), "failed");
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
    submitting(value) {
      state.isSubmitting = value;
    },
    edit(key, value) {
      view().edit(key);
      state.values = { ...state.values, [key]: value };
    }
  };
}

test("late profile delivery stays available for explicit use without rewriting a submitting form", async (t) => {
  const response = deferred();
  globalThis.fetch = () => response.promise;
  const form = checkout(t);
  form.view();
  form.submitting(true);
  carrier(directory);
  response.resolve(Response.json({ success: true, data: [branch] }));
  await flush();
  assert.equal(form.values.warehouses, "");
  form.submitting(false);
  form.view().replace();
  assert.equal(form.values.selectedBranch.value, ref);
});

test("late defaults preserve an erased contact and the edited delivery until explicit replacement", async (t) => {
  const response = deferred();
  globalThis.fetch = () => response.promise;
  const form = checkout(t);
  form.view(null);
  form.view();
  assert.equal(form.values.name, "Alice");
  form.edit("name", "");
  form.edit("city", "Typing");
  form.edit("mapCheck", { ref, status: "checking" });
  carrier(directory);
  response.resolve(Response.json({ success: true, data: [branch] }));
  await flush();
  assert.equal(form.values.name, "");
  assert.equal(form.values.city, "Typing");
  assert.equal(form.values.warehouses, "");
  assert.equal(form.values.mapCheck.status, "checking");
  form.view().replace();
  assert.equal(form.values.name, "Alice");
  assert.equal(form.values.selectedBranch.value, ref);
  assert.equal(form.values.mapCheck, null);
});

test("retrying after a directory outage keeps a manual draft pending explicit replacement", async (t) => {
  carrier(() => null);
  const form = checkout(t);
  form.view();
  await flush();
  assert.equal(form.view().status, "offline");
  form.edit("city", "New");
  assert.equal(form.view().status, "offline");
  carrier(directory);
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
  const lookups = carrier(directory);
  for (const index of [1, 0]) {
    requests[index].resolve(Response.json({ success: true, data: [branch] }));
    await flush();
  }
  assert.equal(form.values.name, "Ben");
  assert.equal(lookups.length, 1);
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

test("only a manual request to review after checkout focuses the new heading", async (t) => {
  const runner = createHookRunner();
  t.after(runner.unmount);
  const { AfterOrder } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms/Button": { Button: "button" },
    "@/hooks/useCustomer": {},
    "../AccountAuth": { AccountAuth: "auth" }
  })(resolve(src, "componets/organisms/AccountCheckout/AfterOrder.tsx"));
  const details = delivery().orderDefaults(
    { ...initialCheckoutValues, name: "Buyer" },
    null
  );
  const render = (result) =>
    runner.render(() => AfterOrder({ details, result }));
  const offer = render();
  assert.equal(offer.props.children, "checkout.keep");
  offer.props.onClick();
  const focused = [];
  const visit = (node) => {
    if (node.type === "h3") {
      assert.equal(node.props.tabIndex, -1);
      node.props.ref({
        focus: () => focused.push(node.props.children),
        scrollIntoView() {}
      });
    }
  };
  walk(render(), visit);
  walk(render(), visit);
  const failed = Promise.resolve("failed");
  render(failed);
  await flush();
  walk(render(failed), visit);
  assert.deepEqual(focused, ["checkout.review"]);
});

function addressActions(t, save) {
  const runner = createHookRunner();
  const customer = { status: "ready", profile, save };
  const defaults = { checking: false };
  const load = createLoader({
    react: runner.react,
    "next-intl": { useLocale: () => "uk", useTranslations: () => (key) => key },
    "@/componets/atoms/Button": { Button: "button" },
    "../ContactForm": { ContactForm: "contact" },
    "../AccountAuth": { AccountAuth: "auth" },
    "../AccountAuth/actions": {},
    "@/hooks/useCheckoutDefaults": { useCheckoutDefaults: () => defaults },
    formik: {
      useFormik: ({ onSubmit }) => ({
        values: initialCheckoutValues,
        handleSubmit: onSubmit
      })
    }
  });
  const folder = resolve(src, "componets/organisms");
  const { DeliveryForm } = load(
    resolve(folder, "AccountProfile/DeliveryForm.tsx")
  );
  const { AccountCheckout } = load(
    resolve(folder, "AccountCheckout/index.tsx")
  );
  let replaced = 0;
  globalThis.document = { activeElement: null, body: {} };
  t.after(() => {
    delete globalThis.document;
    runner.unmount();
  });
  return () =>
    runner.render(() => {
      const buttons = new Map();
      const descriptions = new Map();
      let form;
      let disabled;
      const tree = save
        ? DeliveryForm({ customer })
        : AccountCheckout({ customer, defaults, onReplace: () => replaced++ });
      const collect = ({ type, props }) => {
        if (typeof type === "function" && type.name === "Editor")
          return walk(type(props), collect);
        if (type === "form") form = props;
        if (type === "fieldset") disabled = props.disabled;
        if (props.id) descriptions.set(props.id, props.children);
        if (type !== "button" && !props.role) return;
        const control = {
          ...props,
          focus: () => (document.activeElement = control),
          scrollIntoView() {},
          click() {
            control.focus();
            return props.onClick({ currentTarget: control });
          }
        };
        if (typeof props.ref === "function") props.ref(control);
        else if (props.ref) props.ref.current = control;
        buttons.set(props.children, control);
      };
      walk(tree, collect);
      return {
        get: (key) => buttons.get(key),
        descriptions,
        replaced,
        form,
        disabled
      };
    });
}

for (const outcome of ["saved", "failed", "moved"]) {
  test(
    "implicit courier submission keeps keyboard focus after the field is disabled: " +
      outcome,
    async (t) => {
      const answer = deferred();
      const render = addressActions(t, () => answer.promise);
      const { form } = render();
      const input = { name: "house" };
      const other = { name: "lastName" };
      document.activeElement = input;
      form.ref.current = {
        querySelector: () => (document.activeElement === input ? input : null)
      };
      const pending = form.onSubmit({
        ...initialCheckoutValues,
        deliveryType: "courier",
        selectedCity: kyiv,
        city: kyiv.label,
        street: "Elm",
        house: "17"
      });
      const saving = render();
      assert.equal(saving.disabled, true);
      assert.equal(saving.get("profile.saving")["aria-disabled"], true);
      if (document.activeElement === input)
        document.activeElement = document.body;
      if (outcome === "moved") document.activeElement = other;
      answer.resolve(
        outcome === "failed"
          ? { error: "UNAVAILABLE" }
          : {
              profile: {
                ...profile,
                defaultDelivery: {
                  deliveryType: "courier",
                  settlementRef: kyiv.value,
                  deliveryCityRef: kyiv.deliveryCity,
                  cityLabel: kyiv.label,
                  street: "Elm",
                  house: "17"
                }
              }
            }
      );
      await pending;
      const result = render().get(
        outcome === "failed" ? "errors.UNAVAILABLE" : "delivery.saved"
      );
      assert.ok(result);
      assert.equal(
        document.activeElement,
        outcome === "moved" ? other : result
      );
    }
  );
}

test("checkout replacement focuses the safe choice and returns to the original control", (t) => {
  const render = addressActions(t);
  for (const choice of ["delivery.cancel", "checkout.replace"]) {
    render().get("checkout.fill").click();
    const confirm = render();
    const cancel = confirm.get("delivery.cancel");
    assert.equal(document.activeElement, cancel);
    assert.equal(
      confirm.descriptions.get(cancel["aria-describedby"]),
      "checkout.replaceHint"
    );
    confirm.get(choice).click();
    const result = render();
    assert.equal(document.activeElement, result.get("checkout.fill"));
    assert.equal(result.replaced, choice === "delivery.cancel" ? 0 : 1);
  }
});

for (const moved of [true, false]) {
  test(`address removal keeps focus on ${moved ? "another field" : "the result"} after confirmation`, async (t) => {
    const reply = deferred();
    const render = addressActions(t, () => reply.promise);
    const open = () => render().get("delivery.remove").click();
    open();
    const confirm = render();
    const cancel = confirm.get("delivery.cancel");
    assert.equal(document.activeElement, cancel);
    assert.equal(
      confirm.descriptions.get(cancel["aria-describedby"]),
      "delivery.confirmRemove"
    );
    cancel.click();
    const opener = render().get("delivery.remove");
    assert.equal(document.activeElement, opener);
    open();
    const pending = render().get("delivery.remove").click();
    const field = {};
    if (moved) document.activeElement = field;
    reply.resolve({ profile: { ...profile, defaultDelivery: null } });
    await pending;
    const result = render().get("delivery.removed");
    assert.ok(result);
    assert.equal(document.activeElement, moved ? field : result);
  });
}

test("a failed address removal focuses the error and keeps the existing address editable", async (t) => {
  const render = addressActions(t, async () => ({ error: "UNAVAILABLE" }));
  render().get("delivery.remove").click();
  await render().get("delivery.remove").click();
  const result = render();
  assert.equal(document.activeElement, result.get("errors.UNAVAILABLE"));
  assert.ok(result.get("delivery.remove"));
  assert.ok(result.get("delivery.save"));
});

function activeCheckout(t, { loading = false, basket, ...props } = {}) {
  const page = {
    portal: true,
    account: { authenticated: true, messages: {} },
    ...props
  };
  const runner = createHookRunner();
  let formRunner = createHookRunner();
  let activeRunner = runner;
  const changes = loadTs(resolve(src, "lib/accountChanges.ts"));
  const hooks = createLoader({
    react: runner.react,
    "@/lib/accountChanges": changes
  });
  const { useCheckoutSession } = hooks(
    resolve(src, "hooks/useCheckoutDefaults.ts")
  );
  const { applyAccountChange } = changes;
  let entries = 0;
  const { values } = mergeDefaults(
    initialCheckoutValues,
    new Set(),
    profile,
    resolved
  );
  const events = [];
  const answers = [];
  const sessionAnswers = [];
  let form;
  let completion;
  const customer = {
    status: "ready",
    sessionVersion: "one",
    profile: { ...profile, name: "Previous" },
    save: async () => {
      events.push("save");
      return { error: "UNAVAILABLE" };
    }
  };
  const cart = basket ?? {
    amountWithDiscount: 200,
    orderItems: [{ compositeId: "sku", quantity: 2 }],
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
  globalThis.window = Object.assign(new EventTarget(), {
    sessionStorage,
    crypto: globalThis.crypto
  });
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
  const { CartPromo } = createLoader({
    "cookies-next": { getCookie: () => null, deleteCookie: () => {} }
  })(resolve(src, "stores/cartPromo.ts"));
  if (!basket) cart.promo = new CartPromo(cart);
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
    "@/componets/organisms": {
      SaveDefault: "save",
      ContactForm: "contact",
      AccountCheckout: "account"
    },
    "@/hooks": { useStores: () => ({ cart, modal }) },
    "@/hooks/useCustomer": { useCustomer: () => customer },
    "@/hooks/useCheckoutDefaults": {
      useCheckoutDefaults: () => ({}),
      useCheckoutSession
    },
    "@/lib/cartAnalytics": {
      readReceipt: load(resolve(src, "lib/cartAnalytics.ts")).readReceipt,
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
    formik: {
      useFormik: (options) =>
        (form = {
          ...options,
          values,
          isSubmitting: false,
          submitForm: () => options.onSubmit(values)
        })
    }
  })(resolve(src, "componets/pages/CheckoutPage.tsx"));
  const requests = [];
  globalThis.fetch = async (url, init) => {
    events.push(url);
    requests.push({ body: JSON.parse(init.body), headers: init.headers });
    if (url === "/api/orders/session") {
      if (sessionAnswers.length) return sessionAnswers.shift();
      return Response.json({
        expiresAt: Date.now() + 60000,
        idempotencyKey: "v2." + "p".repeat(43)
      });
    }
    return answers.shift();
  };
  let alert;
  let tree;
  const render = () =>
    runner.render(() => {
      let view = CheckoutPage({
        notices: {
          reviewUnused: "unused",
          reviewAccess: "access",
          reviewSession: "session",
          reviewCurrent: "current",
          reviewGuest: "guest",
          startNew: "startNew",
          continueGuest: "continueGuest"
        },
        ...page
      });
      while (typeof view.type === "function") {
        if (view.key === undefined) view = view.type(view.props);
        else {
          activeRunner = formRunner;
          view = formRunner.render(() => view.type(view.props));
          activeRunner = runner;
        }
      }
      const find = (node, match) =>
        match(node)
          ? node.props
          : node?.props?.children &&
            [node.props.children]
              .flat()
              .map((child) => find(child, match))
              .find(Boolean);
      tree = view;
      alert = find(view, (node) => node?.props?.role === "alert");
      return find(view, (node) => node?.type === "save");
    });
  if (loading) {
    customer.status = "loading";
    render();
    assert.equal(entries, 0);
    customer.status = "ready";
  }
  if (page.account) {
    assert.equal(render().checked, false);
    render().onChange(true);
    assert.equal(render().checked, true);
  } else render();
  return {
    cart,
    events,
    saveOffer: render,
    answers,
    sessionAnswers,
    requests,
    customer,
    helpers,
    view: () => {
      render();
      return tree;
    },
    alert: () => {
      render();
      return alert;
    },
    entries: () => entries,
    get form() {
      return form;
    },
    switchBuyer: (event = "login") => {
      applyAccountChange(event);
      formRunner.unmount();
      formRunner = createHookRunner();
      return render();
    },
    submit: (overrides) => form.onSubmit({ ...values, ...overrides }),
    revoke: () => applyAccountChange("logout"),
    completion: () => completion
  };
}

test("a current branch and contacts suppress both save offers even after localized prefill", async (t) => {
  const checkout = activeCheckout(t);
  checkout.customer.profile = profile;
  const { values } = checkout.form;
  values.name = " Alice ";
  assert.equal(checkout.saveOffer(), undefined);
  values.selectedBranch = {
    ...values.selectedBranch,
    label: branch.DescriptionRu
  };
  values.warehouses = branch.DescriptionRu;
  assert.equal(checkout.saveOffer(), undefined);
  values.lastName = "Summer";
  assert.equal(checkout.saveOffer().available, true);
  values.lastName = profile.lastName;
  values.selectedBranch.value = "other";
  assert.equal(checkout.saveOffer().available, false);
  assert.equal(checkout.saveOffer().unverified, true);
  values.selectedBranch = delivery().warehouseOption(
    { ...branch, Ref: "other" },
    "ru"
  );
  assert.equal(checkout.saveOffer().available, true);
  values.selectedBranch = delivery().warehouseOption(branch, "ru");
  const orderRef = "k".repeat(43);
  checkout.answers.push(
    Response.json({ ok: true, receipt: {}, ref: orderRef })
  );
  await checkout.submit();
  assert.equal(checkout.completion().orderRef, orderRef);
  assert.equal(checkout.completion().details, undefined);
  assert.equal(checkout.events.includes("save"), false);
});

test("a current courier address omits both offers but a new apartment retains the choice", async (t) => {
  const checkout = activeCheckout(t);
  const { values } = checkout.form;
  Object.assign(values, {
    deliveryType: "courier",
    street: "Pine St",
    house: "4",
    apartment: "3"
  });
  checkout.customer.profile = {
    ...profile,
    defaultDelivery: delivery().toDefaultDelivery(values)
  };
  values.street = " Pine  St ";
  assert.equal(checkout.saveOffer(), undefined);
  values.apartment = "4";
  assert.equal(checkout.saveOffer().available, true);
  checkout.saveOffer().onChange(false);
  assert.equal(checkout.saveOffer().checked, false);
  checkout.answers.push(Response.json({ ok: true, receipt: {} }));
  await checkout.submit();
  assert.equal(
    checkout.completion().details.patch.defaultDelivery.apartment,
    "4"
  );
  assert.equal(checkout.events.includes("save"), false);
});

const mapPick = {
  externalId: ref,
  name: "Map branch 24",
  addressParts: { city: "Kyiv" }
};

function mapCheckout(
  t,
  {
    phone = false,
    guest = false,
    legacy = false,
    lastName = "Winter",
    pick = mapPick
  } = {}
) {
  const checkout = activeCheckout(t, { portal: !legacy });
  if (guest) {
    checkout.customer.status = "signedOut";
    checkout.view();
  }
  const { values, onSubmit, validationSchema } = checkout.form;
  const submission = () => {
    let contact, amount;
    walk(checkout.view(), (node) => {
      if (node.type === "contact") contact = node.props;
      if (node.props && "handleCheckout" in node.props) amount = node.props;
    });
    assert.ok(contact.submitButton);
    assert.equal(contact.submitButton, amount.submitButton);
    return {
      sending: contact.sending,
      reviewPending: contact.reviewPending,
      submitButton: contact.submitButton
    };
  };
  const form = mountForm({
    phone,
    submission,
    privateLookup: !guest,
    locale: phone ? "ru" : "uk",
    checkout: {
      initialValues: {
        ...values,
        lastName,
        ...(guest
          ? {
              city: "",
              warehouses: "",
              selectedCity: null,
              selectedBranch: null
            }
          : {
              warehouses: "Branch 7",
              selectedBranch: { label: "Branch 7", value: "old" }
            })
      },
      validationSchema,
      onSubmit
    }
  });
  submission().submitButton.current = form.submitButton.current;
  t.after(form.unmount);
  form.settlements.push(address);
  form.map.options.onSelect(pick);
  form.view();
  const submit = async () => {
    const submitted = form.formik.submitForm();
    form.view();
    assert.equal(form.formik.isSubmitting, true);
    await submitted;
    form.view();
    assert.equal(form.formik.isSubmitting, false);
  };
  return { ...checkout, form, submit };
}

function branchFocus(form, phone) {
  const body = {};
  const ownerDocument = { body, activeElement: body };
  const events = [];
  const target = {
    ownerDocument,
    focus: ({ preventScroll }) => {
      ownerDocument.activeElement = target;
      events.push(preventScroll);
    },
    scrollIntoView: ({ block }) => events.push(block)
  };
  const control = () =>
    phone ? form.view().pickers.warehouses : form.view().mapButton;
  control().ref.current = target;
  return { ownerDocument, control, events, target };
}

for (const phone of [true, false]) {
  for (const first of ["lookup", "carrier"]) {
    for (const outcome of ["offline", "closed"]) {
      test(`unresolved checkout reveals ${outcome} after ${first} answers first on ${phone ? "phone" : "desktop"}`, async (t) => {
        const { form, submit, requests, answers, helpers, cart } = mapCheckout(
          t,
          { phone, guest: true, legacy: true }
        );
        const { ownerDocument, events, target, control } = branchFocus(
          form,
          phone
        );
        const key = "guest-pending";
        helpers.savePendingOrderKey(key, { items: cart.orderItems });
        const response = deferred();
        answers.push(response.promise);
        const checking = submit();
        await flush();
        form.view();
        assert.equal(requests.length, 1);
        assert.equal(requests[0].body.replayOnly, true);
        const finishCarrier = () =>
          outcome === "closed"
            ? form.answerLookup({ ...branch, WarehouseStatus: "Closed" })
            : form.failLookup();
        if (first === "carrier") await finishCarrier();
        assert.deepEqual(events, []);
        response.resolve(
          Response.json({ error: "ORDER_NOT_FOUND" }, { status: 409 })
        );
        await checking;
        if (first === "lookup") {
          assert.deepEqual(events, []);
          await finishCarrier();
        }
        form.view();
        assert.equal(ownerDocument.activeElement, target);
        assert.deepEqual(events, [true, "center"]);
        assert.equal(control()["aria-describedby"], form.view().mapStatus.id);
        assert.equal(requests.length, 1);
        assert.equal(helpers.readPendingOrderKey(), key);
        answers.push(Response.json({ ok: true, receipt: {} }));
        await submit();
        assert.equal(requests.length, outcome === "offline" ? 2 : 1);
        if (outcome === "offline") {
          assert.equal(requests[1].body.idempotencyKey, key);
          assert.equal(requests[1].body.replayOnly, undefined);
        }
      });
    }
  }
}

for (const outcome of ["typing", "accepted", "review"]) {
  test(`an address reply after lookup leaves ${outcome} alone`, async (t) => {
    const { form, submit, answers, helpers } = mapCheckout(t, { phone: true });
    const { ownerDocument, events } = branchFocus(form, true);
    helpers.savePendingOrderKey("v2." + "u".repeat(43));
    const response = deferred();
    answers.push(response.promise);
    const checking = submit();
    await flush();
    form.view();
    response.resolve(
      outcome === "accepted"
        ? Response.json({ ok: true, receipt: {}, replayed: true })
        : Response.json(
            {
              error:
                outcome === "review" ? "ATTEMPT_CHANGED" : "ORDER_NOT_FOUND"
            },
            { status: 409 }
          )
    );
    await checking;
    if (outcome === "typing") ownerDocument.activeElement = {};
    await form.failLookup();
    assert.deepEqual(events, []);
  });
}

test("the first invalid contact label explains the error without opening a keyboard or a picker", async (t) => {
  const { form, submit, requests } = mapCheckout(t, {
    phone: true,
    lastName: " "
  });
  const { ownerDocument, events, target } = branchFocus(form, true);
  ownerDocument.activeElement = form.submitButton.current;
  const pending = submit();
  await pending;
  const { label } = form.view().lastName;
  assert.equal(label.props?.tabIndex, -1);
  assert.match(label.props["aria-label"], /labels.lastName.*required/);
  assert.deepEqual(events, []);
  label.props.ref.current = target;
  await form.answerLookup(branch);
  await submit();
  assert.deepEqual(events, [true, "center"]);
  assert.deepEqual(requests, []);
  ownerDocument.activeElement = {};
  await submit();
  assert.deepEqual(events, [true, "center"]);
});

test("a new invalid submission while the earlier lookup awaits a carrier still reveals the contact error", async (t) => {
  const { form, submit, answers, helpers } = mapCheckout(t, { phone: true });
  const { target, events } = branchFocus(form, true);
  helpers.savePendingOrderKey("v2." + "u".repeat(43));
  const response = deferred();
  answers.push(response.promise);
  const checking = submit();
  await flush();
  form.view();
  response.resolve(
    Response.json({ error: "ORDER_NOT_FOUND" }, { status: 409 })
  );
  await checking;
  await form.formik.setFieldValue("lastName", " ");
  form.view().lastName.label.props.ref.current = target;
  await submit();
  assert.deepEqual(events, [true, "center"]);
  await form.failLookup();
  assert.deepEqual(events, [true, "center"]);
});

test("a profile map outage explains why saving needs verification and links the retry", async () => {
  const form = mountForm({ phone: true, deliveryOnly: true });
  form.map.options.onSelect(mapPick);
  await form.failLookup();
  const fields = form.view();
  assert.equal(fields.mapStatus.children, "branchMap.profileOffline");
  assert.equal(fields.retry["aria-describedby"], fields.mapStatus.id);
  assert.equal(fields.pickers.warehouses["aria-describedby"], undefined);
  const { ownerDocument, target } = branchFocus(form, true);
  fields.retry.ref.current = target;
  ownerDocument.activeElement = form.submitButton.current;
  Object.assign(form.formik, { submitCount: 1, isValid: false });
  form.view();
  assert.equal(ownerDocument.activeElement, target);
});

test("a late map outage is also explained beside an enabled manual retry while the buyer edits", async (t) => {
  const checkout = activeCheckout(t, { portal: false });
  checkout.customer.status = "signedOut";
  checkout.view();
  checkout.helpers.savePendingOrderKey("guest-pending", {
    items: checkout.cart.orderItems
  });
  checkout.answers.push(
    Response.json({ error: "ORDER_NOT_FOUND" }, { status: 409 })
  );
  await checkout.submit({ mapCheck: { ref, status: "checking" } });
  checkout.form.values.mapCheck = { ref, status: "offline" };
  let amount;
  walk(checkout.view(), (node) => {
    if (node.props && "handleCheckout" in node.props) amount = node.props;
  });
  assert.equal(amount.hasPendingOrder, true);
  assert.equal(amount.lookupOnly, false);
  assert.equal(amount.manualDeliveryHint, "ContactForm.branchMap.offline");
});

test("map validation includes a simultaneous edit made without validating on change", async (t) => {
  const { form } = mapCheckout(t);
  await form.formik.setFieldValue("lastName", "", false);
  await form.answerLookup({ ...branch, WarehouseStatus: "Closed" });
  assert.ok(form.formik.errors.lastName);
  assert.ok(form.formik.errors.warehouses);
});

for (const phone of [false, true]) {
  const screen = phone ? "phone" : "desktop";
  for (const status of ["Closed", "Working"]) {
    test(`invalid surname submit preserves a delayed ${status} map result on ${screen}`, async (t) => {
      const { form, requests, submit } = mapCheckout(t, {
        phone,
        lastName: "   "
      });
      await submit();
      assert.ok(form.formik.errors.lastName);
      await form.answerLookup({ ...branch, WarehouseStatus: status });
      const { values } = form.formik;
      const fields = form.view();
      const expected =
        status === "Closed"
          ? ""
          : phone
            ? branch.DescriptionRu
            : branch.Description;
      assert.equal(
        phone
          ? fields.pickers.warehouses.value
          : fields.warehouses.currentValue,
        expected
      );
      assert.equal(values.city, kyiv.label);
      assert.equal(form.estimate.cityRef, kyiv.deliveryCity);
      assert.equal(
        delivery().toDefaultDelivery(values)?.warehouseRef,
        status === "Closed" ? undefined : ref
      );
      assert.ok(form.formik.errors.lastName);
      assert.deepEqual(requests, []);
    });
  }

  test(`valid submit cannot order a pending or closed map branch on ${screen}`, async (t) => {
    const { form, submit, requests, helpers } = mapCheckout(t, {
      phone,
      guest: phone
    });
    const { ownerDocument, control, events, target } = branchFocus(form, phone);
    if (phone) ownerDocument.activeElement = form.submitButton.current;
    await submit();
    assert.deepEqual(form.formik.errors, {});
    assert.equal(requests.length, 0);
    assert.equal(helpers.readPendingOrderKey(), null);
    assert.ok(form.view().statuses.includes("branchMap.checking"));
    assert.equal(ownerDocument.activeElement, target);
    assert.deepEqual(events, [true, "center"]);
    assert.ok(form.view().mapStatus.id);
    assert.equal(control()["aria-describedby"], form.view().mapStatus.id);
    await form.answerLookup({ ...branch, WarehouseStatus: "Closed" });
    assert.equal(form.formik.values.warehouses, "");
    assert.ok(form.view().alerts.includes("branchMap.unavailable"));
    assert.deepEqual(events, [true, "center"]);
    ownerDocument.activeElement = phone
      ? ownerDocument.body
      : form.submitButton.current;
    await submit();
    assert.ok(form.formik.errors.warehouses);
    assert.equal(ownerDocument.activeElement, target);
    assert.deepEqual(events, [true, "center", true, "center"]);
    assert.equal(control()["aria-describedby"], form.view().mapStatus.id);
    assert.equal(form.map.opens, 0);
    assert.equal(form.view().sheet, undefined);
    assert.deepEqual(requests, []);
    assert.equal(helpers.readPendingOrderKey(), null);
  });

  test(`a delayed map outage respects a new focus after a blocked submit on ${screen}`, async (t) => {
    const { form, submit, requests } = mapCheckout(t, { phone });
    const { ownerDocument, events, target } = branchFocus(form, phone);
    await submit();
    const input = {};
    ownerDocument.activeElement = input;
    await form.failLookup();
    assert.equal(ownerDocument.activeElement, input);
    assert.ok(form.view().retry);
    assert.deepEqual(events, [true, "center"]);
    form.view().retry.onClick();
    form.view();
    await submit();
    assert.equal(ownerDocument.activeElement, input);
    ownerDocument.activeElement = ownerDocument.body;
    await form.answerLookup(branch);
    assert.deepEqual(events, [true, "center"]);
    assert.notEqual(ownerDocument.activeElement, target);
    assert.deepEqual(requests, []);
  });
}

test("a checked map address requires a fresh press and sends the canonical address only", async (t) => {
  const { form, submit, requests, answers, helpers } = mapCheckout(t, {
    phone: true
  });
  await submit();
  await form.answerLookup(branch);
  assert.equal(requests.length, 0);
  assert.equal(helpers.readPendingOrderKey(), null);
  assert.equal(form.view().pickers.warehouses.value, branch.DescriptionRu);
  answers.push(Response.json({ ok: true, receipt: {} }));
  await submit();
  assert.equal(requests.length, 2);
  for (const body of [requests[0].body.checkout, requests[1].body]) {
    assert.equal(body.city, kyiv.label);
    assert.equal(body.warehouses, branch.Description);
    assert.ok(!JSON.stringify(body).includes(ref));
  }
});

test("a map reply merges contact edits batched before the next Formik render and validates the result", async (t) => {
  const { form, submit, requests, answers } = mapCheckout(t);
  form.formik.handleChange({ target: { name: "name", value: "Ada" } });
  form.formik.handleChange({ target: { name: "lastName", value: "" } });
  await form.answerLookup(branch);
  assert.equal(form.formik.values.name, "Ada");
  assert.equal(form.formik.values.lastName, "");
  assert.ok(form.formik.errors.lastName);
  assert.equal(
    delivery().toDefaultDelivery(form.formik.values)?.warehouseRef,
    ref
  );
  await submit();
  assert.deepEqual(requests, []);
  form.formik.handleChange({ target: { name: "lastName", value: "Green" } });
  form.view();
  answers.push(Response.json({ ok: true, receipt: {} }));
  await submit();
  assert.equal(requests[1].body.name, "Ada");
  assert.equal(requests[1].body.lastName, "Green");
  assert.equal(requests[1].body.warehouses, branch.Description);
});

test("a new map pick preserves a contact change batched before the next Formik render", async (t) => {
  const { form } = mapCheckout(t, { phone: true, guest: true });
  form.formik.handleChange({ target: { name: "name", value: "Ada" } });
  form.map.options.onSelect({
    ...mapPick,
    externalId: undefined,
    name: "Branch 7"
  });
  await form.answerLookup(branch);
  assert.equal(form.formik.values.name, "Ada");
  assert.equal(form.formik.values.warehouses, "Branch 7");
  assert.equal(form.formik.values.mapCheck, null);
});

test("pending map verification only allows an immediate lookup of an earlier uncertain sale", async (t) => {
  const { form, submit, requests, answers, helpers } = mapCheckout(t);
  const key = "v2." + "u".repeat(43);
  helpers.savePendingOrderKey(key);
  const withheld = deferred();
  answers.push(withheld.promise);
  const checking = submit();
  await flush();
  assert.equal(requests[1]?.body.idempotencyKey, key);
  assert.equal(requests[1].body.replayOnly, true);
  const snapshot = structuredClone(form.formik.values);
  await form.answerLookup({ ...branch, WarehouseStatus: "Closed" });
  assert.deepEqual(form.formik.values, snapshot);
  withheld.resolve(
    Response.json({ error: "ATTEMPT_CHANGED" }, { status: 409 })
  );
  await checking;
  form.view();
  assert.equal(form.formik.values.warehouses, "");
  assert.equal(form.estimate.cityRef, kyiv.deliveryCity);
  assert.equal(helpers.readPendingOrderKey(), key);
});

test("pending map verification forces lookup even if the previous basket still matches", async (t) => {
  const { submit, answers, requests, helpers } = activeCheckout(t);
  answers.push(Response.json({ error: "UPSTREAM_ERROR" }, { status: 503 }));
  await submit();
  const key = helpers.readPendingOrderKey();
  assert.ok(key);
  answers.push(Response.json({ ok: true, receipt: {}, replayed: true }));
  await submit({ mapCheck: { ref, status: "checking" } });
  assert.equal(requests.length, 3);
  assert.equal(requests[2].body.idempotencyKey, key);
  assert.equal(requests[2].body.replayOnly, true);
  assert.equal(helpers.readPendingOrderKey(), null);
});

test("a map check keeps a protected checkout in recovery mode for a previous guest key", async (t) => {
  const { submit, answers, requests, helpers, cart } = activeCheckout(t);
  const key = "earlier-guest-order";
  helpers.savePendingOrderKey(key, { items: cart.orderItems });
  answers.push(
    Response.json({ error: "ORDER_NOT_FOUND" }, { status: 409 }),
    Response.json({ ok: true, receipt: {}, replayed: true })
  );
  await submit({ mapCheck: { ref, status: "checking" } });
  assert.equal(helpers.readPendingOrder().replayOnly, true);
  await submit();
  assert.equal(requests.length, 2);
  for (const { headers, body } of requests) {
    assert.equal(headers["x-order-recovery"], "1");
    assert.equal(body.idempotencyKey, key);
    assert.equal(body.replayOnly, true);
  }
  assert.equal(helpers.readPendingOrderKey(), null);
});

test("a map pick without a branch reference remains a text-only guest address", async (t) => {
  const { form, submit, requests, answers } = mapCheckout(t, {
    guest: true,
    pick: { ...mapPick, externalId: undefined }
  });
  assert.deepEqual(form.branchLookups, []);
  assert.deepEqual(form.view().statuses, []);
  assert.equal(delivery().toDefaultDelivery(form.formik.values), null);
  answers.push(Response.json({ ok: true, receipt: {} }));
  await submit();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.warehouses, mapPick.name);
  assert.equal(requests[1].body.city, "Kyiv");
});

test("a missing map settlement keeps the explicit one-order guest option without a saved address", async (t) => {
  const { form, submit, requests, answers } = mapCheckout(t, {
    guest: true,
    phone: true
  });
  form.settlements.length = 0;
  await submit();
  await form.answerLookup(branch);
  assert.equal(requests.length, 0);
  assert.equal(delivery().toDefaultDelivery(form.formik.values), null);
  assert.ok(form.view().retry);
  assert.equal(form.view().mapStatus.children, "branchMap.offline");
  answers.push(Response.json({ ok: true, receipt: {} }));
  await submit();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.city, "Kyiv");
  assert.equal(requests[1].body.warehouses, mapPick.name);
});

test("a timed out map check leaves a guest text address available only for manual confirmation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { form, submit, requests, answers } = mapCheckout(t, {
    guest: true,
    phone: true
  });
  await submit();
  assert.equal(requests.length, 0);
  t.mock.timers.tick(7_999);
  await flush();
  assert.ok(form.view().statuses.includes("branchMap.checking"));
  t.mock.timers.tick(1);
  await flush();
  assert.ok(form.view().retry);
  assert.ok(form.view().statuses.includes("branchMap.offline"));
  assert.equal(form.branchLookups[0].signal.aborted, true);
  assert.equal(delivery().toDefaultDelivery(form.formik.values), null);
  await form.answerLookup({ ...branch, WarehouseStatus: "Closed" });
  assert.equal(form.formik.values.warehouses, mapPick.name);
  assert.deepEqual(requests, []);
  answers.push(Response.json({ ok: true, receipt: {} }));
  await submit();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.warehouses, mapPick.name);
  assert.equal(requests[1].body.city, "Kyiv");
});

test("checkout locks details, replacement and saving during prepare and send, then unlocks on refusal", async (t) => {
  const checkout = activeCheckout(t);
  const prepare = deferred();
  const send = deferred();
  const calls = [];
  globalThis.fetch = (url) => {
    calls.push(url);
    return url === "/api/orders/session" ? prepare.promise : send.promise;
  };
  const check = (locked) => {
    const controls = [];
    let status;
    walk(checkout.view(), (node) => {
      if (node.type === "contact") assert.equal(node.props.sending, locked);
      if (node.type === "fieldset" && node.props.disabled && node.props.inert) {
        walk(node, (child) => {
          if (["account", "contact", "save"].includes(child.type))
            controls.push(child.type);
        });
      }
      if (node.props?.role === "status") status = node.props.children;
    });
    assert.deepEqual(controls, locked ? ["account", "contact", "save"] : []);
    if (locked) assert.equal(status, "Button.Order.pending");
  };
  check(false);
  const sending = checkout.submit();
  await flush();
  assert.deepEqual(calls, ["/api/orders/session"]);
  check(true);
  prepare.resolve(Response.json({ idempotencyKey: "v2." + "k".repeat(43) }));
  await flush();
  assert.deepEqual(calls, ["/api/orders/session", "/api/sendOrder"]);
  check(true);
  send.resolve(Response.json({ error: "INVALID_ORDER" }, { status: 400 }));
  await sending;
  check(false);
});

test("a stalled session preparation unlocks the current form and cannot send late", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const checkout = activeCheckout(t);
  const slow = deferred();
  const requests = [];
  globalThis.fetch = (url, { signal }) => {
    requests.push({ url, signal });
    return slow.promise;
  };
  const sending = checkout.submit();
  await flush();
  t.mock.timers.tick(25_000);
  await flush();
  assert.equal(requests[0].signal?.aborted, true);
  await sending;
  assert.equal(checkout.helpers.readPendingOrderKey(), null);
  walk(checkout.view(), (node) => {
    if (node.type === "form") assert.equal(node.props["aria-busy"], false);
  });
  slow.resolve(Response.json({ idempotencyKey: "v2." + "k".repeat(43) }));
  await flush();
  assert.deepEqual(
    requests.map((request) => request.url),
    ["/api/orders/session"]
  );
});

test("submitting closes the delivery picker and stops a late map lookup from editing the order", async () => {
  const form = mountForm({ phone: true });
  form.settlements.push(address);
  form.view().pickers.city.onOpen();
  assert.ok(form.view().sheet);
  form.formik.isSubmitting = true;
  assert.equal(form.view().sheet, undefined);
  assert.equal(form.map.options.enabled, false);
  form.formik.isSubmitting = false;
  assert.equal(form.view().sheet, undefined);
  assert.equal(form.map.options.enabled, true);
  form.map.options.onSelect({
    externalId: ref,
    name: "Branch 24",
    addressParts: { city: "Kyiv" }
  });
  assert.equal(form.branchLookups.length, 1);
  form.formik.isSubmitting = true;
  form.view();
  const frozen = structuredClone(form.formik.values);
  await form.answerLookup(branch);
  assert.deepEqual(form.formik.values, frozen);
  form.formik.isSubmitting = false;
  form.view();
  assert.equal(form.formik.values.city, kyiv.label);
  assert.equal(form.formik.values.selectedBranch.value, ref);
  assert.equal(form.formik.values.mapCheck, null);
});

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
  assert.deepEqual(events, [
    "/api/orders/session",
    "/api/sendOrder",
    "CheckOut.ordersPaused"
  ]);
  assert.equal(checkout.requests[0].body.sessionVersion, "one");
  assert.equal(checkout.requests[0].body.checkout.expectedTotal, 200);
  assert.equal(checkout.requests[1].body.version, 2);
  assert.equal(checkout.requests[1].body.sessionVersion, undefined);
  await submit();
  const { details, result } = checkout.completion();
  assert.equal(await result, "failed");
  assert.equal(
    await delivery().saveOrderDefaults(details, checkout.customer),
    "failed"
  );
  assert.deepEqual(events.slice(3), [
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
    "/api/orders/session",
    "/api/sendOrder",
    "clear",
    "accepted"
  ]);
  assert.equal(checkout.completion(), undefined);
  assert.equal(checkout.helpers.readPendingOrderKey(), "new");
});

test("a recovered guest order after login does not update the profile or record a second purchase", async (t) => {
  const checkout = activeCheckout(t);
  const key = "v2." + "x".repeat(43);
  checkout.helpers.savePendingOrderKey(key);
  checkout.answers.push(
    Response.json({ ok: true, receipt: {}, replayed: true })
  );
  await checkout.submit();
  assert.deepEqual(checkout.events, [
    "/api/orders/session",
    "/api/sendOrder",
    "clear",
    "accepted"
  ]);
  assert.equal(checkout.requests[1].body.idempotencyKey, key);
  assert.equal(checkout.helpers.readPendingOrderKey(), null);
  assert.equal(checkout.completion(), undefined);
});

test("a changed account during private preflight leaves the next checkout untouched", async (t) => {
  const checkout = activeCheckout(t);
  const wait = deferred();
  globalThis.fetch = (url) => {
    checkout.events.push(url);
    return wait.promise;
  };
  const submitted = checkout.submit();
  await flush();
  checkout.revoke();
  checkout.helpers.savePendingOrderKey("new");
  wait.resolve(Response.json({ idempotencyKey: "v2." + "g".repeat(43) }));
  await submitted;
  assert.deepEqual(checkout.events, ["/api/orders/session"]);
  assert.equal(checkout.helpers.readPendingOrderKey(), "new");
});

test("the displayed total must be reviewed again if a stock refresh changes it", async (t) => {
  const checkout = activeCheckout(t);
  checkout.cart.refetchProductsInTheCart = async () => {
    checkout.cart.amountWithDiscount = 250;
  };
  await checkout.submit();
  assert.equal(checkout.helpers.readPendingOrderKey(), null);
  assert.equal(checkout.requests.length, 0);
});

function receipt(t, data) {
  const runner = createHookRunner();
  t.after(runner.unmount);
  const events = [];
  const { ModalCompletionOrder } = createLoader({
    react: runner.react,
    "next/dynamic": () => "after-order",
    "next-intl": {
      useLocale: () => "uk",
      useTranslations: () => (key) => key,
      NextIntlClientProvider: "messages"
    },
    "@/utils/navigation": {
      useRouter: () => ({ replace: (path) => events.push(path) })
    },
    "@/componets/atoms/Button": { Button: "button" },
    "@/componets/atoms/Modal": {
      Modal: Object.assign(() => null, {
        Header: "header",
        Body: "section",
        Footer: "footer"
      })
    }
  })(resolve(src, "componets/molecules/Modals/ModalCompletionOrder/index.tsx"));
  return {
    events,
    view(details = data) {
      const modal = runner.render(() =>
        ModalCompletionOrder({
          open: true,
          data: details,
          onClose: () => events.push("close")
        })
      );
      const view = { dismiss: modal.props.onClose };
      walk(modal, (node) => {
        if (node.type === "button" && node.props.children === "viewOrder") {
          view.open = node.props.onClick;
        }
        if (node.type === "button") view.back = node.props;
        if (node.type === "after-order") view.review = node.props;
      });
      return view;
    }
  };
}

test("opening support in an order dismisses the global completion without redirecting home", (t) => {
  const receiptModal = receipt(t, { orderRef: "z".repeat(43) });
  receiptModal.view().open();
  const runner = createHookRunner();
  t.after(runner.unmount);
  const { OrderDialog } = createLoader({
    react: runner.react,
    "next-intl": { useTranslations: () => (key) => key },
    "@/utils/navigation": { Link: "a" },
    "@/hooks/useOrderView": { useOrderView: () => ({}) },
    "@/componets/atoms/Modal": {
      Modal: Object.assign(() => null, { Header: "header" })
    },
    "../OrderHistory/OrderFacts": {},
    "./OrderActions": {},
    "./OrderProposal": {}
  })(resolve(src, "componets/organisms/OrderDialog/index.tsx"));
  const props = receiptModal.view().review;
  const dialog = runner.render(() => OrderDialog(props));
  walk(dialog, (node) => {
    if (node.props?.href === "/contacts") node.props.onClick();
  });
  assert.deepEqual(receiptModal.events, ["close"]);
});

test("return and dismissal wait for an accepted profile save, then allow leaving even on failure", async (t) => {
  const write = deferred();
  const dialog = receipt(t, {
    details: { owner: "one" },
    result: write.promise
  });
  const pending = dialog.view();
  pending.dismiss?.();
  if (!pending.back.disabled) pending.back.onClick();
  assert.deepEqual(dialog.events, []);
  assert.ok(pending.review);
  write.resolve("failed");
  await flush();
  const failed = dialog.view();
  assert.ok(!failed.back.disabled);
  assert.ok(failed.review);
  const retry = deferred();
  failed.review.onSaving(retry.promise);
  assert.equal(dialog.view().back.disabled, true);
  retry.resolve("saved");
  await flush();
  dialog.view().back.onClick();
  assert.deepEqual(dialog.events, ["/", "close"]);
});

test("removing personal details immediately unlocks a pending completion", (t) => {
  const dialog = receipt(t, {
    details: { owner: "one" },
    result: deferred().promise
  });
  assert.equal(dialog.view().back.disabled, true);
  const cleared = dialog.view(null);
  assert.equal(cleared.review, undefined);
  cleared.dismiss();
  assert.deepEqual(dialog.events, ["/", "close"]);
});

test("a definitively unused checkout waits for another confirmation before preparing a fresh order", async (t) => {
  const checkout = activeCheckout(t);
  const old = "v2." + "a".repeat(43);
  checkout.helpers.savePendingOrderKey(old);
  checkout.answers.push(
    Response.json({ error: "ATTEMPT_UNUSED" }, { status: 409 })
  );
  await checkout.submit();
  assert.equal(checkout.helpers.readPendingOrderKey(), null);
  assert.equal(checkout.alert().children[0].props.children, "unused");
  assert.deepEqual(checkout.events, ["/api/orders/session", "/api/sendOrder"]);
  checkout.answers.push(Response.json({ ok: true, receipt: {} }));
  await checkout.submit();
  assert.ok(checkout.requests[2].body.checkout);
  assert.notEqual(checkout.requests[3].body.idempotencyKey, old);
  assert.equal(checkout.events.filter((e) => e === "purchase").length, 1);
});

test("unknown, unauthorized and incompatible responses keep the pending checkout", async (t) => {
  const checkout = activeCheckout(t);
  const old = "v2." + "a".repeat(43);
  checkout.helpers.savePendingOrderKey(old);
  for (const [status, error] of [
    [403, "ORDER_ACCESS"],
    [409, "ATTEMPT_CHANGED"],
    [409, "UNKNOWN"],
    [503, "ATTEMPT_UNUSED"],
    [400, "INVALID_ORDER"]
  ]) {
    checkout.answers.push(Response.json({ error }, { status }));
    await checkout.submit();
    assert.equal(checkout.helpers.readPendingOrderKey(), old, error);
  }
  assert.equal(checkout.events.filter((e) => e === "/api/sendOrder").length, 5);
});

for (const correction of ["promocode", "quantity"]) {
  test(`a key-only V2 lookup accepts a corrected ${correction} on the same page without a new order`, async (t) => {
    const checkout = activeCheckout(t);
    const { cart, helpers, answers, submit, requests, events } = checkout;
    const key = "v2." + "k".repeat(43);
    helpers.savePendingOrderKey(key);
    answers.push(Response.json({ error: "ATTEMPT_CHANGED" }, { status: 409 }));
    await submit();
    assert.equal(checkout.alert().children[0].props.children, "access");
    assert.deepEqual(
      JSON.parse(window.sessionStorage.getItem("pendingOrderKey")),
      { key }
    );

    if (correction === "promocode") {
      answers.push(
        Response.json({ error: "PROMOCODE_INVALID" }, { status: 400 })
      );
      cart.promo.edit("WINTER");
      cart.promo.apply();
      await flush();
      assert.equal(cart.promo.error, "PROMOCODE_INVALID");
    } else {
      cart.orderItems = [{ compositeId: "sku", quantity: 3 }];
      cart.selectedProducts.sku.quantity = 3;
      cart.amountWithDiscount = 300;
    }

    const ref = "r".repeat(43);
    answers.push(Response.json({ ok: true, ref, replayed: true, receipt: {} }));
    await submit();
    const lookups = requests.filter(({ body }) => body.idempotencyKey);
    assert.equal(lookups.length, 2);
    const [first, retry] = lookups.map(({ body }) => body);
    assert.equal(first.idempotencyKey, key);
    assert.equal(first.version, 2);
    assert.equal(first.replayOnly, true);
    assert.equal(first.promocode, undefined);
    assert.deepEqual(first.items, [{ compositeId: "sku", quantity: 2 }]);
    assert.deepEqual(retry, {
      ...first,
      ...(correction === "promocode"
        ? { promocode: "WINTER" }
        : { items: [{ compositeId: "sku", quantity: 3 }], expectedTotal: 300 })
    });
    assert.equal(
      requests.some(({ body }) => body.checkout),
      false
    );
    assert.equal(checkout.completion().orderRef, ref);
    assert.equal(helpers.readPendingOrderKey(), null);
    assert.deepEqual(
      events.filter((event) => ["purchase", "save", "clear"].includes(event)),
      ["clear"]
    );
  });
}

test("completion keeps the exact accepted reference for the dialog and no profile data on replay", async (t) => {
  const checkout = activeCheckout(t);
  const ref = "p".repeat(43);
  checkout.answers.push(Response.json({ ok: true, receipt: {}, ref }));
  await checkout.submit();
  assert.equal(checkout.completion()?.orderRef, ref);
  assert.equal(checkout.completion()?.details.owner, "one");
  checkout.answers.push(
    Response.json({ ok: true, receipt: {}, ref, replayed: true })
  );
  await checkout.submit();
  assert.equal(checkout.completion()?.orderRef, ref);
  assert.equal(checkout.completion()?.details, undefined);
  assert.equal(
    checkout.events.filter((value) => value === "purchase").length,
    1
  );
});

test("protected checkout binds both requests to the reviewed cost quote and keeps the pending key private", async (t) => {
  const checkout = activeCheckout(t);
  const { cart, answers, requests, submit, helpers, events } = checkout;
  const promoQuoteId = "a".repeat(64);
  cart.amountWithDiscount = 266.9;
  Object.assign(cart.promo, {
    input: "WINTER",
    name: "WINTER",
    quote: {
      mode: "cost",
      name: "WINTER",
      quoteId: promoQuoteId,
      totalKop: 26690
    }
  });
  answers.push(Response.json({ error: "UPSTREAM_ERROR" }, { status: 503 }));
  await submit();
  const draft = requests[0].body.checkout;
  assert.equal(draft.promoQuoteId, promoQuoteId);
  assert.equal(draft.expectedTotal, 266.9);
  assert.equal(draft.promocode, "WINTER");
  const key = requests[1].body.idempotencyKey;
  assert.deepEqual(requests[1].body, { ...draft, idempotencyKey: key });
  assert.deepEqual(
    JSON.parse(window.sessionStorage.getItem("pendingOrderKey")),
    { key }
  );
  assert.equal(requests[1].headers["x-customer-action"], "1");
  cart.promo.edit("");
  cart.orderItems = [{ compositeId: "sku", quantity: 3 }];
  cart.selectedProducts.sku.quantity = 3;
  cart.amountWithDiscount = 300;
  answers.push(Response.json({ error: "ATTEMPT_CHANGED" }, { status: 409 }));
  await submit({ name: "Other" });
  assert.equal(checkout.alert().children[0].props.children, "access");
  assert.equal(helpers.readPendingOrderKey(), key);
  assert.deepEqual(requests.at(-1).body, {
    ...draft,
    idempotencyKey: key,
    name: "Other",
    expectedTotal: 300,
    replayOnly: true
  });
  const ref = "x".repeat(43);
  const receipt = {
    transaction_id: "77",
    currency: "UAH",
    value: 266.9,
    packing: 20,
    items: [{ item_id: "sku", item_name: "Coal", price: 123.45, quantity: 2 }]
  };
  answers.push(Response.json({ ok: true, receipt, ref, replayed: true }));
  await submit();
  assert.equal(requests.at(-1).body.idempotencyKey, key);
  assert.equal(requests.at(-1).body.replayOnly, true);
  assert.equal(requests.at(-1).body.name, draft.name);
  assert.equal(requests.at(-1).body.promocode, "WINTER");
  assert.deepEqual(requests.at(-1).body.items, draft.items);
  assert.equal(requests.at(-1).body.promoQuoteId, promoQuoteId);
  assert.equal(checkout.completion().orderRef, ref);
  assert.equal(checkout.completion().basketChanged, true);
  assert.equal(checkout.completion().confirmation, "CheckOut.earlierOrder");
  assert.equal(helpers.readPendingOrderKey(), null);
  assert.deepEqual(
    events.filter((event) => ["save", "purchase", "clear"].includes(event)),
    []
  );
});

test("a retired cost quote prompts a fresh review and does not start a legacy retry", async (t) => {
  const { cart, answers, requests, submit, helpers } = activeCheckout(t);
  Object.assign(cart.promo, {
    input: "WINTER",
    name: "WINTER",
    quote: {
      mode: "cost",
      name: "WINTER",
      quoteId: "a".repeat(64),
      totalKop: 20000
    }
  });
  answers.push(Response.json({ error: "PROMOCODE_CHANGED" }, { status: 409 }));
  await submit();
  assert.equal(helpers.readPendingOrderKey(), null);
  assert.equal(cart.promo.changed, true);
  assert.deepEqual(requests[2].body, {
    name: "WINTER",
    items: cart.orderItems
  });
  assert.equal(requests.length, 3);
});

test("a changed basket while opening a protected session cannot reserve the earlier selection", async (t) => {
  const { cart, submit, helpers, events } = activeCheckout(t);
  const response = deferred();
  globalThis.fetch = (url) => {
    events.push(url);
    return response.promise;
  };
  const submitting = submit();
  await flush();
  cart.orderItems = [{ compositeId: "sku", quantity: 3 }];
  cart.selectedProducts.sku.quantity = 3;
  response.resolve(Response.json({ idempotencyKey: "v2." + "a".repeat(43) }));
  await submitting;
  assert.equal(helpers.readPendingOrderKey(), null);
  assert.equal(events.includes("/api/sendOrder"), false);
});

function personalCheckout(t, authenticated = true) {
  const checkout = activeCheckout(t, {
    account: { authenticated, messages: {} }
  });
  const { customer, cart } = checkout;
  customer.profile = {
    ...customer.profile,
    benefit: { mode: "percent", percent: 10 }
  };
  const quote = {
    pricingVersion: 1,
    quoteId: "Q".repeat(43),
    canSubmit: true,
    goodsKop: 19405,
    expiresAt: Date.now() + 60000,
    packingState: "none",
    totalKop: 19405
  };
  cart.personal = {
    active: true,
    connect() {},
    quote,
    current: (session, delivery) =>
      session === "one" && delivery === "warehouse"
        ? cart.personal.quote
        : null,
    review: () => checkout.events.push("review")
  };
  cart.amountWithDiscount = 194.05;
  checkout.switchBuyer();
  return checkout;
}

async function agedCheckout(t, choice = "personal", promocode) {
  const issuedAt = Date.now();
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, setItem: () => {} }
  });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const products = ["first", "second"].map((compositeId) => ({
    attributes: {
      compositeId,
      name: compositeId,
      price: 100,
      discount: 0,
      numberOf: 5
    }
  }));
  let stalled;
  const { Cart } = createLoader({
    "./cartPricing": loadTs(resolve(src, "stores/cartPricing.ts")),
    "@/lib/publicGraphql": {
      queryPublicGraphql: async () =>
        stalled?.promise ?? { products: { data: structuredClone(products) } }
    },
    "@/query/schema": { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: "query" },
    "@/utils/helpers": {
      ...load(resolve(src, "utils/helpers/calculeteAmountWithDiscount.ts")),
      ...load(resolve(src, "utils/helpers/stock.ts")),
      getLocale: ({ locale }) => locale
    },
    "@/utils/variables": {
      cookiesKeys: { promocode: "promo" },
      localStorageKeys: { cart: "cart" }
    },
    "cookies-next": { getCookie: () => null, setCookie: () => {} }
  })(resolve(src, "stores/cart.ts"));
  const cart = new Cart({ localization: { locale: "uk" } });
  for (const product of products) cart.addProductToCart(product);
  const checkout = activeCheckout(t, { basket: cart });
  await flush();
  const option = (choice, unitKop) => ({
    choice,
    canSubmit: true,
    lines: products.map(({ attributes }, i) => ({
      compositeId: attributes.compositeId,
      lineId: i + 1,
      quantity: 1,
      unitKop,
      lineKop: unitKop,
      benefitLabel: choice === "personal" ? "personal" : "base",
      notice: null
    })),
    goodsKop: unitKop * 2,
    totalKop: unitKop * 2,
    packingState: "none",
    packingKop: 0,
    savingsKop: 20000 - unitKop * 2,
    personalSavingsKop: 20000 - unitKop * 2
  });
  const personal = option("personal", 9000);
  const ordinary = option("ordinary", 10000);
  const prices = {
    ...(choice === "personal" ? personal : ordinary),
    alternatives: [choice === "personal" ? ordinary : personal],
    regularKop: choice === "personal" ? 18000 : 20000,
    pricingVersion: 1,
    quoteId: "a".repeat(43),
    termsVersion: "c".repeat(64),
    issuedAt,
    expiresAt: issuedAt + 600_000
  };
  const refreshed = deferred();
  const submitRequest = globalThis.fetch;
  let checks = 0;
  globalThis.fetch = (url, init) => {
    if (url === "/api/promocode")
      return Response.json({ mode: "percent", promocode });
    if (url !== "/api/account/quote") return submitRequest(url, init);
    checks++;
    return checks === 1 ? Response.json(prices) : refreshed.promise;
  };
  if (promocode) {
    cart.promo.edit(promocode.name);
    cart.promo.apply();
    await flush();
    assert.equal(cart.promo.blocked, false);
  }
  checkout.customer.profile = {
    ...profile,
    benefit: { mode: "percent", percent: 10 }
  };
  checkout.switchBuyer();
  await flush();
  assert.equal(
    cart.personal.current("one", "warehouse")?.quoteId,
    prices.quoteId
  );
  assert.equal(cart.refreshedWithin(300_000), true);
  t.mock.method(Date, "now", () => issuedAt + 320_000);
  assert.equal(cart.refreshedWithin(300_000), false);
  const next = {
    ...structuredClone(prices),
    quoteId: "b".repeat(43),
    issuedAt: issuedAt + 320_000,
    expiresAt: issuedAt + 920_000
  };
  const refresh = async () => {
    const sending = checkout.submit();
    await flush();
    assert.equal(checks, 2);
    assert.equal(cart.personal.quote, null);
    assert.equal(checkout.requests.length, 0);
    return { sending };
  };
  return {
    ...checkout,
    refresh,
    products,
    next,
    refreshed,
    checks: () => checks,
    stallStock: () => (stalled = deferred())
  };
}

test("an aged checkout quote outage keeps the basket and requires a fresh confirmation after retry", async (t) => {
  const {
    refresh,
    refreshed,
    cart,
    requests,
    helpers,
    next,
    submit,
    answers,
    events
  } = await agedCheckout(t);
  const { sending } = await refresh();
  refreshed.resolve(Response.json({ error: "UNAVAILABLE" }, { status: 503 }));
  await sending;
  assert.equal(cart.personal.error, "UNAVAILABLE");
  assert.equal(cart.personal.blocked, true);
  assert.equal(cart.orderItems.length, 2);
  assert.equal(helpers.readPendingOrderKey(), null);
  assert.deepEqual(requests, []);
  assert.equal(
    events.at(-1),
    appRequire("./messages/checkout-read.json").uk.pricingError
  );
  const orderFetch = globalThis.fetch;
  globalThis.fetch = (url, init) =>
    url === "/api/account/quote" ? Response.json(next) : orderFetch(url, init);
  cart.personal.retry();
  await flush();
  assert.equal(cart.personal.quote?.quoteId, next.quoteId);
  assert.deepEqual(requests, []);
  answers.push(Response.json({ ok: true, receipt: {} }));
  await submit();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.quoteId, next.quoteId);
});

test("a stalled stock refresh releases the form and blocks a late quote or new order", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const checkout = await agedCheckout(t);
  const stock = checkout.stallStock();
  const sending = checkout.submit();
  await flush();
  assert.equal(checkout.cart.refreshing, true);
  t.mock.timers.tick(25_000);
  await flush();
  assert.equal(checkout.cart.refreshing, false);
  assert.equal(checkout.cart.refreshFailed, true);
  await sending;
  walk(checkout.view(), (node) => {
    if (node.type === "form") assert.equal(node.props["aria-busy"], false);
  });
  stock.resolve({ products: { data: checkout.products } });
  await flush();
  assert.equal(checkout.checks(), 1);
  assert.deepEqual(checkout.requests, []);
});

for (const choice of ["personal", "ordinary"]) {
  test(`one press confirms unchanged ${choice} terms after five minutes with the new quote on both requests`, async (t) => {
    const { refresh, next, refreshed, requests, answers, events, checks } =
      await agedCheckout(t, choice);
    answers.push(Response.json({ ok: true, receipt: {} }));
    const { sending } = await refresh();
    refreshed.resolve(Response.json(next));
    await sending;
    assert.equal(checks(), 2);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].body.checkout.quoteId, next.quoteId);
    assert.equal(requests[1].body.quoteId, next.quoteId);
    assert.equal(requests[1].body.expectedTotalKop, next.totalKop);
    assert.ok(events.includes("accepted"));
  });
}

test("republishing products in a different catalog row order preserves the same checkout lines", async (t) => {
  const { refresh, products, next, refreshed, requests, answers } =
    await agedCheckout(t);
  products.reverse();
  answers.push(Response.json({ ok: true, receipt: {} }));
  const { sending } = await refresh();
  refreshed.resolve(Response.json(next));
  await sending;
  assert.equal(requests.length, 2);
});

for (const changed of [false, true]) {
  test(`a refreshed personal offer ${changed ? "requires review for a changed discount" : "survives another use of the same valid code"}`, async (t) => {
    const promo = {
      name: "WINTER",
      discount: 5,
      minAmount: 1,
      numberOfUses: 5,
      dateStart: "2026-11-01",
      dateEnd: "2027-01-31",
      categories: { data: [{ attributes: { name: "coal" } }] }
    };
    const { refresh, next, refreshed, requests, answers } = await agedCheckout(
      t,
      "personal",
      promo
    );
    promo.numberOfUses--;
    if (changed) promo.discount++;
    answers.push(Response.json({ ok: true, receipt: {} }));
    const { sending } = await refresh();
    refreshed.resolve(Response.json(next));
    await sending;
    assert.equal(requests.length, changed ? 0 : 2);
    if (!changed) assert.equal(requests[1].body.promocode, "WINTER");
  });
}

for (const [change, mutate] of [
  [
    "expired consent",
    (q) => {
      q.issuedAt += 280_000;
      q.expiresAt += 280_000;
    }
  ],
  [
    "line amounts",
    (q) => {
      q.lines[0].unitKop = q.lines[0].lineKop = 9100;
      q.lines[1].unitKop = q.lines[1].lineKop = 8900;
    }
  ],
  [
    "label",
    (q) => {
      q.lines[0].benefitLabel = "promo";
    }
  ],
  [
    "notice",
    (q) => {
      q.lines[0].notice = "adjusted";
    }
  ],
  [
    "other offer",
    (q) => {
      q.alternatives[0].lines[0].notice = "ordinary";
    }
  ],
  [
    "packing",
    (q) => {
      q.packingState = "fixed";
    }
  ],
  [
    "discount",
    (q) => {
      q.personalSavingsKop = 1000;
    }
  ],
  [
    "eligibility or policy",
    (q) => {
      q.termsVersion = "d".repeat(64);
    }
  ],
  [
    "fallback",
    (q) => {
      q.choice = "ordinary";
      q.alternatives = [];
    }
  ],
  [
    "product name",
    (_q, products) => {
      products[0].attributes.name = "Renamed";
    }
  ]
]) {
  test(`checkout requires review after five minutes for changed ${change} even at the same total`, async (t) => {
    const { refresh, next, refreshed, products, requests, cart, helpers } =
      await agedCheckout(t);
    mutate(next, products);
    const { sending } = await refresh();
    refreshed.resolve(Response.json(next));
    await sending;
    await flush();
    assert.equal(requests.length, 0);
    assert.equal(helpers.readPendingOrderKey(), null);
    assert.equal(cart.personal.quote?.quoteId, next.quoteId);
    assert.equal(cart.personal.takeReviewFocus(), true);
    assert.equal(cart.personal.takeReviewFocus(), false);
  });
}

test("a cancelled price check cannot submit after another buyer arrives", async (t) => {
  const { refresh, next, refreshed, requests, revoke, helpers } =
    await agedCheckout(t);
  const { sending } = await refresh();
  revoke();
  refreshed.resolve(Response.json(next));
  await sending;
  assert.equal(requests.length, 0);
  assert.equal(helpers.readPendingOrderKey(), null);
});

test("replacing the price request while waiting does not restart approval", async (t) => {
  const { refresh, next, refreshed, requests, cart, helpers } =
    await agedCheckout(t);
  const { sending } = await refresh();
  cart.personal.retry();
  refreshed.resolve(Response.json(next));
  await sending;
  assert.equal(requests.length, 0);
  assert.equal(helpers.readPendingOrderKey(), null);
});

const lateSale = {
  ok: true,
  ref: "r".repeat(43),
  receipt: {
    transaction_id: "77",
    value: 194.05,
    currency: "UAH",
    items: [{ item_id: "sku", item_name: "Coal", quantity: 2, price: 97.025 }]
  }
};

for (const event of ["refresh", "logout"]) {
  test(`a late personal acceptance after ${event} confirms once without previous buyer data`, async (t) => {
    const checkout = personalCheckout(t);
    const { cart, answers, events, submit, customer, helpers } = checkout;
    cart.clearCart = () => {
      events.push("clear");
      cart.orderItems = [];
      cart.selectedProducts = {};
    };
    const response = deferred();
    answers.push(response.promise);
    const sending = submit({ deliveryType: "warehouse" });
    await flush();
    assert.equal(checkout.requests[1].body.expectedTotalKop, 19405);
    if (event === "logout") customer.status = "signedOut";
    checkout.switchBuyer(event);
    response.resolve(Response.json(lateSale));
    await sending;
    assert.deepEqual(events, [
      "/api/orders/session",
      "/api/sendOrder",
      "clear",
      "accepted"
    ]);
    assert.equal(checkout.completion(), undefined);
    assert.equal(helpers.readPendingOrderKey(), null);
    await submit({ deliveryType: "warehouse" });
    assert.equal(checkout.requests.length, 2);
  });
}

test("a late personal acceptance keeps the new buyer's basket, code and pending attempt", async (t) => {
  const checkout = personalCheckout(t);
  const { cart, answers, events, submit, helpers } = checkout;
  const response = deferred();
  answers.push(response.promise);
  const sending = submit({ deliveryType: "warehouse" });
  await flush();
  checkout.switchBuyer();
  cart.selectedProducts = { sku: { quantity: 3 } };
  cart.orderItems = [{ compositeId: "sku", quantity: 3 }];
  cart.promo.edit("OTHER");
  const key = "v2." + "n".repeat(43);
  helpers.savePendingOrderKey(key);
  response.resolve(Response.json(lateSale));
  await sending;
  assert.deepEqual(events, [
    "/api/orders/session",
    "/api/sendOrder",
    "accepted"
  ]);
  assert.deepEqual(checkout.completion(), {
    basketChanged: true,
    confirmation: undefined
  });
  assert.equal(helpers.readPendingOrderKey(), key);
  assert.equal(cart.promo.input, "OTHER");
  assert.equal(cart.selectedProducts.sku.quantity, 3);
});

test("a late ambiguous personal attempt after refresh can only look up its key with current details", async (t) => {
  const checkout = personalCheckout(t);
  const { answers, submit, requests, events, helpers, cart } = checkout;
  const response = deferred();
  answers.push(response.promise);
  const sending = submit({ deliveryType: "warehouse" });
  await flush();
  checkout.switchBuyer("refresh");
  response.resolve(Response.json({ error: "UPSTREAM_ERROR" }, { status: 503 }));
  await sending;
  const key = requests[1].body.idempotencyKey;
  assert.equal(helpers.readPendingOrderKey(), key);
  assert.deepEqual(events, ["/api/orders/session", "/api/sendOrder"]);
  cart.personal.quote = null;
  answers.push(Response.json({ ...lateSale, replayed: true }));
  await submit({ deliveryType: "warehouse", name: "New" });
  assert.equal(requests[2].body.idempotencyKey, key);
  assert.equal(requests[2].body.name, "New");
  assert.equal(requests[2].body.quoteId, undefined);
  assert.equal(requests[2].body.replayOnly, true);
  assert.deepEqual(events.slice(2), ["/api/sendOrder", "clear", "accepted"]);
});

test("personal approval binds both writes, then recovers a lost reply without persisting the price", async (t) => {
  const { answers, submit, requests, cart, events } = personalCheckout(t);
  answers.push(Response.json({ error: "UPSTREAM_ERROR" }, { status: 503 }));
  await submit({ deliveryType: "warehouse" });
  const draft = requests[0].body.checkout;
  assert.equal(draft.quoteId, cart.personal.quote.quoteId);
  assert.equal(draft.expectedGoodsKop, 19405);
  assert.equal(draft.expectedTotalKop, 19405);
  assert.equal(draft.expectedTotal, undefined);
  const key = requests[1].body.idempotencyKey;
  assert.deepEqual(requests[1].body, { ...draft, idempotencyKey: key });
  assert.deepEqual(
    JSON.parse(window.sessionStorage.getItem("pendingOrderKey")),
    { key }
  );
  cart.personal.quote = null;
  cart.hasUnavailableItems = true;
  answers.push(Response.json({ ok: true, replayed: true, receipt: {} }));
  await submit({ deliveryType: "warehouse" });
  assert.deepEqual(requests.at(-1).body, {
    ...draft,
    idempotencyKey: key,
    replayOnly: true
  });
  assert.ok(!events.includes("purchase"));
});

test("a changed personal price needs a new confirmation and a pending sale cannot clear a replacement basket", async (t) => {
  const { answers, submit, requests, cart, events, helpers } =
    personalCheckout(t);
  answers.push(
    Response.json(
      { error: "TOTAL_CHANGED", quote: cart.personal.quote },
      { status: 409 }
    )
  );
  await submit({ deliveryType: "warehouse" });
  assert.ok(events.includes("review"));
  assert.equal(helpers.readPendingOrderKey(), null);
  assert.equal(requests.length, 2);
  const response = deferred();
  answers.push(response.promise);
  const sending = submit({ deliveryType: "warehouse" });
  await flush();
  cart.selectedProducts = { ...cart.selectedProducts };
  response.resolve(Response.json({ ok: true, receipt: {} }));
  await sending;
  assert.equal(requests.length, 4);
  assert.ok(!events.includes("clear"));
});

test("a typed code can correct a read-only lookup when the previous order exhausted stock", async (t) => {
  const { cart, helpers, answers, submit, requests } = activeCheckout(t);
  const key = "v2." + "k".repeat(43);
  helpers.savePendingOrderKey(key);
  cart.hasUnavailableItems = true;
  cart.promo.edit(" WINTER ");
  answers.push(
    Response.json({
      ok: true,
      ref: "r".repeat(43),
      replayed: true,
      receipt: {}
    })
  );
  await submit();
  assert.equal(requests.at(-1).body.idempotencyKey, key);
  assert.equal(requests.at(-1).body.replayOnly, true);
  assert.equal(requests.at(-1).body.promocode, "WINTER");
  assert.equal(
    requests.some(({ body }) => body.checkout),
    false
  );
});

test("checkout waits for the buyer check before reporting the basket once", async (t) => {
  const checkout = activeCheckout(t, { loading: true });
  await flush();
  assert.equal(checkout.entries(), 1);
});

test("a recovered signed checkout claims its opaque purchase once and retries a dropped claim answer", async (t) => {
  const checkout = personalCheckout(t);
  const { answers, submit, requests, events } = checkout;
  const purchaseId = "p".repeat(43);
  const receipt = {
    ...lateSale.receipt,
    purchaseId,
    totalKop: 19405,
    goodsKop: 19405,
    packingKop: 0,
    packingState: "none"
  };
  answers.push(
    Response.json({ ...lateSale, receipt, replayed: true }),
    Response.json({}, { status: 503 }),
    Response.json({ purchase: true })
  );
  await submit({ deliveryType: "warehouse" });
  await flush();
  const claims = requests.filter(
    (request) => request.body.command?.kind === "claimPurchase"
  );
  assert.equal(claims.length, 2);
  assert.deepEqual(claims[0], claims[1]);
  assert.equal(claims[0].body.command.purchaseId, purchaseId);
  assert.equal(claims[0].body.command.sessionVersion, "one");
  assert.equal(events.filter((event) => event === "purchase").length, 1);
});

test("a sign out while claiming a recovered purchase suppresses analytics", async (t) => {
  const checkout = personalCheckout(t);
  const { answers, submit, requests, events } = checkout;
  const response = deferred();
  const receipt = { ...lateSale.receipt, purchaseId: "p".repeat(43) };
  answers.push(
    Response.json({ ...lateSale, receipt, replayed: true }),
    response.promise
  );
  const sending = submit({ deliveryType: "warehouse" });
  await flush();
  assert.equal(requests.at(-1).body.command?.kind, "claimPurchase");
  checkout.switchBuyer("logout");
  response.resolve(Response.json({ purchase: true }));
  await sending;
  await flush();
  assert.ok(!events.includes("purchase"));
});

async function chooseGuest(checkout) {
  const before = checkout.requests.length;
  await checkout.submit();
  const [notice, consent] = checkout.alert().children;
  assert.equal(notice.props.children, "guest");
  assert.equal(consent.props.children, "continueGuest");
  consent.props.onClick({ detail: 0 });
  assert.ok(!checkout.alert());
  assert.equal(checkout.requests.length, before);
}

async function checkoutReview(t, signedIn = false) {
  const checkout = activeCheckout(t);
  const { cart, customer, helpers, answers } = checkout;
  if (signedIn) {
    helpers.savePendingOrderKey("v2." + "k".repeat(43));
    answers.push(Response.json({ error: "ATTEMPT_CHANGED" }, { status: 409 }));
  } else customer.status = "error";
  Object.assign(cart, {
    cart: [cart.selectedProducts.sku],
    amount: 200,
    missingItems: []
  });
  const runner = createHookRunner();
  const amounts = createLoader({
    react: runner.react,
    "mobx-react-lite": { observer: (component) => component },
    "@/hooks": { useStores: () => ({ cart }) },
    "next-intl": { useTranslations: () => (key) => key, useLocale: () => "uk" },
    "@/componets/organisms": { PromocodeField: "input" },
    "@/componets/atoms": { Typography: "h3", Button: "button" }
  });
  const folder = resolve(src, "componets/organisms/OrderAmount");
  const OrderAmount = amounts(resolve(folder, "index.tsx")).default;
  const { CustomerAmount } = amounts(resolve(folder, "CustomerAmount.tsx"));
  const timers = new Set();
  const view = Object.assign(new EventTarget(), {
    setTimeout(callback, delay) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        callback();
      }, delay);
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) {
      timers.delete(timer);
      clearTimeout(timer);
    }
  });
  const checkCapture = (active) => {
    for (const type of ["pointerdown", "click"])
      assert.equal(getEventListeners(view, type).length, active ? 1 : 0);
    assert.equal(timers.size, active ? 1 : 0);
  };
  const dispatch = (type, target, init) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries({ target, ...init }))
      Object.defineProperty(event, key, { value });
    view.dispatchEvent(event);
    return event;
  };
  const pointerDown = (target, init) =>
    dispatch("pointerdown", target, { isPrimary: true, button: 0, ...init });
  const click = async (target, init) => {
    const event = dispatch("click", target, { isPrimary: false, ...init });
    if (!event.cancelBubble) await target.props.onClick?.(event);
    return event;
  };
  const renderSummary = () => {
    let props, form;
    walk(checkout.view(), (node) => {
      if (node.type === "form") form = node;
      if (node.props && "handleCheckout" in node.props) props = node.props;
    });
    const panel = runner.render(() => OrderAmount(props));
    let target, submit, prices;
    walk(panel, (node) => {
      if (node.props?.ref === props.summaryRef) target = node.props;
      if (node.props?.ref === props.submitButton) submit = node;
      if (node.type === CustomerAmount) prices = CustomerAmount(node.props);
    });
    return { target, submit, prices, form, panel, click, pointerDown };
  };
  checkout.view();
  await checkout.submit();
  const choice = checkout.alert().children[1];
  assert.equal(choice.props.type, "button");
  assert.equal(choice.props.children, signedIn ? "startNew" : "continueGuest");
  const alert = { contains: (node) => node === alert || node === button };
  const ownerDocument = { defaultView: view };
  const button = { parentElement: alert, ownerDocument };
  ownerDocument.activeElement = button;
  const moves = [];
  const target = {
    ownerDocument,
    focus: () => (ownerDocument.activeElement = target),
    scrollIntoView: ({ block }) => moves.push(block)
  };
  const before = renderSummary().target;
  before.ref.current = target;
  const choose = (event) => {
    const { onClick } = checkout.alert().children[1].props;
    onClick({ currentTarget: button, detail: 0, ...event });
  };
  return {
    checkout,
    choose,
    view,
    checkCapture,
    alert,
    summary: () => renderSummary().target,
    renderSummary,
    before,
    target,
    ownerDocument,
    moves
  };
}

test("the checkout summary focus target excludes the promo field and order button", async (t) => {
  const { before } = await checkoutReview(t);
  const controls = [];
  walk(before.children, ({ type }) => {
    if (["input", "button", "a"].includes(type)) controls.push(type);
  });
  assert.deepEqual(controls, []);
});

const restartClick = { detail: 1, clientX: 156, clientY: 452, timeStamp: 1000 };

for (const signedIn of [false, true]) {
  const action = signedIn
    ? "starting a new signed-in order"
    : "choosing guest prices";
  test(`${action} moves focus from the alert without submitting`, async (t) => {
    const { checkout, alert, ownerDocument, target, choose } =
      await checkoutReview(t, signedIn);
    const count = checkout.requests.length;
    ownerDocument.activeElement = alert;
    choose();
    assert.ok(!checkout.alert());
    assert.equal(ownerDocument.activeElement, target);
    assert.equal(checkout.requests.length, count);
  });

  test(`${action} ignores a rapid repeat on the order button after refresh`, async (t) => {
    const { checkout, choose, renderSummary } = await checkoutReview(
      t,
      signedIn
    );
    const { answers, cart, helpers, requests } = checkout;
    const count = requests.length;
    answers.push(Response.json({ ok: true, receipt: {} }));
    t.mock.timers.enable({ apis: ["setTimeout"] });
    choose(restartClick);
    cart.refreshing = true;
    assert.equal(renderSummary().submit.props.disabled, true);
    cart.refreshing = false;
    const { submit, click } = renderSummary();
    assert.equal(submit.props.type, "button");
    assert.ok(!submit.props.disabled);
    await click(submit, {
      ...restartClick,
      clientX: signedIn ? 164 : 188,
      clientY: signedIn ? 452 : 457,
      timeStamp: 1217
    });
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(requests.length, count);
    assert.equal(helpers.readPendingOrderKey(), null);

    await click(submit, { ...restartClick, timeStamp: 2000 });
    assert.equal(requests.length, count + 2);
    assert.equal(requests[count].body.asGuest, !signedIn);
  });
}

for (const surface of ["form", "disabled button"]) {
  test(`restart repeats on the ${surface} during a slow refresh cannot place an order`, async (t) => {
    const { checkout, choose, renderSummary } = await checkoutReview(t);
    checkout.answers.push(Response.json({ ok: true, receipt: {} }));
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const start = { ...restartClick, clientX: 910, clientY: 483 };
    choose(start);
    checkout.cart.refreshing = true;
    setTimeout(() => (checkout.cart.refreshing = false), 450);
    const loading = renderSummary();
    assert.equal(loading.submit.props.disabled, true);
    const target = surface === "form" ? loading.form : loading.submit;
    for (const timeStamp of [1190, 1380]) {
      t.mock.timers.tick(190);
      const event = loading.pointerDown(target, { ...start, timeStamp });
      assert.ok(!event.defaultPrevented && !event.cancelBubble);
      if (surface === "form")
        await loading.click(target, { ...start, timeStamp });
    }
    t.mock.timers.tick(196);
    const ready = renderSummary();
    assert.ok(!ready.submit.props.disabled);
    const repeat = { ...start, timeStamp: 1576 };
    ready.pointerDown(ready.submit, repeat);
    await ready.click(ready.submit, repeat);
    assert.equal(checkout.requests.length, 0);
    assert.equal(checkout.helpers.readPendingOrderKey(), null);
  });
}

test("a restart repeat over the footer logo cannot follow its link during refresh", async (t) => {
  const { checkout, choose, renderSummary } = await checkoutReview(t);
  choose(restartClick);
  checkout.cart.refreshing = true;
  const { click } = renderSummary();
  const logo = { type: "img", props: {}, parentElement: { href: "/uk" } };
  const repeat = await click(logo, { ...restartClick, timeStamp: 1192 });
  assert.ok(repeat.defaultPrevented && repeat.cancelBubble);
  const later = await click(logo, { ...restartClick, timeStamp: 1692 });
  assert.ok(!later.defaultPrevented && !later.cancelBubble);
});

test("an inert click away from the restart does not expose the order button", async (t) => {
  const { checkout, choose, renderSummary } = await checkoutReview(t);
  checkout.answers.push(Response.json({ ok: true, receipt: {} }));
  const start = { ...restartClick, clientX: 910, clientY: 483 };
  choose(start);
  const { panel, click, submit } = renderSummary();
  const aside = await click(panel, {
    ...start,
    clientX: 935,
    clientY: 422,
    timeStamp: 1190
  });
  assert.ok(!aside.defaultPrevented && !aside.cancelBubble);
  await click(submit, { ...start, timeStamp: 1378 });
  assert.equal(checkout.requests.length, 0);
});

test("only a nearby primary press or pointer click extends the restart interval", async (t) => {
  const { checkout, choose, renderSummary, checkCapture } =
    await checkoutReview(t);
  checkout.answers.push(Response.json({ ok: true, receipt: {} }));
  choose(restartClick);
  const { submit, panel, pointerDown, click } = renderSummary();
  await click(panel, { ...restartClick, detail: 0, timeStamp: 1250 });
  const edge = { ...restartClick, clientX: 200, timeStamp: 1499 };
  assert.ok((await click(submit, edge)).defaultPrevented);
  const away = { ...edge, clientX: 233, timeStamp: 1600 };
  pointerDown(panel, away);
  assert.ok(!(await click(panel, away)).defaultPrevented);
  pointerDown(panel, { ...restartClick, isPrimary: false, timeStamp: 1700 });
  pointerDown(panel, { ...restartClick, button: 2, timeStamp: 1750 });
  await click(panel, { ...restartClick, detail: 0, timeStamp: 1800 });
  const next = { ...restartClick, timeStamp: 1999 };
  pointerDown(submit, next);
  checkCapture(false);
  await click(submit, next);
  assert.equal(checkout.requests.length, 2);
});

test("restart capture accommodates queued input and expires after inactivity", async (t) => {
  const { choose, view, renderSummary, checkCapture } = await checkoutReview(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const listen = t.mock.method(view, "addEventListener");
  checkCapture(false);
  choose(restartClick);
  checkCapture(true);
  for (const call of listen.mock.calls) {
    const options = call.arguments[2];
    assert.ok(options === true || options.capture);
  }
  const { form, click } = renderSummary();
  t.mock.timers.tick(650);
  const queued = await click(form, { ...restartClick, timeStamp: 1430 });
  assert.ok(queued.defaultPrevented);
  t.mock.timers.tick(350);
  checkCapture(true);
  t.mock.timers.tick(650);
  checkCapture(false);
});

test("a new restart or form unmount removes the previous capture and timer", async (t) => {
  const { checkout, choose, checkCapture } = await checkoutReview(t);
  const reviewAgain = async () => {
    checkout.view();
    checkout.sessionAnswers.push(
      Response.json({ error: "ORDER_ACCESS" }, { status: 403 })
    );
    await checkout.submit();
  };
  choose(restartClick);
  checkCapture(true);
  await reviewAgain();
  choose({ ...restartClick, clientX: 300, timeStamp: 1100 });
  checkCapture(true);
  await reviewAgain();
  choose();
  checkCapture(false);
  await reviewAgain();
  choose({ ...restartClick, timeStamp: 1300 });
  checkCapture(true);
  checkout.switchBuyer();
  checkCapture(false);
});

test("a burst of taps after choosing guest prices requires a pause before confirmation", async (t) => {
  const { checkout, choose, renderSummary } = await checkoutReview(t);
  checkout.answers.push(Response.json({ ok: true, receipt: {} }));
  choose(restartClick);
  const { submit, click } = renderSummary();
  for (const timeStamp of [1191, 1381, 1577, 2076])
    await click(submit, { ...restartClick, timeStamp });
  assert.equal(checkout.requests.length, 0);
  assert.equal(checkout.helpers.readPendingOrderKey(), null);
  await click(submit, { ...restartClick, timeStamp: 2576 });
  assert.equal(checkout.requests.length, 2);
});

test("repeating a signed-in restart on the price label or radio keeps the personal price", async (t) => {
  const { checkout, choose, renderSummary } = await checkoutReview(t, true);
  const { cart, customer, answers } = checkout;
  const { CartPricing } = loadTs(resolve(src, "stores/cartPricing.ts"));
  cart.pricingContext = "basket";
  cart.personal = new CartPricing(cart);
  customer.profile.benefit = { mode: "percent", percent: 10 };
  const option = (choice, totalKop) => ({
    choice,
    canSubmit: true,
    goodsKop: totalKop,
    totalKop,
    packingKop: 0,
    lines: [
      {
        lineId: 1,
        compositeId: "sku",
        quantity: 2,
        unitKop: totalKop / 2,
        lineKop: totalKop
      }
    ]
  });
  const personal = option("personal", 87500);
  const ordinary = option("ordinary", 91000);
  const quote = (selected, alternative) =>
    Response.json({
      ...selected,
      alternatives: [alternative],
      issuedAt: 0,
      expiresAt: 600_000
    });
  answers.push(quote(personal, ordinary), quote(ordinary, personal));
  choose(restartClick);
  checkout.view();
  await flush();
  const { prices, click } = renderSummary();
  let label;
  walk(prices, (node) => {
    if (
      node.type === "label" &&
      node.props.children[0].props.value === "ordinary"
    )
      label = node;
  });
  const [radio, text] = label.props.children;
  const select = async (target, timeStamp) => {
    const init = { ...restartClick, timeStamp };
    let event = await click(target, init);
    if (target !== radio && !event.defaultPrevented)
      event = await click(radio, { ...init, detail: 0 });
    if (!event.defaultPrevented) radio.props.onChange();
    await flush();
  };
  await select(label, 1100);
  assert.equal(cart.personal.quote.totalKop, 87500);
  await select(text, 1205);
  assert.equal(cart.personal.quote.totalKop, 87500);
  await select(radio, 1400);
  assert.equal(cart.personal.quote.totalKop, 87500);
  await select(text, 1900);
  assert.equal(checkout.requests.at(-1).body.choice, "ordinary");
  assert.equal(cart.personal.quote.totalKop, 91000);
});

for (const [action, event] of [
  ["an immediate click elsewhere on the order button", { clientX: 240 }],
  ["immediate keyboard confirmation", { detail: 0 }]
]) {
  test(`choosing guest prices allows ${action}`, async (t) => {
    const { checkout, choose, renderSummary } = await checkoutReview(t);
    choose(restartClick);
    checkout.answers.push(Response.json({ ok: true, receipt: {} }));
    const { submit, click } = renderSummary();
    await click(submit, {
      ...restartClick,
      timeStamp: 1197,
      ...event
    });
    assert.equal(checkout.requests.length, 2);
    assert.equal(checkout.requests[0].body.asGuest, true);
  });
}

for (const hidden of [false, true]) {
  const location = hidden ? "a hidden document" : "another field";
  test(`choosing guest prices leaves focus alone in ${location}`, async (t) => {
    const { ownerDocument, alert, choose, moves } = await checkoutReview(t);
    const current = hidden ? alert : {};
    ownerDocument.activeElement = current;
    ownerDocument.hidden = hidden;
    choose();
    assert.equal(ownerDocument.activeElement, current);
    assert.deepEqual(moves, []);
  });
}

test("choosing guest prices focuses the order summary and waits for separate confirmation", async (t) => {
  const { checkout, choose, summary, before, target, ownerDocument, moves } =
    await checkoutReview(t);
  const { cart, requests, answers, events } = checkout;
  choose();
  assert.ok(!checkout.alert());
  assert.equal(ownerDocument.activeElement, target);
  assert.deepEqual(moves, ["start"]);
  const after = summary();
  assert.equal(after.role, "group");
  assert.equal(after.tabIndex, -1);
  assert.equal(after["aria-label"], "CheckOut.your-order");
  assert.equal(after.ref, before.ref);
  assert.equal(requests.length, 0);
  const field = {};
  ownerDocument.activeElement = field;
  cart.refreshing = true;
  summary();
  cart.refreshing = false;
  summary();
  assert.equal(ownerDocument.activeElement, field);
  const purchaseId = "p".repeat(43);
  answers.push(
    Response.json({
      ...lateSale,
      receipt: {
        ...lateSale.receipt,
        value: 200,
        items: [{ ...lateSale.receipt.items[0], price: 100 }],
        purchaseId
      }
    }),
    Response.json({ purchase: true })
  );
  await checkout.submit();
  await flush();
  assert.equal(requests.length, 3);
  assert.equal(requests[0].body.asGuest, true);
  assert.equal(requests[1].body.expectedTotal, 200);
  assert.equal(requests[2].body.command.kind, "claimPurchase");
  assert.equal(requests[2].body.command.purchaseId, purchaseId);
  assert.equal(requests[2].body.command.sessionVersion, undefined);
  assert.equal(events.filter((event) => event === "purchase").length, 1);
});

for (const portal of [true, false]) {
  const mode = portal ? "portal" : "legacy";
  for (const reviewGuest of [true, false]) {
    const buyer = reviewGuest
      ? "a previous buyer after review"
      : "a new guest directly";
    test(`${mode} checkout submits for ${buyer} when accounts are off`, async (t) => {
      const checkout = activeCheckout(t, {
        account: undefined,
        portal,
        reviewGuest
      });
      const { answers, requests, events, helpers, submit } = checkout;
      if (reviewGuest) {
        await submit();
        assert.equal(requests.length, 0);
        await chooseGuest(checkout);
        assert.equal(helpers.readPendingOrderKey(), null);
      }
      answers.push(Response.json({ ok: true, receipt: {} }));
      await submit();
      const order = requests.at(-1).body;
      if (portal) {
        const { checkout: draft, asGuest, sessionVersion } = requests[0].body;
        assert.equal(asGuest, reviewGuest);
        assert.equal(sessionVersion, undefined);
        assert.equal(draft.expectedTotal, 200);
        assert.equal(draft.quoteId, undefined);
        assert.equal(order.version, 2);
        assert.match(order.idempotencyKey, /^v2\./);
      } else {
        assert.equal(order.version, undefined);
        assert.doesNotMatch(order.idempotencyKey, /^v2\./);
      }
      assert.deepEqual(events, [
        ...(portal ? ["/api/orders/session"] : []),
        "/api/sendOrder",
        "purchase",
        "clear",
        "accepted"
      ]);
      assert.equal(helpers.readPendingOrderKey(), null);
    });
  }
}

async function restoredCheckout(t) {
  const checkout = personalCheckout(t);
  const { customer, cart } = checkout;
  const price = cart.personal.quote;
  const show = (status) => {
    customer.status = status;
    cart.personal.active = status === "ready";
    cart.personal.quote = cart.personal.active ? price : null;
    cart.amountWithDiscount = cart.personal.active ? 194.05 : 200;
    checkout.view();
  };
  customer.retry = () => {
    customer.status = "loading";
  };
  show("error");
  await chooseGuest(checkout);
  show("ready");
  return { checkout, show };
}

test("session review guides a restored buyer without submitting or assuming sign-out", async (t) => {
  const { checkout, show } = await restoredCheckout(t);
  checkout.sessionAnswers.push(
    Response.json({ error: "SESSION_CHANGED" }, { status: 409 })
  );
  await checkout.submit();
  show("error");
  assert.equal(checkout.alert().children[0].props.children, "guest");
  checkout.customer.retry();
  show("ready");
  const [message, action] = checkout.alert().children;
  assert.equal(message.props.children, "current");
  assert.equal(action.props.children, "startNew");
  action.props.onClick({ detail: 0 });
  assert.ok(!checkout.alert());
  assert.equal(checkout.requests.length, 1);
});

test("restored personal prices require fresh guest consent on a second outage after SESSION_CHANGED", async (t) => {
  const { checkout, show } = await restoredCheckout(t);
  const { customer, sessionAnswers, requests, answers, submit, helpers } =
    checkout;
  sessionAnswers.push(
    Response.json({ error: "SESSION_CHANGED" }, { status: 409 })
  );
  await submit();
  assert.equal(requests[0].body.asGuest, false);
  assert.equal(requests[0].body.sessionVersion, "one");
  assert.equal(requests[0].body.checkout.expectedTotalKop, 19405);
  assert.equal(customer.status, "loading");
  show("error");
  assert.equal(checkout.alert().children[0].props.children, "guest");
  await submit();
  assert.equal(requests.length, 1);
  assert.equal(helpers.readPendingOrderKey(), null);
  await chooseGuest(checkout);
  answers.push(Response.json({ ok: true, receipt: {} }));
  await submit();
  assert.equal(requests[1].body.asGuest, true);
  assert.equal(requests[1].body.sessionVersion, undefined);
  assert.equal(requests[1].body.checkout.expectedTotal, 200);
  assert.equal(requests[2].body.quoteId, undefined);
  assert.deepEqual(checkout.events.slice(1), [
    "/api/orders/session",
    "/api/sendOrder",
    "purchase",
    "clear",
    "accepted"
  ]);
});

test("a pending personal order survives the second outage and replays without a guest submission", async (t) => {
  const { checkout, show } = await restoredCheckout(t);
  const { requests, answers, submit, helpers, events } = checkout;
  answers.push(
    Response.json({ error: "UPSTREAM_ERROR" }, { status: 503 }),
    Response.json({ error: "SESSION_CHANGED" }, { status: 409 })
  );
  await submit();
  const original = requests[1].body;
  assert.equal(original.expectedTotalKop, 19405);
  await submit();
  assert.deepEqual(requests[2].body, { ...original, replayOnly: true });
  assert.equal(helpers.readPendingOrderKey(), original.idempotencyKey);
  show("error");
  answers.push(Response.json({ ...lateSale, replayed: true }));
  await submit();
  assert.deepEqual(requests[3].body, {});
  assert.deepEqual(requests[4].body, { ...original, replayOnly: true });
  assert.equal(helpers.readPendingOrderKey(), null);
  assert.equal(checkout.completion().orderRef, lateSale.ref);
  assert.deepEqual(events, [
    "/api/orders/session",
    "/api/sendOrder",
    "CheckOut.maybeAccepted",
    "/api/sendOrder",
    "/api/orders/session",
    "/api/sendOrder",
    "clear",
    "accepted"
  ]);
});

for (const signedInOnEntry of [false, true]) {
  test(`a buyer with an unavailable profile must review guest prices after signing in ${signedInOnEntry ? "before" : "during"} checkout`, async (t) => {
    const checkout = personalCheckout(t, signedInOnEntry);
    checkout.customer.status = "error";
    checkout.cart.personal.quote = null;
    checkout.view();
    await chooseGuest(checkout);
    assert.equal(checkout.requests.length, 0);
    checkout.answers.push(
      Response.json({ error: "TOTAL_CHANGED" }, { status: 409 })
    );
    await checkout.submit();
    assert.equal(checkout.requests[0].body.asGuest, true);
    assert.equal(checkout.requests[0].body.sessionVersion, undefined);
  });
}
