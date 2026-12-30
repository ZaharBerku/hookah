import assert from "node:assert/strict";
import { test } from "node:test";

import { mountForm } from "./support/contact-form.mjs";
import { deferred, flush } from "./support/hook-runner.mjs";

const LVIV = {
  label: "м. Львів, Львівська обл.",
  value: "e71abb60-4b33-11e4-ab6d-005056801329",
  deliveryCity: "db5c88f5-391c-11dd-90d9-001a92567626",
  name: "Львів",
  area: "Львівська"
};
const NOVE_KYIV = {
  label: "с. Нове, Києво-Святошинський р-н, Київська обл.",
  value: "0e7dda98-4b3a-11e4-ab6d-005056801329",
  deliveryCity: "b8515b0a-f6dd-11e8-ad0d-005056b24375",
  name: "Нове",
  area: "Київська"
};
const NOVE_BRANCH = "0e4c8773-ffad-11e8-ad0d-005056b24375";
const noveDivision = {
  name: "Відділення №1 (до 30 кг на одне місце): вул. Кочергіна, 2а",
  externalId: NOVE_BRANCH,
  address:
    "08168, Україна, Київська область, Києво-Святошинський район, село Нове, Кочергіна, 2а",
  addressParts: { city: "село Нове", region: "Києво-Святошинський район" }
};
const noveRecord = {
  SettlementRef: NOVE_KYIV.value,
  SettlementDescription: "Нове",
  SettlementTypeDescription: "село",
  SettlementRegionsDescription: "Києво-Святошинський",
  SettlementAreaDescription: "Київська",
  CityRef: NOVE_KYIV.deliveryCity
};
const NOVE_LVIV_BRANCH = "1ec09d88-e1c2-11e3-8c4a-0050568002cf";
const noveLvivDivision = {
  name: "Відділення №1: вул. Шевченка, 1",
  externalId: NOVE_LVIV_BRANCH,
  address: "81000, Україна, Львівська область, Яворівський район, село Нове",
  addressParts: { city: "село Нове", region: "Яворівський район" }
};
const lvivDivision = {
  name: "Відділення №10 (до 10 кг): вул. Левицького, 7",
  externalId: "2ec09d88-e1c2-11e3-8c4a-0050568002cf",
  address: "79000, Україна, Львівська область, місто Львів, Левицького, 7",
  addressParts: { city: "місто Львів", region: "Львівська область" }
};
const lvivRecord = {
  SettlementRef: "3ec09d88-e1c2-11e3-8c4a-0050568002cf",
  SettlementDescription: "Львів",
  SettlementTypeDescription: "місто",
  SettlementAreaDescription: "Львівська",
  CityRef: "4ec09d88-e1c2-11e3-8c4a-0050568002cf"
};

const labels = (options) => options.map((option) => option.label);

test("a branch picked on the map in another city moves the form to that city", async () => {
  const form = mountForm();
  form.settlements.push(listedVillage);
  form.settlementBranches[LVIV.value] = [
    { Description: "Львів 1", Ref: "l1" },
    { Description: "Львів 2", Ref: "l2" }
  ];
  await form.chooseCity(LVIV);
  assert.deepEqual(labels(form.view().warehouses.options), [
    "Львів 1",
    "Львів 2"
  ]);
  assert.equal(form.estimate.cityRef, LVIV.deliveryCity);

  form.map.options.onSelect(noveDivision);
  let fields = form.view();
  assert.equal(
    fields.city.currentValue,
    "село Нове, Києво-Святошинський район"
  );
  assert.equal(fields.warehouses.currentValue, noveDivision.name);
  assert.deepEqual(labels(fields.warehouses.options), [noveDivision.name]);
  assert.equal(form.estimate.cityRef, null);
  assert.equal(form.map.options.city, null);
  assert.equal(form.branchLookups.at(-1).ref, NOVE_BRANCH);

  await form.answerLookup(noveRecord);
  fields = form.view();
  assert.equal(fields.city.currentValue, NOVE_KYIV.label);
  assert.equal(fields.warehouses.currentValue, noveDivision.name);
  assert.equal(form.estimate.cityRef, NOVE_KYIV.deliveryCity);
  assert.deepEqual(form.map.options.city, {
    key: NOVE_KYIV.value,
    name: "Нове",
    fromMap: true
  });
});

