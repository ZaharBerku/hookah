import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";
import { createLoader } from "./support/load-tsx.mjs";

const {
  SERVICE_TYPES,
  cacheControl,
  carrierEndpoint,
  cacheSeconds,
  dispatchDates,
  formatRange,
  isCalendarDay,
  isCityRef,
  readDeliveryDate,
  toRange
} = load(resolve(src, "lib/deliveryEstimate.ts"));

const answer = (date) => ({
  success: true,
  data: [{ DeliveryDate: { date, timezone_type: 3, timezone: "Europe/Kyiv" } }]
});

test("dispatch days are tomorrow and the day after by the Kyiv calendar", () => {
  assert.deepEqual(dispatchDates(new Date("2026-12-22T10:00:00Z")), [
    "23.12.2026",
    "24.12.2026"
  ]);
  assert.deepEqual(dispatchDates(new Date("2026-12-22T22:30:00Z")), [
    "24.12.2026",
    "25.12.2026"
  ]);
});

test("dispatch days roll over the month and the year", () => {
  assert.deepEqual(dispatchDates(new Date("2026-12-30T10:00:00Z")), [
    "31.12.2026",
    "01.01.2027"
  ]);
});

test("the carrier's delivery date is read as a calendar day", () => {
  assert.equal(
    readDeliveryDate(answer("2026-12-24 15:00:00.000000")),
    "2026-12-24"
  );
});

test("a failed or malformed carrier answer gives no date", () => {
  assert.equal(readDeliveryDate({ success: false, data: [] }), null);
  assert.equal(readDeliveryDate(answer("24.12.2026")), null);
  assert.equal(readDeliveryDate({ success: true, data: [{}] }), null);
  assert.equal(readDeliveryDate(null), null);
  assert.equal(readDeliveryDate("oops"), null);
});

test("a day the calendar does not have is never taken for a date", () => {
  assert.equal(readDeliveryDate(answer("0000-00-00 00:00:00.000000")), null);
  assert.equal(readDeliveryDate(answer("2026-13-01 15:00:00.000000")), null);
  assert.equal(readDeliveryDate(answer("2026-02-30 15:00:00.000000")), null);
  assert.equal(isCalendarDay("2026-12-24"), true);
  assert.equal(isCalendarDay("2028-02-29"), true);
  assert.equal(isCalendarDay("2026-02-29"), false);
  assert.equal(isCalendarDay("2026-13-01"), false);
  assert.equal(isCalendarDay("24.12.2026"), false);
  assert.equal(isCalendarDay(null), false);
});

test("the range runs from the earliest to the latest date", () => {
  assert.deepEqual(toRange(["2026-12-25", "2026-12-24"]), {
    from: "2026-12-24",
    to: "2026-12-25"
  });
  assert.deepEqual(toRange(["2026-12-24", "2026-12-24"]), {
    from: "2026-12-24",
    to: "2026-12-24"
  });
});

test("a missing date leaves no range", () => {
  assert.equal(toRange(["2026-12-24", null]), null);
  assert.equal(toRange([]), null);
});

test("the range reads as a day, a span inside a month, or a span across months", () => {
  assert.equal(
    formatRange({ from: "2026-12-24", to: "2026-12-24" }, "uk"),
    "24 грудня"
  );
  assert.equal(
    formatRange({ from: "2026-12-24", to: "2026-12-25" }, "uk"),
    "24–25 грудня"
  );
  assert.equal(
    formatRange({ from: "2026-12-31", to: "2027-01-02" }, "uk"),
    "31 грудня – 2 січня"
  );
  assert.equal(
    formatRange({ from: "2026-12-24", to: "2026-12-25" }, "ru"),
    "24–25 декабря"
  );
});

