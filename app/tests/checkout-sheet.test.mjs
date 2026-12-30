import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { mountForm, walk } from "./support/contact-form.mjs";
import { flush } from "./support/hook-runner.mjs";
import { src } from "./support/load-tsx.mjs";

const POPULAR = JSON.parse(
  readFileSync(resolve(src, "lib/popularCities.json"), "utf8")
);
const LVIV = POPULAR.find((city) => city.slug === "lviv");
const SAMBIR = {
  label: "м. Самбір, Самбірський р-н, Львівська обл.",
  value: "0e7dda98-4b3a-11e4-ab6d-005056801329",
  deliveryCity: "b8515b0a-f6dd-11e8-ad0d-005056b24375",
  name: "Самбір",
  area: "Львівська"
};
const LVIV_BRANCHES = [
  { Description: "Відділення №1: вул. Городоцька, 359", Ref: "l1" },
  { Description: "Відділення №2: вул. Пластова, 7", Ref: "l2" }
];

const LVIV_DIVISION = {
  name: "Відділення №10 (до 10 кг): вул. Левицького, 7",
  externalId: "2ec09d88-e1c2-11e3-8c4a-0050568002cf",
  address: "79000, Україна, Львівська область, місто Львів, Левицького, 7",
  addressParts: { city: "місто Львів", region: "Львівська область" }
};
const LVIV_RECORD = {
  SettlementRef: LVIV.value,
  SettlementDescription: "Львів",
  SettlementTypeDescription: "місто",
  SettlementAreaDescription: "Львівська",
  CityRef: LVIV.deliveryCity
};
const LVIV_LISTING = {
  Ref: LVIV.value,
  DeliveryCity: LVIV.deliveryCity,
  MainDescription: LVIV.name,
  Area: LVIV.area,
  Present: "місто Львів, Львівська область"
};

const labels = (options) => options.map((option) => option.label);
const buttons = (node) => {
  const found = [];
  walk(node, (child) => {
    if (child.type === "button") found.push(child.props);
  });
  return found;
};
const text = (node) => {
  const parts = [];
  const read = (child) => {
    if (typeof child === "string") parts.push(child);
    else if (Array.isArray(child)) child.forEach(read);
    else if (child?.props) read(child.props.children);
  };
  read(node);
  return parts.join(" ");
};

const phoneForm = () => {
  const form = mountForm({ phone: true });
  form.settlementBranches[LVIV.value] = LVIV_BRANCHES;
  const pickCity = async (city) => {
    form.view().pickers.city.onOpen();
    form.view().sheet.onSelect(city);
    await flush();
    return form.view();
  };
  return { ...form, pickCity };
};

test("a wide screen keeps the dropdowns and the map link, a phone gets field buttons", () => {
  const wide = mountForm().view();
  assert.ok(wide.city && wide.warehouses && wide.mapButton);
  assert.deepEqual(wide.pickers, {});

  const phone = mountForm({ phone: true }).view();
  assert.deepEqual(Object.keys(phone.pickers), ["city", "warehouses"]);
  assert.equal(phone.city, undefined);
  assert.equal(phone.warehouses, undefined);
  assert.equal(phone.mapButton, undefined);
  assert.equal(phone.sheet, undefined);
});

test("the city sheet opens with the cities the site delivers to", () => {
  const form = phoneForm();
  form.view().pickers.city.onOpen();
  const { sheet, pickers } = form.view();
  assert.equal(pickers.city.expanded, true);
  assert.equal(sheet.title, "labels.city");
  assert.equal(sheet.search, "");
  assert.equal(sheet.caption, "sheet.regionalCentres");
  assert.equal(sheet.leading, undefined);
  assert.equal(Boolean(sheet.isLoading), false);
  assert.deepEqual(
    labels(sheet.options),
    POPULAR.map((city) => city.label)
  );
});

test("typing in the city sheet searches the carrier and never touches the form", () => {
  const form = phoneForm();
  form.view().pickers.city.onOpen();
  form.list.isPending = true;
  form.view().sheet.onSearch("Самб");
  let sheet = form.view().sheet;
  assert.equal(sheet.search, "Самб");
  assert.deepEqual(form.list.queries, [{ cityName: "Самб", location: "uk" }]);
  assert.equal(sheet.isLoading, true);
  assert.equal(form.formik.values.city, "");

  form.list.isPending = false;
  form.list.data = [SAMBIR];
  sheet = form.view().sheet;
  assert.equal(sheet.isLoading, false);
  assert.equal(sheet.caption, undefined);
  assert.deepEqual(labels(sheet.options), [SAMBIR.label]);

  form.list.isPending = true;
  const cancels = form.list.cancels;
  form.view().sheet.onSearch("  ");
  sheet = form.view().sheet;
  assert.equal(form.list.cancels, cancels + 1);
  assert.equal(Boolean(sheet.isLoading), false);
  assert.equal(sheet.options.length, POPULAR.length);
  assert.equal(form.formik.values.city, "");
});