test("a city the map picked is written the way the city list writes it", async () => {
  const form = mountForm();
  form.settlements.push(
    {
      Present: "м. Нове, Кіровоградський р-н, Кіровоградська обл.",
      MainDescription: "Нове",
      Area: "Кіровоградська",
      Ref: "e71bb40c-4b33-11e4-ab6d-005056801329",
      DeliveryCity: "b3debcea-89b4-11e3-b441-0050568002cf"
    },
    {
      Present: NOVE_KYIV.label,
      MainDescription: NOVE_KYIV.name,
      Area: NOVE_KYIV.area,
      Ref: NOVE_KYIV.value,
      DeliveryCity: NOVE_KYIV.deliveryCity
    }
  );
  form.map.options.onSelect(noveDivision);
  await form.answerLookup(noveRecord);
  assert.equal(form.view().city.currentValue, NOVE_KYIV.label);
  assert.equal(form.estimate.cityRef, NOVE_KYIV.deliveryCity);
  assert.equal(form.map.options.city.fromMap, true);
});

const listedVillage = {
  Present: NOVE_KYIV.label,
  MainDescription: NOVE_KYIV.name,
  Area: NOVE_KYIV.area,
  Ref: NOVE_KYIV.value,
  DeliveryCity: LVIV.deliveryCity
};

const confirmedBranch = {
  ...noveRecord,
  Ref: NOVE_BRANCH,
  Description: noveDivision.name
};
const namesakes = Array.from({ length: 15 }, (_, i) => ({
  ...listedVillage,
  Ref: "another-" + i
}));
const pageOf = (Addresses, TotalCount) => ({
  success: true,
  data: [{ Addresses, TotalCount }]
});

function expectUnverified(form, profile = false) {
  const { values } = form.formik;
  assert.equal(values.mapCheck?.status, "offline");
  assert.equal(values.selectedCity, null);
  assert.equal(values.selectedBranch, null);
  assert.equal(values.city, "село Нове, Києво-Святошинський район");
  assert.equal(values.warehouses, noveDivision.name);
  assert.equal(form.estimate.cityRef, null);
  assert.ok(form.view().retry);
  assert.equal(
    form.view().mapStatus.children,
    profile ? "branchMap.profileOffline" : "branchMap.offline"
  );
}

const exactVillage = { ...listedVillage, DeliveryCity: NOVE_KYIV.deliveryCity };

for (const [locale, matchPage] of [
  ["uk", 1],
  ["ru", 2]
]) {
  test(
    "map settlement search stops on the first exact pair in " + locale,
    async () => {
      const form = mountForm({
        locale,
        privateLookup: locale === "ru",
        settlementLookup: ({ page }) => {
          if (Number(page) > matchPage) return { success: false };
          if (Number(page) === matchPage)
            return pageOf([exactVillage, ...namesakes.slice(1)], "800");
          return pageOf(
            [
              { ...namesakes[0], DeliveryCity: NOVE_KYIV.deliveryCity },
              { ...listedVillage, Present: "Fallback" },
              ...namesakes.slice(2)
            ],
            "800"
          );
        }
      });
      form.map.options.onSelect(noveDivision);
      await form.answerLookup(confirmedBranch);
      assert.equal(form.requests.length, matchPage + 1);
      assert.equal(form.formik.values.mapCheck, null);
      assert.equal(form.formik.values.city, NOVE_KYIV.label);
      assert.equal(form.formik.values.selectedBranch.value, NOVE_BRANCH);
      assert.equal(form.estimate.cityRef, NOVE_KYIV.deliveryCity);
    }
  );
}

test("map settlement search accepts an exact pair despite a translated area", async () => {
  const form = mountForm({ locale: "ru", deliveryOnly: true });
  form.settlements.push(exactVillage);
  form.map.options.onSelect(noveDivision);
  await form.answerLookup({
    ...confirmedBranch,
    SettlementAreaDescription: "Киевская область"
  });
  assert.equal(form.formik.values.city, NOVE_KYIV.label);
  assert.equal(form.formik.values.selectedBranch.value, NOVE_BRANCH);
  assert.equal(form.formik.values.mapCheck, null);
});

