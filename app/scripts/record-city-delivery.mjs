// Records Nova Poshta delivery facts for the city pages into src/utils/catalog/cityDelivery.json.
// Run by hand from app/: node scripts/record-city-delivery.mjs
// Reads NOVA_API_KEY (or NEXT_PUBLIC_NOVA_API_KEY); the methods used also answer without a key.
import { writeFile } from "node:fs/promises";

const API = process.env.NOVA_API || "https://api.novaposhta.ua/v2.0/json/";
const API_KEY =
  process.env.NOVA_API_KEY || process.env.NEXT_PUBLIC_NOVA_API_KEY || "";
const OUTPUT = new URL(
  "../src/utils/catalog/cityDelivery.json",
  import.meta.url
);

const SENDER = { slug: "kyiv", name: "Київ", area: "Київська" };

const CITIES = [
  SENDER,
  { slug: "kharkiv", name: "Харків", area: "Харківська" },
  { slug: "lviv", name: "Львів", area: "Львівська" },
  { slug: "odesa", name: "Одеса", area: "Одеська" },
  { slug: "dnipro", name: "Дніпро", area: "Дніпропетровська" },
  { slug: "zaporizhzhia", name: "Запоріжжя", area: "Запорізька" },
  { slug: "vinnytsia", name: "Вінниця", area: "Вінницька" },
  { slug: "zhytomyr", name: "Житомир", area: "Житомирська" },
  { slug: "khmelnytskyi", name: "Хмельницький", area: "Хмельницька" },
  { slug: "poltava", name: "Полтава", area: "Полтавська" },
  { slug: "cherkasy", name: "Черкаси", area: "Черкаська" },
  { slug: "rivne", name: "Рівне", area: "Рівненська" }
];

// A typical order of each LANDING_SECTIONS key: weight in kg and declared value in UAH.
const PARCELS = {
  hookah: { weight: 3, cost: 2000 },
  pod: { weight: 0.3, cost: 700 },
  swipe: { weight: 0.5, cost: 300 },
  bong: { weight: 1.5, cost: 1500 },
  coal: { weight: 1, cost: 300 }
};

const CARGO_TYPE = "9a68df70-0267-42a8-bb5c-37f427e36ee4";

const call = async (modelName, calledMethod, methodProperties) => {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: API_KEY,
          modelName,
          calledMethod,
          methodProperties
        })
      });
      const body = await response.json();
      if (!body.success) {
        throw new Error(`${calledMethod}: ${body.errors?.join("; ")}`);
      }
      return body;
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
};

const cityRef = async ({ name, area }) => {
  const { data } = await call("Address", "getCities", {
    FindByString: name,
    Limit: "50"
  });
  const match = data.find(
    (city) =>
      city.Description === name &&
      city.AreaDescription === area &&
      city.SettlementTypeDescription === "місто"
  );
  if (!match) throw new Error(`No Nova Poshta city for ${name}`);
  return match.Ref;
};

const warehouses = async (ref) => {
  const all = [];
  for (let page = 1; ; page++) {
    const { data } = await call("Address", "getWarehouses", {
      CityRef: ref,
      Limit: "500",
      Page: String(page)
    });
    all.push(...data);
    if (data.length < 500) return all;
  }
};

const isOpen = (warehouse) =>
  warehouse.WarehouseStatus === "Working" && warehouse.DenyToSelect !== "1";

// Drop-off points only accept parcels and residents-only postomats serve one building, so neither counts.
const countWarehouses = (list) => {
  const open = list.filter(isOpen);
  const branches = open.filter(
    ({ CategoryOfWarehouse }) => CategoryOfWarehouse === "Branch"
  );
  return {
    branches: branches.length,
    cargoBranches: branches.filter(
      ({ TypeOfWarehouse }) => TypeOfWarehouse === CARGO_TYPE
    ).length,
    postomats: open.filter(
      ({ CategoryOfWarehouse, PostMachineType }) =>
        CategoryOfWarehouse === "Postomat" &&
        PostMachineType !== "ForResidentsOfEntrance"
    ).length
  };
};

const formatDate = (date) =>
  [date.getDate(), date.getMonth() + 1, date.getFullYear()]
    .map((part) => String(part).padStart(2, "0"))
    .join(".");

// Terms are the longest over next week's weekdays, so a weekend never stretches them.
const nextWeekdays = (from) => {
  const monday = new Date(from);
  monday.setHours(12, 0, 0, 0);
  monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7));
  return [0, 1, 2, 3, 4].map((offset) => {
    const date = new Date(monday);
    date.setDate(monday.getDate() + offset);
    return date;
  });
};

const daysFor = async (sender, recipient, serviceType, sendDate) => {
  const { data } = await call("InternetDocument", "getDocumentDeliveryDate", {
    CitySender: sender,
    CityRecipient: recipient,
    ServiceType: serviceType,
    DateTime: formatDate(sendDate)
  });
  const delivered = new Date(data[0].DeliveryDate.date.slice(0, 10));
  const sent = new Date(sendDate.toISOString().slice(0, 10));
  return Math.round((delivered - sent) / 86_400_000);
};

const deliveryDays = async (sender, recipient, serviceType, sendDates) => {
  let longest = 0;
  for (const date of sendDates)
    longest = Math.max(
      longest,
      await daysFor(sender, recipient, serviceType, date)
    );
  return longest;
};

const price = async (sender, recipient, serviceType, { weight, cost }) => {
  const { data } = await call("InternetDocument", "getDocumentPrice", {
    CitySender: sender,
    CityRecipient: recipient,
    ServiceType: serviceType,
    Weight: String(weight),
    Cost: String(cost),
    CargoType: "Parcel",
    SeatsAmount: "1"
  });
  return data[0].Cost;
};

const recordedAt = new Date();
const sendDates = nextWeekdays(recordedAt);
const senderRef = await cityRef(SENDER);
const cities = {};
for (const city of CITIES) {
  const ref = city === SENDER ? senderRef : await cityRef(city);
  const prices = {};
  for (const [section, parcel] of Object.entries(PARCELS)) {
    prices[section] = {
      branch: await price(senderRef, ref, "WarehouseWarehouse", parcel),
      courier: await price(senderRef, ref, "WarehouseDoors", parcel)
    };
  }
  cities[city.slug] = {
    ref,
    days: {
      branch: await deliveryDays(
        senderRef,
        ref,
        "WarehouseWarehouse",
        sendDates
      ),
      courier: await deliveryDays(senderRef, ref, "WarehouseDoors", sendDates)
    },
    prices,
    ...countWarehouses(await warehouses(ref))
  };
  console.log(city.slug, JSON.stringify(cities[city.slug]));
}
// NP quotes Kyiv parcels for the day they are sent; the shop's Kyiv orders arrive the next day.
cities[SENDER.slug].days = { branch: 1, courier: 1 };

await writeFile(
  OUTPUT,
  `${JSON.stringify(
    {
      recordedAt: recordedAt.toISOString().slice(0, 10),
      sender: SENDER.slug,
      parcels: PARCELS,
      cities
    },
    null,
    2
  )}\n`
);
console.log(`Wrote ${OUTPUT.pathname}`);