test("a city picked in the sheet fills the form and opens the branch sheet", async () => {
  const form = phoneForm();
  const { sheet, pickers } = await form.pickCity(LVIV);
  assert.equal(form.formik.values.city, LVIV.label);
  assert.equal(pickers.city.value, LVIV.label);
  assert.equal(form.estimate.cityRef, LVIV.deliveryCity);
  assert.equal(sheet.title, "sheet.branchTitle");
  assert.equal(sheet.search, "");
  assert.deepEqual(
    labels(sheet.options),
    LVIV_BRANCHES.map((branch) => branch.Description)
  );
});

test("a city found by search is picked like one from the first list", async () => {
  const form = phoneForm();
  form.settlementBranches[SAMBIR.value] = [
    { Description: "Відділення №1: вул. Чорновола, 2", Ref: "s1" }
  ];
  form.view().pickers.city.onOpen();
  form.view().sheet.onSearch("Самб");
  form.list.data = [SAMBIR];
  form.view().sheet.onSelect(SAMBIR);
  await flush();
  const { sheet } = form.view();
  assert.equal(form.formik.values.city, SAMBIR.label);
  assert.equal(sheet.search, "");
  assert.deepEqual(labels(sheet.options), ["Відділення №1: вул. Чорновола, 2"]);
});

test("with courier delivery a picked city only closes the sheet", async () => {
  const form = phoneForm();
  form.view().courier.onChange();
  const view = await form.pickCity(LVIV);
  assert.equal(form.formik.values.city, LVIV.label);
  assert.equal(view.sheet, undefined);
  assert.equal(view.pickers.warehouses, undefined);
});

test("the branch sheet offers the map first, then the branches of the city", async () => {
  const form = phoneForm();
  let { sheet } = await form.pickCity(LVIV);
  const [mapRow] = buttons(sheet.leading);
  assert.match(text(sheet.leading), /branchMap\.open/);
  assert.equal(typeof mapRow.onClick, "function");

  sheet.onSelect(sheet.options[1]);
  const view = form.view();
  assert.equal(view.sheet, undefined);
  assert.equal(form.formik.values.warehouses, LVIV_BRANCHES[1].Description);
  assert.equal(view.pickers.warehouses.value, LVIV_BRANCHES[1].Description);

  view.pickers.warehouses.onOpen();
  sheet = form.view().sheet;
  assert.equal(sheet.selected, LVIV_BRANCHES[1].Description);
  assert.equal(sheet.options.length, 2);
});

test("typing in the branch sheet searches the city's branches and leaves the form alone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const form = phoneForm();
  const settle = async () => {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    return form.view();
  };
  form.view().pickers.city.onOpen();
  form.view().sheet.onSelect(LVIV);
  await settle();
  const before = form.requests.length;

  form.view().sheet.onSearch("Пласт");
  assert.equal(form.view().sheet.isLoading, true);
  t.mock.timers.tick(400);
  const { sheet } = await settle();
  assert.equal(sheet.search, "Пласт");
  assert.equal(form.requests.at(-1).findByString, "Пласт");
  assert.equal(form.requests.at(-1).settlementRef, LVIV.value);
  assert.equal(form.formik.values.warehouses, "");

  sheet.onClose();
  assert.equal(form.view().sheet, undefined);
  assert.equal(form.formik.values.warehouses, "");

  form.view().pickers.warehouses.onOpen();
  const reopened = await settle();
  assert.equal(reopened.sheet.search, "");
  assert.equal(form.requests.at(-1).findByString, "");
  assert.equal(form.requests.length, before + 2);
});

test("a long search is cut to what the lookup route accepts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const form = phoneForm();
  form.view().pickers.city.onOpen();
  form.view().sheet.onSelect(LVIV);
  form.view().sheet.onSearch("ї".repeat(140));
  t.mock.timers.tick(400);
  await Promise.resolve();
  assert.equal(form.requests.at(-1).findByString, "ї".repeat(100));
});

test("the map row closes the sheet before the map is opened", async () => {
  const form = phoneForm();
  const { sheet } = await form.pickCity(LVIV);
  buttons(sheet.leading)[0].onClick();
  assert.equal(form.map.opens, 0);
  const view = form.view();
  assert.equal(view.sheet, undefined);
  assert.equal(form.map.opens, 1);
  form.view();
  assert.equal(form.map.opens, 1);
});