test("only a settlement reference passes as a city", () => {
  assert.equal(isCityRef("db5c88f5-391c-11dd-90d9-001a92567626"), true);
  assert.equal(isCityRef(""), false);
  assert.equal(isCityRef("Львів"), false);
  assert.equal(isCityRef(["db5c88f5-391c-11dd-90d9-001a92567626"]), false);
  assert.equal(isCityRef(null), false);
});

test("an estimate is cached for an hour but never past Kyiv midnight", () => {
  assert.equal(cacheSeconds(new Date("2026-12-22T10:00:00Z")), 3600);
  assert.equal(cacheSeconds(new Date("2026-12-22T21:50:00Z")), 600);
  assert.equal(cacheSeconds(new Date("2026-12-22T21:59:59.900Z")), 1);
});

test("an estimate that crossed Kyiv midnight while it was fetched is not cached", () => {
  assert.equal(
    cacheControl(
      new Date("2026-12-22T21:50:00Z"),
      new Date("2026-12-22T21:50:05Z")
    ),
    "public, max-age=0, s-maxage=595"
  );
  assert.equal(
    cacheControl(
      new Date("2026-12-22T21:59:57Z"),
      new Date("2026-12-22T22:00:02Z")
    ),
    "no-store"
  );
});

test("a browser without the Kyiv time zone still formats the dates", () => {
  const Original = Intl.DateTimeFormat;
  Intl.DateTimeFormat = function (locale, options) {
    if (options?.timeZone === "Europe/Kyiv") {
      throw new RangeError("Invalid time zone specified: Europe/Kyiv");
    }
    return new Original(locale, options);
  };
  try {
    const fresh = createLoader({})(resolve(src, "lib/deliveryEstimate.ts"));
    assert.equal(
      fresh.formatRange({ from: "2026-12-24", to: "2026-12-25" }, "uk"),
      "24–25 грудня"
    );
  } finally {
    Intl.DateTimeFormat = Original;
  }
});

test("each delivery type maps to a carrier service", () => {
  assert.deepEqual(SERVICE_TYPES, {
    warehouse: "WarehouseWarehouse",
    courier: "WarehouseDoors"
  });
});

test("the carrier endpoint ends with a slash so a POST is never redirected", () => {
  assert.equal(
    carrierEndpoint("https://api.novaposhta.ua/v2.0/json"),
    "https://api.novaposhta.ua/v2.0/json/"
  );
  assert.equal(
    carrierEndpoint(" https://api.novaposhta.ua/v2.0/json/ "),
    "https://api.novaposhta.ua/v2.0/json/"
  );
  assert.equal(
    carrierEndpoint(undefined),
    "https://api.novaposhta.ua/v2.0/json/"
  );
  assert.equal(carrierEndpoint(""), "https://api.novaposhta.ua/v2.0/json/");
});

const createEstimateRunner = () => {
  const slots = [];
  let cursor = 0;
  const slot = (init) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = init();
    return slots[index];
  };
  const react = {
    useState: (initial) => {
      const entry = slot(() => {
        const state = { value: initial };
        state.set = (next) => {
          state.value = typeof next === "function" ? next(state.value) : next;
        };
        return state;
      });
      return [entry.value, entry.set];
    },
    useRef: (initial) => slot(() => ({ current: initial })),
    useEffect: (effect, deps) => {
      const entry = slot(() => ({ deps: null, cleanup: undefined }));
      if (entry.deps && deps.every((dep, index) => dep === entry.deps[index])) {
        return;
      }
      entry.cleanup?.();
      entry.deps = deps;
      entry.cleanup = effect();
    }
  };
  const { useDeliveryEstimate } = createLoader({ react })(
    resolve(src, "componets/organisms/ContactForm/useDeliveryEstimate.ts")
  );
  return (fetchRange, cityRef, type) => {
    cursor = 0;
    return useDeliveryEstimate(fetchRange, cityRef, type);
  };
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};

const flush = () => new Promise((done) => setImmediate(done));

const lviv = { from: "2026-12-24", to: "2026-12-25" };
const odesa = { from: "2026-12-25", to: "2026-12-26" };