test("map settlement search rejects conflicting exact labels on the same page", async () => {
  const form = mountForm({
    settlementLookup: () =>
      pageOf(
        [
          exactVillage,
          ...namesakes.slice(2),
          { ...exactVillage, Present: "Another label" }
        ],
        150
      )
  });
  form.map.options.onSelect(noveDivision);
  await form.answerLookup(confirmedBranch);
  expectUnverified(form);
  assert.equal(form.requests.length, 2);
});

for (const [locale, Area, warehouseArea] of [
  ["uk", "Київська область", "Київська"],
  ["ru", "Київська", "Київська обл."]
]) {
  test(
    "map settlement search finds a village on page two despite an area suffix in " +
      locale,
    async () => {
      const form = mountForm({
        locale,
        privateLookup: locale === "ru",
        settlementLookup: ({ page }) =>
          pageOf(page === "2" ? [{ ...listedVillage, Area }] : namesakes, "16")
      });
      form.map.options.onSelect(noveDivision);
      await form.answerLookup({
        ...confirmedBranch,
        SettlementAreaDescription: warehouseArea
      });
      assert.equal(form.formik.values.city, NOVE_KYIV.label);
      assert.equal(
        form.formik.values.selectedCity.deliveryCity,
        NOVE_KYIV.deliveryCity
      );
      assert.equal(form.formik.values.selectedBranch.value, NOVE_BRANCH);
      assert.equal(form.formik.values.mapCheck, null);
      assert.deepEqual(
        form.methods,
        Array(3).fill(locale === "ru" ? "POST" : "GET")
      );
      assert.deepEqual(
        form.requests.slice(1).map(({ page, location }) => [page, location]),
        [
          ["1", "uk"],
          ["2", "uk"]
        ]
      );
    }
  );
}

test("map settlement search accepts harmless area suffixes only for the same settlement and name", async () => {
  for (const patch of [
    { Area: "Київська обл." },
    { Area: "Київська область" },
    { Area: "Київська ОБЛ. " }
  ]) {
    const form = mountForm();
    form.settlements.push({ ...listedVillage, ...patch });
    form.map.options.onSelect(noveDivision);
    await form.answerLookup(confirmedBranch);
    assert.equal(form.formik.values.city, NOVE_KYIV.label);
    assert.equal(form.formik.values.selectedBranch.value, NOVE_BRANCH);
  }
});

for (const [scenario, response] of [
  ["an absent settlement", pageOf([])],
  [
    "another settlement with the same name",
    pageOf([{ ...listedVillage, Ref: LVIV.value, Area: "Київська область" }])
  ],
  [
    "a conflicting area",
    pageOf([{ ...listedVillage, Area: "Львівська обл." }])
  ],
  [
    "a different name",
    pageOf([{ ...listedVillage, MainDescription: "Other" }])
  ],
  ["an empty directory label", pageOf([{ ...listedVillage, Present: " " }])],
  [
    "a failed search",
    { success: false, data: [{ Addresses: [listedVillage] }] }
  ]
]) {
  test("map settlement search leaves " + scenario + " unverified", async () => {
    const form = mountForm({
      deliveryOnly: true,
      settlementLookup: () => response
    });
    form.map.options.onSelect(noveDivision);
    await form.answerLookup(confirmedBranch);
    expectUnverified(form, true);
  });
}

test("map settlement search checks later conflicts before using a fallback and prefers the exact delivery city", async () => {
  for (const exact of [false, true]) {
    const form = mountForm({
      settlementLookup: ({ page }) =>
        pageOf(
          page === "2"
            ? [
                {
                  ...listedVillage,
                  ...(exact && { DeliveryCity: NOVE_KYIV.deliveryCity })
                }
              ]
            : [
                { ...listedVillage, Present: "Other label" },
                ...namesakes.slice(1)
              ],
          16
        )
    });
    form.map.options.onSelect(noveDivision);
    await form.answerLookup(confirmedBranch);
    if (!exact) expectUnverified(form);
    else assert.equal(form.formik.values.city, NOVE_KYIV.label);
  }
});