test("without a city the branch sheet shows the map and leads to the city sheet", () => {
  const form = phoneForm();
  form.view().pickers.warehouses.onOpen();
  const { sheet } = form.view();
  assert.equal(sheet.title, "sheet.branchTitle");
  assert.equal(buttons(sheet.leading).length, 1);
  assert.deepEqual(sheet.options, []);
  assert.match(text(sheet.empty), /sheet\.cityFirst/);

  const [toCity] = buttons(sheet.empty);
  assert.match(text({ props: toCity }), /sheet\.chooseCity/);
  toCity.onClick();
  assert.equal(form.view().sheet.title, "labels.city");
});

test("the phone field buttons clear the city with its branch, or the branch alone", async () => {
  const form = phoneForm();
  let view = await form.pickCity(LVIV);
  view.sheet.onSelect(view.sheet.options[0]);
  form.view().pickers.warehouses.onClear();
  assert.equal(form.formik.values.warehouses, "");
  assert.equal(form.formik.values.city, LVIV.label);

  form.formik.setFieldValue("warehouses", LVIV_BRANCHES[0].Description);
  form.view().pickers.city.onClear();
  view = form.view();
  assert.equal(form.formik.values.city, "");
  assert.equal(form.formik.values.warehouses, "");
  assert.equal(form.estimate.cityRef, null);
});

test("a sheet does not survive a wide screen or a switch to courier", async () => {
  const form = phoneForm();
  await form.pickCity(LVIV);
  form.screen.phone = false;
  assert.equal(form.view().sheet, undefined);
  form.screen.phone = true;
  assert.equal(form.view().sheet, undefined);

  form.view().pickers.warehouses.onOpen();
  assert.ok(form.view().sheet);
  form.view().courier.onChange();
  assert.equal(form.view().sheet, undefined);
  form.view().warehouse.onChange();
  assert.equal(form.view().sheet, undefined);
});

test("a phone shows the map's loading and error under the branch field", () => {
  const form = phoneForm();
  assert.deepEqual(form.view().statuses, []);
  form.map.status = "loading";
  assert.deepEqual(form.view().statuses, ["branchMap.loading"]);
  form.map.status = "ready";
  assert.deepEqual(form.view().statuses, []);
  assert.deepEqual(form.view().alerts, []);
  form.map.status = "error";
  assert.deepEqual(form.view().alerts, ["branchMap.error"]);
});

test("typing on the phone protects the active city or branch search from late account defaults", () => {
  const edited = [];
  const form = mountForm({
    phone: true,
    onEdit: (field) => edited.push(field)
  });
  form.view().pickers.city.onOpen();
  form.view().sheet.onSearch("Lvi");
  assert.deepEqual(edited, ["city"]);
  form.view().sheet.onSelect(LVIV);
  form.view().sheet.onSearch("Plas");
  assert.equal(edited.at(-1), "warehouses");
  form.view().sheet.onSearch("");
});

test("text typed in a dropdown without a pick is not the phone's chosen value", async () => {
  const branch = mountForm();
  branch.settlementBranches[LVIV.value] = LVIV_BRANCHES;
  await branch.chooseCity(LVIV);
  branch.view().warehouses.onChange({ target: { value: "Пласт" } });
  assert.equal(branch.formik.values.warehouses, "Пласт");
  branch.screen.phone = true;
  branch.view();
  const view = branch.view();
  assert.equal(view.pickers.warehouses.value, "");
  assert.equal(view.pickers.city.value, LVIV.label);

  const city = mountForm();
  city.view().city.onChange({ target: { value: "Льв" } });
  city.screen.phone = true;
  city.view();
  assert.equal(city.view().pickers.city.value, "");
});

test("a branch and a city that were picked stay when the screen becomes a phone", async () => {
  const listed = mountForm();
  listed.settlementBranches[LVIV.value] = LVIV_BRANCHES;
  await listed.chooseCity(LVIV);
  const [first] = listed.view().warehouses.options;
  listed.view().warehouses.handleOptionClick(first);
  listed.screen.phone = true;
  listed.view();
  let view = listed.view();
  assert.equal(view.pickers.city.value, LVIV.label);
  assert.equal(view.pickers.warehouses.value, first.label);

  const mapped = mountForm();
  mapped.settlements.push(LVIV_LISTING);
  mapped.map.options.onSelect(LVIV_DIVISION);
  await flush();
  mapped.screen.phone = true;
  mapped.view();
  view = mapped.view();
  assert.equal(view.pickers.warehouses.value, LVIV_DIVISION.name);
  assert.equal(view.pickers.city.value, mapped.formik.values.city);
  assert.notEqual(view.pickers.city.value, "");
  await mapped.answerLookup({
    ...LVIV_RECORD,
    Ref: LVIV_DIVISION.externalId,
    WarehouseStatus: "Working",
    Description: LVIV_DIVISION.name
  });
  assert.equal(mapped.view().pickers.warehouses.value, LVIV_DIVISION.name);
  assert.equal(mapped.estimate.cityRef, LVIV.deliveryCity);
});

