// Records Nova Poshta delivery facts for the city pages into src/utils/catalog/cityDelivery.json.
// Run by hand from app/: node scripts/record-city-delivery.mjs
// For a subset add --only=kyiv,lviv --output=/absolute/path/to/delivery.json
// Reads NOVA_API_KEY (or NEXT_PUBLIC_NOVA_API_KEY); the methods used also answer without a key.
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const OFFICIAL_API = "https://api.novaposhta.ua/v2.0/json/";
const API = process.env.NOVA_API || OFFICIAL_API;
const API_KEY =
  process.env.NOVA_API_KEY || process.env.NEXT_PUBLIC_NOVA_API_KEY || "";
const OUTPUT = fileURLToPath(
  new URL("../src/utils/catalog/cityDelivery.json", import.meta.url)
);
const CITIES = createRequire(import.meta.url)("./nova-cities.uk.json");
const SENDER = CITIES.find(({ slug }) => slug === "kyiv");

// A typical order of each LANDING_SECTIONS key: weight in kg and declared value in UAH.
const PARCELS = {
  hookah: { weight: 3, cost: 2000 },
  pod: { weight: 0.3, cost: 700 },
  swipe: { weight: 0.5, cost: 300 },
  bong: { weight: 1.5, cost: 1500 },
  coal: { weight: 1, cost: 300 }
};

const CARGO_TYPE = "9a68df70-0267-42a8-bb5c-37f427e36ee4";

class RecordingError extends Error {}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const call = async (modelName, calledMethod, methodProperties) => {
  for (let attempt = 1; ; attempt++) {
    await pause(attempt === 1 ? 1000 : 2000 * (attempt - 1));
    try {
      const response = await fetch(API, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: API_KEY,
          modelName,
          calledMethod,
          methodProperties
        })
      });
      const body = await response.json();
      if (response.ok && body.success === true && Array.isArray(body.data))
        return body;
    } catch {
      // Network and parsing errors may contain credentials.
    }
    if (attempt === 3)
      throw new RecordingError(`Failed to call ${calledMethod}`);
  }
};

const cityRef = async ({ slug, name, area, settlementType }) => {
  const { data } = await call("Address", "getCities", {
    FindByString: name,
    Limit: "50"
  });
  const match = data.find(
    (city) =>
      city.Description === name &&
      city.AreaDescription === area &&
      city.SettlementTypeDescription === settlementType
  );
  if (!settlementType || typeof match?.Ref !== "string" || !match.Ref.trim())
    throw new RecordingError(`No matching city for ${slug}`);
  return match.Ref;
};

const warehouses = async (ref) => {
  const points = new Map();
  let expected;
  for (let page = 1; ; page++) {
    const { data, info } = await call("Address", "getWarehouses", {
      CityRef: ref,
      Limit: "500",
      Page: String(page)
    });
    const total = Number(info?.totalCount);
    expected ??= total;
    if (
      !Number.isSafeInteger(total) ||
      total !== expected ||
      !data.length ||
      points.size + data.length > total
    )
      throw new RecordingError("Incomplete or inconsistent warehouse list");
    for (const point of data) {
      if (point?.CityRef !== ref)
        throw new RecordingError("Warehouse belongs to another city");
      if (
        typeof point.Ref !== "string" ||
        !point.Ref.trim() ||
        points.has(point.Ref)
      )
        throw new RecordingError("Invalid or repeated warehouse reference");
      points.set(point.Ref, point);
    }
    if (points.size === expected) return [...points.values()];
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
  const date = data[0]?.DeliveryDate?.date?.slice(0, 10);
  const delivered = new Date(date);
  const sent = Date.UTC(
    sendDate.getFullYear(),
    sendDate.getMonth(),
    sendDate.getDate()
  );
  const days = (delivered.getTime() - sent) / 86_400_000;
  if (
    !Number.isInteger(days) ||
    days < 0 ||
    days > 5 ||
    delivered.toISOString().slice(0, 10) !== date
  )
    throw new RecordingError("Invalid delivery date");
  return days;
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
  const quote = data[0]?.Cost;
  if (!Number.isFinite(quote) || quote <= 0)
    throw new RecordingError("Invalid delivery price");
  return quote;
};

export const mergeRecording = (previous, updates, date) => {
  const cities = { ...previous.cities };
  for (const [slug, facts] of Object.entries(updates))
    cities[slug] = { ...facts, recordedAt: date };
  return { ...previous, cities };
};

const options = (args) => {
  if (!args.length) return { cities: CITIES, output: OUTPUT };
  const only = args.find((arg) => arg.startsWith("--only="))?.slice(7);
  const output = args.find((arg) => arg.startsWith("--output="))?.slice(9);
  if (args.length !== 2 || !only || !output || !isAbsolute(output))
    throw new RecordingError("Expected --only=slug,slug --output=absolutePath");
  const slugs = only.split(",");
  const cities = CITIES.filter(({ slug }) => slugs.includes(slug));
  if (cities.length !== slugs.length)
    throw new RecordingError("Unknown or repeated city");
  return { cities, output };
};

const record = async (city, senderRef, sendDates) => {
  const ref = city === SENDER ? senderRef : await cityRef(city);
  const prices = {};
  for (const [section, parcel] of Object.entries(PARCELS)) {
    prices[section] = {
      branch: await price(senderRef, ref, "WarehouseWarehouse", parcel),
      courier: await price(senderRef, ref, "WarehouseDoors", parcel)
    };
  }
  const facts = {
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
  if (!facts.branches) throw new RecordingError(`No branches for ${city.slug}`);
  // Kyiv orders arrive the next day even when the carrier quotes same-day delivery.
  if (city === SENDER) facts.days = { branch: 1, courier: 1 };
  return facts;
};

const main = async (args) => {
  const { cities, output } = options(args);
  if (API_KEY && new URL(API).origin !== new URL(OFFICIAL_API).origin)
    throw new RecordingError("Unexpected API origin");

  let previous;
  if (args.length) {
    previous = JSON.parse(await readFile(OUTPUT, "utf8"));
    if (
      previous?.sender !== SENDER.slug ||
      !isDeepStrictEqual(previous.parcels, PARCELS)
    )
      throw new RecordingError("Incompatible sender or parcels");
    if (!previous.recordedAt || !previous.cities?.[SENDER.slug])
      throw new RecordingError("Incomplete delivery snapshot");
  }

  const now = new Date();
  const recordedAt = now.toISOString().slice(0, 10);
  const sendDates = nextWeekdays(now);
  const senderRef = await cityRef(SENDER);
  const updates = {};
  for (const city of cities)
    updates[city.slug] = await record(city, senderRef, sendDates);

  const document = previous
    ? mergeRecording(previous, updates, recordedAt)
    : { recordedAt, sender: SENDER.slug, parcels: PARCELS, cities: updates };
  const temporary = `${output}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, {
      flag: "wx"
    });
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
};

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof RecordingError
        ? error.message
        : "Delivery recording failed"
    );
    process.exitCode = 1;
  }
}