test("map settlement search stops on exhaustion, repeated pages and the directory limit", async () => {
  for (const [scenario, count] of [
    ["total", 1],
    ["short", 1],
    ["repeat", 2],
    ["cap", 50]
  ]) {
    const form = mountForm({
      settlementLookup: ({ page }) => {
        if (scenario === "total") return pageOf(namesakes, 15);
        if (scenario === "short") return pageOf(namesakes.slice(1));
        if (scenario === "repeat") return pageOf(namesakes);
        return pageOf(
          namesakes.map((city) => ({ ...city, Ref: page + city.Ref }))
        );
      }
    });
    form.map.options.onSelect(noveDivision);
    await form.answerLookup(confirmedBranch);
    assert.equal(form.requests.length, count + 1, scenario);
    expectUnverified(form);
  }
});

test("map settlement search has one deadline across pages and ignores a late result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = deferred();
  const last = deferred();
  let active;
  const form = mountForm({
    settlementLookup: ({ page }, signal) => {
      active = signal;
      return page === "2" ? last.promise : first.promise;
    }
  });
  form.map.options.onSelect(noveDivision);
  await form.answerLookup(confirmedBranch);
  t.mock.timers.tick(5000);
  first.resolve(pageOf(namesakes, 16));
  await flush();
  assert.equal(form.formik.values.mapCheck?.status, "checking");
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(active.aborted, true);
  expectUnverified(form);
  last.resolve(pageOf([listedVillage], 16));
  await flush();
  expectUnverified(form);
});

test("map settlement search cannot overwrite a manual city edit while waiting for the second page", async () => {
  const last = deferred();
  let pending;
  const form = mountForm({
    settlementLookup: ({ page }, signal) => {
      if (page !== "2") return pageOf(namesakes, 16);
      pending = signal;
      return last.promise;
    }
  });
  form.map.options.onSelect(noveDivision);
  await form.answerLookup(confirmedBranch);
  assert.equal(form.formik.values.mapCheck?.status, "checking");
  form.view().city.onChange({ target: { value: "Manual" } });
  assert.equal(pending.aborted, true);
  last.resolve(pageOf([listedVillage], 16));
  await flush();
  assert.equal(form.formik.values.city, "Manual");
  assert.equal(form.formik.values.mapCheck, null);
  assert.equal(form.formik.values.warehouses, "");
  assert.equal(form.formik.values.selectedBranch, null);
});

for (const locale of ["uk", "ru"]) {
  test(
    "the map can use a unique settlement label without replacing the branch city in " +
      locale,
    async () => {
      const form = mountForm({
        locale,
        phone: locale === "ru",
        privateLookup: locale === "ru"
      });
      form.settlements.push(
        { ...listedVillage, Ref: LVIV.value, Present: "Namesake" },
        listedVillage
      );
      form.map.options.onSelect(noveDivision);
      await form.answerLookup({
        ...noveRecord,
        Ref: NOVE_BRANCH,
        Description: noveDivision.name
      });
      assert.equal(form.formik.values.city, NOVE_KYIV.label);
      assert.equal(form.formik.values.selectedCity.value, NOVE_KYIV.value);
      assert.equal(
        form.formik.values.selectedCity.deliveryCity,
        NOVE_KYIV.deliveryCity
      );
      assert.equal(form.formik.values.selectedBranch.value, NOVE_BRANCH);
      assert.equal(form.estimate.cityRef, NOVE_KYIV.deliveryCity);
      assert.equal(form.requests.at(-1).location, "uk");
      assert.equal(form.methods.at(-1), locale === "ru" ? "POST" : "GET");
    }
  );
}