test("a chosen branch outlives a search the buyer gave up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const form = phoneForm();
  const settle = async () => {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    return form.view();
  };
  form.view().pickers.city.onOpen();
  form.view().sheet.onSelect(LVIV);
  let { sheet } = await settle();
  const [chosen] = sheet.options;
  sheet.onSelect(chosen);

  form.view().pickers.warehouses.onOpen();
  form.settlementBranches[LVIV.value] = [LVIV_BRANCHES[1]];
  form.view().sheet.onSearch("Пласт");
  t.mock.timers.tick(400);
  ({ sheet } = await settle());
  assert.deepEqual(labels(sheet.options), [LVIV_BRANCHES[1].Description]);
  sheet.onClose();

  form.screen.phone = false;
  form.view();
  const { warehouses } = form.view();
  assert.equal(warehouses.currentValue, chosen.label);
  assert.ok(labels(warehouses.options).includes(chosen.label));
});

test("a failed city search shows an error with a retry, not the last results", () => {
  const form = phoneForm();
  form.view().pickers.city.onOpen();
  form.view().sheet.onSearch("Самб");
  form.list.data = [SAMBIR];
  form.view().sheet.onSearch("Самбі");
  form.list.error = new Error("offline");
  let { sheet } = form.view();
  assert.deepEqual(sheet.options, []);
  assert.match(text(sheet.empty), /sheet\.cityError/);

  buttons(sheet.empty)[0].onClick();
  assert.deepEqual(form.list.queries.at(-1), {
    cityName: "Самбі",
    location: "uk"
  });
  form.list.isPending = true;
  assert.equal(form.view().sheet.isLoading, true);

  form.list.isPending = false;
  form.view().sheet.onSearch("");
  ({ sheet } = form.view());
  assert.equal(sheet.options.length, POPULAR.length);
});

test("a branch sheet opened while the map's city is looked up fills once it is confirmed", async () => {
  const form = phoneForm();
  form.settlements.push(LVIV_LISTING);
  form.map.options.onSelect(LVIV_DIVISION);
  await flush();
  form.view().pickers.warehouses.onOpen();
  assert.deepEqual(form.view().sheet.options, []);

  await form.answerLookup(LVIV_RECORD);
  await flush();
  form.view();
  await flush();
  const { sheet } = form.view();
  assert.deepEqual(
    labels(sheet.options),
    LVIV_BRANCHES.map((branch) => branch.Description)
  );
});

test("opening a picker gives up a map that has not opened yet", async () => {
  const form = phoneForm();
  const { sheet } = await form.pickCity(LVIV);
  buttons(sheet.leading)[0].onClick();
  form.view();
  assert.equal(form.map.opens, 1);
  const before = form.map.cancels;
  form.view().pickers.warehouses.onOpen();
  assert.equal(form.map.cancels, before + 1);
  form.view().sheet.onClose();
  form.view().pickers.city.onOpen();
  assert.equal(form.map.cancels, before + 2);
});

test("a map city picked again from the list under its listed name survives two turns of the screen", async () => {
  const form = phoneForm();
  form.settlements.push(LVIV_LISTING);
  form.map.options.onSelect(LVIV_DIVISION);
  await flush();
  await form.answerLookup(LVIV_RECORD);
  await flush();
  form.view();
  assert.notEqual(form.formik.values.city, LVIV.label);

  form.view().pickers.city.onOpen();
  form.view().sheet.onSelect(LVIV);
  await flush();
  form.view().sheet.onClose();
  form.screen.phone = false;
  form.view();
  form.screen.phone = true;
  form.view();
  const { pickers } = form.view();
  assert.equal(pickers.city.value, LVIV.label);
  assert.equal(pickers.warehouses.value, LVIV_DIVISION.name);
  assert.equal(form.estimate.cityRef, LVIV.deliveryCity);
});

test("a branch picked in one city is not kept for text typed after the map moved the city", async () => {
  const form = mountForm();
  form.settlementBranches[LVIV.value] = LVIV_BRANCHES;
  await form.chooseCity(LVIV);
  const [first] = form.view().warehouses.options;
  form.view().warehouses.handleOptionClick(first);

  form.map.options.onSelect(LVIV_DIVISION);
  await flush();
  await form.answerLookup({ ...LVIV_RECORD, SettlementRef: SAMBIR.value });
  await flush();
  form.view();
  form.view().warehouses.onChange({ target: { value: first.label } });
  const { warehouses } = form.view();
  assert.equal(warehouses.currentValue, first.label);
  assert.equal(labels(warehouses.options).includes(first.label), false);
});