test("the estimate appears once the carrier answers for the chosen city", async () => {
  const calls = [];
  const answer = deferred();
  const fetchRange = (cityRef, type) => {
    calls.push([cityRef, type]);
    return answer.promise;
  };
  const render = createEstimateRunner();
  assert.equal(render(fetchRange, null, "warehouse"), null);
  assert.deepEqual(calls, []);
  assert.equal(render(fetchRange, "lviv", "warehouse"), null);
  assert.deepEqual(calls, [["lviv", "warehouse"]]);
  answer.resolve(lviv);
  await flush();
  assert.deepEqual(render(fetchRange, "lviv", "warehouse"), lviv);
});

test("a late answer for the previous city never shows for the new one", async () => {
  const answers = { lviv: deferred(), odesa: deferred() };
  const fetchRange = (cityRef) => answers[cityRef].promise;
  const render = createEstimateRunner();
  render(fetchRange, "lviv", "warehouse");
  render(fetchRange, "odesa", "warehouse");
  answers.odesa.resolve(odesa);
  await flush();
  answers.lviv.resolve(lviv);
  await flush();
  assert.deepEqual(render(fetchRange, "odesa", "warehouse"), odesa);
});

test("changing the delivery type hides the estimate until the new one arrives", async () => {
  const courier = deferred();
  const fetchRange = (cityRef, type) =>
    type === "courier" ? courier.promise : Promise.resolve(lviv);
  const render = createEstimateRunner();
  render(fetchRange, "lviv", "warehouse");
  await flush();
  assert.deepEqual(render(fetchRange, "lviv", "warehouse"), lviv);
  assert.equal(render(fetchRange, "lviv", "courier"), null);
  courier.resolve(odesa);
  await flush();
  assert.deepEqual(render(fetchRange, "lviv", "courier"), odesa);
});

test("a failed estimate shows nothing and clearing the city hides it", async () => {
  const fetchRange = (cityRef) =>
    cityRef === "lviv" ? Promise.resolve(lviv) : Promise.reject(new Error());
  const render = createEstimateRunner();
  render(fetchRange, "lviv", "warehouse");
  await flush();
  assert.deepEqual(render(fetchRange, "lviv", "warehouse"), lviv);
  assert.equal(render(fetchRange, "odesa", "warehouse"), null);
  await flush();
  assert.equal(render(fetchRange, "odesa", "warehouse"), null);
  assert.equal(render(fetchRange, null, "warehouse"), null);
});

test("a failed refresh drops the estimate it was meant to replace", async () => {
  let fail = false;
  const fetchRange = () =>
    fail ? Promise.reject(new Error()) : Promise.resolve(lviv);
  const render = createEstimateRunner();
  render(fetchRange, "lviv", "warehouse");
  await flush();
  assert.deepEqual(render(fetchRange, "lviv", "warehouse"), lviv);
  render(fetchRange, "lviv", "courier");
  fail = true;
  render(fetchRange, "lviv", "warehouse");
  await flush();
  assert.equal(render(fetchRange, "lviv", "warehouse"), null);
});

test("going back to a delivery type shows no estimate until it is fetched again", async () => {
  const again = deferred();
  let calls = 0;
  const fetchRange = (cityRef, type) => {
    calls += 1;
    if (type === "courier") return new Promise(() => {});
    return calls === 1 ? Promise.resolve(lviv) : again.promise;
  };
  const render = createEstimateRunner();
  render(fetchRange, "lviv", "warehouse");
  await flush();
  assert.deepEqual(render(fetchRange, "lviv", "warehouse"), lviv);
  render(fetchRange, "lviv", "courier");
  assert.equal(render(fetchRange, "lviv", "warehouse"), null);
  again.resolve(odesa);
  await flush();
  assert.deepEqual(render(fetchRange, "lviv", "warehouse"), odesa);
});