test("the map prefers an exact delivery city and leaves conflicting settlement labels unverified", async () => {
  const form = mountForm();
  form.settlements.push(listedVillage, {
    ...listedVillage,
    Present: "Other region"
  });
  form.map.options.onSelect(noveDivision);
  const record = {
    ...noveRecord,
    Ref: NOVE_BRANCH,
    Description: noveDivision.name
  };
  await form.answerLookup(record);
  assert.equal(form.formik.values.selectedCity, null);
  assert.equal(form.formik.values.selectedBranch, null);
  assert.ok(form.view().retry);
  form.settlements.push({
    ...listedVillage,
    DeliveryCity: NOVE_KYIV.deliveryCity
  });
  form.view().retry.onClick();
  await form.answerLookup(record);
  assert.equal(form.formik.values.city, NOVE_KYIV.label);
  assert.equal(
    form.formik.values.selectedCity.deliveryCity,
    NOVE_KYIV.deliveryCity
  );
});

test("a namesake in another region never keeps the previous city", async () => {
  const form = mountForm();
  await form.chooseCity(NOVE_KYIV);
  form.map.options.onSelect(noveLvivDivision);
  await form.failLookup();
  const fields = form.view();
  assert.equal(fields.city.currentValue, "село Нове, Яворівський район");
  assert.equal(fields.warehouses.currentValue, noveLvivDivision.name);
  assert.equal(form.estimate.cityRef, null);
});

test("a branch in the chosen city brings the same city back once it is confirmed", async () => {
  const form = mountForm();
  form.settlementBranches[LVIV.value] = [{ Description: "Львів 1", Ref: "l1" }];
  await form.chooseCity(LVIV);
  form.map.options.onSelect(lvivDivision);
  let fields = form.view();
  assert.equal(fields.city.currentValue, "місто Львів, Львівська область");
  assert.deepEqual(labels(fields.warehouses.options), [lvivDivision.name]);
  assert.equal(form.estimate.cityRef, null);

  await form.answerLookup({
    ...lvivRecord,
    SettlementRef: LVIV.value,
    CityRef: LVIV.deliveryCity
  });
  fields = form.view();
  assert.equal(fields.city.currentValue, LVIV.label);
  assert.equal(fields.warehouses.currentValue, lvivDivision.name);
  assert.equal(form.estimate.cityRef, LVIV.deliveryCity);
  assert.equal(form.map.options.city.fromMap, true);
});

test("a look-alike of the chosen city never keeps that city or its branches", async () => {
  const sambir = {
    label: "м. Самбір, Самбірський р-н, Львівська обл.",
    value: "5ec09d88-e1c2-11e3-8c4a-0050568002cf",
    deliveryCity: "6ec09d88-e1c2-11e3-8c4a-0050568002cf",
    name: "Самбір",
    area: "Львівська"
  };
  const form = mountForm();
  form.settlementBranches[sambir.value] = [
    { Description: "Самбір 1", Ref: "s1" }
  ];
  await form.chooseCity(sambir);
  form.map.options.onSelect({
    name: "Відділення №1: вул. Галицька, 1",
    externalId: NOVE_LVIV_BRANCH,
    address:
      "82000, Україна, Львівська область, Самбірський район, місто Старий Самбір",
    addressParts: { city: "місто Старий Самбір", region: "Самбірський район" }
  });
  let fields = form.view();
  assert.equal(
    fields.city.currentValue,
    "місто Старий Самбір, Самбірський район"
  );
  assert.deepEqual(labels(fields.warehouses.options), [
    "Відділення №1: вул. Галицька, 1"
  ]);
  assert.equal(form.estimate.cityRef, null);

  await form.answerLookup(null);
  fields = form.view();
  assert.equal(
    fields.city.currentValue,
    "місто Старий Самбір, Самбірський район"
  );
  assert.equal(form.estimate.cityRef, null);
});

test("one city never shows twice among the city options", async () => {
  const form = mountForm();
  form.settlements.push({
    ...listedVillage,
    Present: "село Нове, Київська область"
  });
  form.map.options.onSelect(noveDivision);
  await form.answerLookup(noveRecord);
  form.list.data = [{ ...NOVE_KYIV }, LVIV];
  const { city } = form.view();
  assert.deepEqual(labels(city.options), [city.currentValue, LVIV.label]);
});

