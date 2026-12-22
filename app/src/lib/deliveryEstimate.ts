import type { DeliveryType } from "@/lib/delivery";

export type DeliveryRange = { from: string; to: string };

export const SENDER_CITY_REF = "8d5a980d-391c-11dd-90d9-001a92567626";

const CARRIER_API = "https://api.novaposhta.ua/v2.0/json/";

export const carrierEndpoint = (configured: string | undefined): string => {
  const url = configured?.trim();
  if (!url) return CARRIER_API;
  return url.endsWith("/") ? url : `${url}/`;
};

export const SERVICE_TYPES: Record<DeliveryType, string> = {
  warehouse: "WarehouseWarehouse",
  courier: "WarehouseDoors"
};

const CITY_REF =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CALENDAR_DAY = /^(\d{4}-\d{2}-\d{2})(?:[ T]|$)/;
const MAX_CACHE_SECONDS = 3600;
const DAY_SECONDS = 86400;

let kyivClock: Intl.DateTimeFormat | undefined;

const kyivParts = (now: Date) => {
  kyivClock ??= new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  const parts: Record<string, number> = {};
  for (const { type, value } of kyivClock.formatToParts(now)) {
    if (type !== "literal") parts[type] = Number(value);
  }
  return parts;
};

const pad = (value: number) => String(value).padStart(2, "0");

export const isCityRef = (value: unknown): value is string =>
  typeof value === "string" && CITY_REF.test(value);

export const isCalendarDay = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
};

export const dispatchDates = (now: Date): [string, string] => {
  const { year, month, day } = kyivParts(now);
  const after = (days: number) => {
    const date = new Date(Date.UTC(year, month - 1, day + days));
    return `${pad(date.getUTCDate())}.${pad(date.getUTCMonth() + 1)}.${date.getUTCFullYear()}`;
  };
  return [after(1), after(2)];
};

export const readDeliveryDate = (payload: unknown): string | null => {
  const answer = payload as {
    success?: unknown;
    data?: { DeliveryDate?: { date?: unknown } }[];
  } | null;
  if (typeof answer !== "object" || answer?.success !== true) return null;
  const date = Array.isArray(answer.data)
    ? answer.data[0]?.DeliveryDate?.date
    : undefined;
  const day = typeof date === "string" ? CALENDAR_DAY.exec(date)?.[1] : null;
  return isCalendarDay(day) ? day : null;
};

export const toRange = (dates: (string | null)[]): DeliveryRange | null => {
  const known = dates.filter((date): date is string => date !== null);
  if (!known.length || known.length !== dates.length) return null;
  const sorted = [...known].sort();
  return { from: sorted[0], to: sorted[sorted.length - 1] };
};

export const cacheSeconds = (now: Date): number => {
  const { hour, minute, second } = kyivParts(now);
  const left =
    DAY_SECONDS -
    (hour * 3600 + minute * 60 + second) -
    now.getMilliseconds() / 1000;
  return Math.max(1, Math.min(MAX_CACHE_SECONDS, Math.floor(left)));
};

export const cacheControl = (startedAt: Date, now: Date): string => {
  const started = kyivParts(startedAt);
  const current = kyivParts(now);
  return started.day === current.day && started.month === current.month
    ? `public, max-age=0, s-maxage=${cacheSeconds(now)}`
    : "no-store";
};

export const formatRange = (range: DeliveryRange, locale: string): string => {
  const format = new Intl.DateTimeFormat(locale === "ru" ? "ru" : "uk", {
    day: "numeric",
    month: "long",
    timeZone: "UTC"
  });
  const read = (day: string) => {
    const parts = format.formatToParts(new Date(`${day}T00:00:00Z`));
    const part = (type: string) =>
      parts.find((entry) => entry.type === type)?.value ?? "";
    return { day: part("day"), month: part("month") };
  };
  const from = read(range.from);
  const to = read(range.to);
  if (range.from === range.to) return `${from.day} ${from.month}`;
  return range.from.slice(0, 7) === range.to.slice(0, 7)
    ? `${from.day}–${to.day} ${to.month}`
    : `${from.day} ${from.month} – ${to.day} ${to.month}`;
};
