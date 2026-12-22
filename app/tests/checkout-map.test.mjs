import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createHookRunner, deferred, flush } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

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

const walk = (node, visit) => {
  if (Array.isArray(node)) return node.forEach((child) => walk(child, visit));
  if (!node || typeof node !== "object") return;
  visit(node);
  walk(node.props?.children, visit);
};

const mountForm = () => {
  const runner = createHookRunner();
  const branchLookups = [];
  const settlementBranches = {};
  const settlements = [];
  const map = {};
  const estimate = {};
  const list = { data: [], isLoading: false, fetch: () => {} };
  const formik = {
    values: { city: "", warehouses: "", deliveryType: "warehouse" },
    touched: {},
    errors: {},
    handleChange: () => {},
    setFieldValue: (field, value) => {
      formik.values[field] = value;
    }
  };
  const element = (type, props) => ({ type, props });
  const { ContactForm } = createLoader({
    react: runner.react,
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    axios: {
      __esModule: true,
      default: {
        get: async (url, { params }) => {
          if (params.warehouseRef) {
            const lookup = deferred();
            branchLookups.push({ ref: params.warehouseRef, ...lookup });
            return { data: await lookup.promise };
          }
          if (params.cityName) {
            return {
              data: { success: true, data: [{ Addresses: settlements }] }
            };
          }
          return {
            data: {
              success: true,
              data: settlementBranches[params.settlementRef] ?? []
            }
          };
        }
      }
    },
    "next-intl": {
      useLocale: () => "uk",
      useTranslations: () => (key) => key
    },
    "@/componets/atoms": {
      Field: "Field",
      FieldFormat: "FieldFormat",
      Typography: "Typography"
    },
    "@/componets/molecules": { Autocomplete: "Autocomplete" },
    "@/hooks/index": { useAsyncList: () => list },
    "@/lib/storefrontAnalytics": { trackBranchMap: () => {} },
    "./useBranchMap": {
      useBranchMap: (options) => {
        map.options = options;
        return { status: "idle", open: () => {} };
      }
    },
    "./useDeliveryEstimate": {
      useDeliveryEstimate: (fetchRange, cityRef, type) => {
        Object.assign(estimate, { cityRef, type });
        return null;
      }
    }
  })(resolve(src, "componets/organisms/ContactForm/index.tsx"));

  const view = () => {
    const fields = {};
    walk(
      runner.render(() => ContactForm({ formik })),
      (node) => {
        if (node.type === "Autocomplete") fields[node.props.name] = node.props;
        if (node.type === "input" && node.props.type === "radio") {
          fields[node.props.value] = node.props;
        }
      }
    );
    return fields;
  };
  const answerLookup = async (record) => {
    branchLookups.at(-1).resolve({
      success: true,
      data: record ? [record] : []
    });
    await flush();
    view();
  };
  const failLookup = async () => {
    branchLookups.at(-1).reject(new Error("offline"));
    await flush();
    view();
  };
  const chooseCity = async (city) => {
    list.data = [city];
    view().city.handleOptionClick(city);
    await flush();
    view();
  };
  view();
  return {
    view,
    map,
    estimate,
    formik,
    list,
    branchLookups,
    settlementBranches,
    settlements,
    answerLookup,
    failLookup,
    chooseCity
  };
};

const labels = (options) => options.map((option) => option.label);

test("a branch picked on the map in another city moves the form to that city", async () => {
  const form = mountForm();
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
  assert.equal(
    fields.city.currentValue,
    "село Нове, Києво-Святошинський, Київська"
  );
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
  form.settlements.push({ Ref: NOVE_KYIV.value, Present: "" });
  form.map.options.onSelect(noveDivision);
  await form.answerLookup(noveRecord);
  assert.equal(
    form.view().city.currentValue,
    "село Нове, Києво-Святошинський, Київська"
  );
  assert.equal(form.estimate.cityRef, NOVE_KYIV.deliveryCity);
  assert.equal(form.map.options.city.name, "Нове");
});

test("of two branches picked in a row only the last one sets the city", async () => {
  const form = mountForm();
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
  assert.equal(fields.city.currentValue, "місто Львів, Львівська");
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