test("a city typed while the map's city is looked up is not overwritten", async () => {
  const form = mountForm();
  form.map.options.onSelect(noveDivision);
  form.view().city.onChange({ target: { value: "Оде" } });
  await form.answerLookup(noveRecord);
  const fields = form.view();
  assert.equal(fields.city.currentValue, "Оде");
  assert.equal(fields.warehouses.currentValue, "");
  assert.equal(form.estimate.cityRef, null);
});

test("a city chosen from the list while the map's city is looked up wins", async () => {
  const form = mountForm();
  form.map.options.onSelect(noveDivision);
  await form.chooseCity(LVIV);
  await form.answerLookup(noveRecord);
  assert.equal(form.view().city.currentValue, LVIV.label);
  assert.equal(form.estimate.cityRef, LVIV.deliveryCity);
});

test("the city the map put in the form stays among the city options", async () => {
  const form = mountForm();
  form.settlements.push(listedVillage);
  form.list.data = [LVIV];
  form.map.options.onSelect(noveDivision);
  let { city } = form.view();
  assert.deepEqual(labels(city.options), [city.currentValue, LVIV.label]);
  city.handleOptionClick(city.options[0]);
  assert.equal(form.view().warehouses.currentValue, noveDivision.name);

  await form.answerLookup(noveRecord);
  ({ city } = form.view());
  assert.deepEqual(labels(city.options), [city.currentValue, LVIV.label]);
  city.handleOptionClick(city.options[0]);
  assert.equal(form.view().warehouses.currentValue, noveDivision.name);
  assert.equal(form.estimate.cityRef, NOVE_KYIV.deliveryCity);
});

test("clearing the city field empties the city, the branch and the estimate", async () => {
  const form = mountForm();
  form.settlements.push(listedVillage);
  form.map.options.onSelect(noveDivision);
  await form.answerLookup(noveRecord);
  form.view().city.setCurrentValue("");
  const fields = form.view();
  assert.equal(fields.city.currentValue, "");
  assert.equal(fields.warehouses.currentValue, "");
  assert.equal(form.estimate.cityRef, null);
  assert.equal(form.map.options.city, null);
});

test("a branch typed by hand does not outlive a change of the city", async () => {
  const form = mountForm();
  form.map.options.onSelect(lvivDivision);
  await form.failLookup();
  form.view().courier.onChange();
  form.view().warehouse.onChange();
  form.view().warehouses.onChange({ target: { value: "Branch 5, Lviv" } });
  assert.equal(form.view().warehouses.currentValue, "Branch 5, Lviv");
  form.view().city.onChange({ target: { value: "Київ" } });
  const fields = form.view();
  assert.equal(fields.city.currentValue, "Київ");
  assert.equal(fields.warehouses.currentValue, "");
});

test("a city list entry without its own wording keeps the confirmed city", async () => {
  const form = mountForm();
  await form.chooseCity(NOVE_KYIV);
  form.settlements.push({ Ref: NOVE_KYIV.value, Present: "" });
  form.map.options.onSelect(noveDivision);
  await form.answerLookup(noveRecord);
  assert.equal(form.view().city.currentValue, NOVE_KYIV.label);
  assert.equal(form.estimate.cityRef, NOVE_KYIV.deliveryCity);
  assert.equal(form.map.options.city.name, "Нове");
});

test("of two branches picked in a row only the last one sets the city", async () => {
  const form = mountForm();
  form.settlements.push({
    Ref: lvivRecord.SettlementRef,
    DeliveryCity: lvivRecord.CityRef,
    MainDescription: LVIV.name,
    Area: LVIV.area,
    Present: LVIV.label
  });
  form.map.options.onSelect(noveDivision);
  form.view();
  form.map.options.onSelect(lvivDivision);
  form.view();
  const [first, second] = form.branchLookups;
  second.resolve({ success: true, data: [lvivRecord] });
  await flush();
  first.resolve({ success: true, data: [noveRecord] });
  await flush();
  const fields = form.view();
  assert.equal(fields.city.currentValue, LVIV.label);
  assert.equal(fields.warehouses.currentValue, lvivDivision.name);
  assert.equal(form.estimate.cityRef, lvivRecord.CityRef);
});

test("the map is switched off for courier delivery", async () => {
  const form = mountForm();
  assert.equal(form.map.options.enabled, true);
  form.formik.values.deliveryType = "courier";
  form.view();
  assert.equal(form.map.options.enabled, false);
});

test("a map lookup cannot restore a cleared branch or an abandoned address", async () => {
  const form = mountForm();
  form.map.options.onSelect(noveDivision);
  form.view().courier.onChange();
  await form.answerLookup(noveRecord);
  assert.equal(form.estimate.cityRef, null);
  assert.equal(form.formik.values.warehouses, "");
});

test("an offline map lookup can be retried without treating its text as a verified branch", async () => {
  const form = mountForm({ privateLookup: true });
  form.settlements.push(listedVillage);
  form.map.options.onSelect(noveDivision);
  await form.failLookup();
  const fields = form.view();
  assert.equal(fields.warehouses.currentValue, noveDivision.name);
  assert.equal(form.formik.values.selectedBranch, null);
  assert.ok(fields.retry);
  fields.retry.onClick();
  assert.deepEqual(form.methods, ["POST", "POST"]);
  assert.equal(form.branchLookups.at(-1).ref, NOVE_BRANCH);
  await form.answerLookup({
    ...noveRecord,
    Ref: NOVE_BRANCH,
    WarehouseStatus: "Working"
  });
  assert.equal(form.view().retry, undefined);
  assert.equal(form.formik.values.selectedBranch.value, NOVE_BRANCH);
  assert.equal(form.estimate.cityRef, NOVE_KYIV.deliveryCity);
});

test("a stale map reference or a closed branch without settlement data cannot be used as a manual fallback", async () => {
  for (const record of [
    null,
    { ...noveRecord, Ref: NOVE_LVIV_BRANCH },
    { Ref: NOVE_BRANCH, WarehouseStatus: "Closed" }
  ]) {
    const form = mountForm();
    form.map.options.onSelect(noveDivision);
    await form.answerLookup(record);
    assert.equal(form.view().warehouses.currentValue, "");
    assert.equal(form.formik.values.selectedBranch, null);
    assert.equal(form.view().retry, undefined);
    assert.ok(form.view().alerts.includes("branchMap.unavailable"));
  }
});

test("replacing a map selection or leaving the form cancels the previous verification", async () => {
  for (const action of ["city", "branch", "courier", "unmount"]) {
    const form = mountForm();
    form.map.options.onSelect(noveDivision);
    const fields = form.view();
    const [request] = form.branchLookups;
    if (action === "city") await form.chooseCity(LVIV);
    if (action === "branch")
      fields.warehouses.onChange({ target: { value: "New" } });
    if (action === "courier") fields.courier.onChange();
    if (action === "unmount") form.unmount();
    const expected = structuredClone(form.formik.values);
    assert.equal(request.signal?.aborted, true);
    request.resolve({
      success: true,
      data: [{ ...noveRecord, Ref: NOVE_BRANCH }]
    });
    await flush();
    assert.deepEqual(form.formik.values, expected);
    if (action !== "unmount") assert.deepEqual(form.view().statuses, []);
  }
});

test("map and dropdown picks retain their real refs until the label is edited", async () => {
  const form = mountForm();
  form.settlements.push(listedVillage);
  form.map.options.onSelect(noveDivision);
  await form.answerLookup({ ...noveRecord, Ref: noveDivision.externalId });
  assert.equal(form.formik.values.selectedCity.value, NOVE_KYIV.value);
  assert.equal(
    form.formik.values.selectedBranch.value,
    noveDivision.externalId
  );
  form.view().warehouses.onChange({ target: { value: "text" } });
  assert.equal(form.formik.values.selectedBranch, null);
  form
    .view()
    .warehouses.handleOptionClick({ value: "branch-3", label: "Branch 3" });
  assert.equal(form.formik.values.selectedBranch.value, "branch-3");
  form.view().city.setCurrentValue("");
  assert.equal(form.formik.values.selectedCity, null);
  assert.equal(form.formik.values.selectedBranch, null);
});
