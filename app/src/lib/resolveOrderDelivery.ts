import { z } from "zod";

import { createCarrierAnswer } from "@/lib/carrierAnswer";
import {
  LOOKUP_LAST_PAGE,
  LOOKUP_PAGE_SIZE,
  LOOKUP_TEXT_LIMIT,
  parseCarrierLookup
} from "@/lib/carrierLookup";
import { warehouseUnavailable } from "@/lib/customerDelivery";

const answer = createCarrierAnswer("private, no-store");
const label = z.string().trim().min(1);
const id = z.string().regex(/^[A-Za-z0-9-]{1,100}$/);
const route = z.object({ cityLabel: label.max(200) });
const branch = route.extend({
  deliveryType: z.literal("warehouse"),
  warehouseLabel: label.max(300)
});
const courier = route.extend({
  deliveryType: z.literal("courier"),
  street: label.max(200),
  house: label.max(50),
  apartment: label.max(50).optional()
});
const city = { settlementRef: id, deliveryCityRef: id };
export const deliverySource = z.object({
  profileRevision: z.number().int().nonnegative(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  delivery: branch.or(courier)
});
export const deliveryPreview = deliverySource
  .extend({
    delivery: branch
      .extend({ ...city, warehouseRef: id })
      .strict()
      .or(courier.extend(city).strict())
  })
  .strict();

export type DeliveryPreview = z.infer<typeof deliveryPreview>;
type Row = Record<string, string>;

const normalized = (value?: string) =>
  value?.trim().replace(/\s+/g, " ").normalize("NFC").toLowerCase();

// Only a complete search with no match (undefined) permits a broader search.
async function findUnique(
  lookup: Record<string, string>,
  matches: Parameters<Row[]["filter"]>[0]
) {
  const seen = new Set<string>();
  let expected: number | undefined;
  let found: Row | undefined;
  for (let page = 1; page <= LOOKUP_LAST_PAGE; page++) {
    const parsed = parseCarrierLookup(
      new URLSearchParams({ ...lookup, page: String(page) })
    );
    if (!parsed.ok) return null;
    const response = await answer(parsed.request);
    if (!response.ok) throw new Error("Carrier unavailable");
    const { data, info } = await response.json();
    const settlements = lookup.method === "searchSettlements";
    const rows: Row[] = settlements ? data?.[0]?.Addresses : data;
    if (!Array.isArray(rows)) return null;
    const count = settlements ? data?.[0]?.TotalCount : info?.totalCount;
    if (count != null) {
      const total = Number(count);
      if (
        !Number.isSafeInteger(total) ||
        total < 0 ||
        total > LOOKUP_LAST_PAGE * LOOKUP_PAGE_SIZE ||
        (expected !== undefined && total !== expected)
      )
        return null;
      expected = total;
    }
    const before = seen.size;
    for (const row of rows) {
      if (!row?.Ref) return null;
      seen.add(row.Ref);
    }
    for (const match of rows.filter(matches)) {
      if (found) return null;
      found = match;
    }
    if (expected === undefined) {
      if (rows.length < LOOKUP_PAGE_SIZE) return found;
    } else if (seen.size >= expected) {
      return seen.size === expected ? found : null;
    }
    if (before === seen.size) break;
  }
  return null;
}

async function findWarehouse(settlement: Row, warehouseLabel: string) {
  const target = normalized(warehouseLabel);
  const number = warehouseLabel.match(/№\s*(\d+)/u)?.[1];
  const search = async (findByString: string, location: "uk" | "ru") => {
    const row = await findUnique(
      {
        method: "getWarehouses",
        settlementRef: settlement.Ref,
        findByString,
        location
      },
      (item) =>
        [item.Description, item.DescriptionRu].some(
          (text) => normalized(text) === target
        )
    );
    if (
      row &&
      (!row.Description ||
        row.SettlementRef !== settlement.Ref ||
        row.CityRef !== settlement.DeliveryCity ||
        (number && row.Number != null && String(row.Number) !== number) ||
        row.WarehouseStatus !== "Working" ||
        warehouseUnavailable(row))
    )
      return null;
    return row;
  };
  const text = warehouseLabel.slice(0, LOOKUP_TEXT_LIMIT);
  const uk = await search(text, "uk");
  if (uk === null) return null;
  const ru = await search(text, "ru");
  if (ru === null || (uk && ru && uk.Ref !== ru.Ref)) return null;
  return uk ?? ru ?? (number ? search(number, "uk") : null);
}

export async function resolveOrderDelivery(
  raw: unknown
): Promise<DeliveryPreview | null> {
  const { delivery, version, profileRevision } = deliverySource.parse(raw);
  const cityName = delivery.cityLabel
    .split(",")[0]
    .trim()
    .replace(/^(?:\S+\.\s*|[\p{Ll}-]+\s+(?=\p{Lu}))/u, "");
  if (!cityName) return null;
  const match = await findUnique(
    { method: "searchSettlements", cityName },
    (row) => normalized(row.Present) === normalized(delivery.cityLabel)
  );
  if (!match?.DeliveryCity) return null;
  const common = {
    cityLabel: match.Present,
    settlementRef: match.Ref,
    deliveryCityRef: match.DeliveryCity
  };
  if (delivery.deliveryType === "courier")
    return deliveryPreview.parse({
      version,
      profileRevision,
      delivery: { ...delivery, ...common }
    });
  const warehouse = await findWarehouse(match, delivery.warehouseLabel);
  if (!warehouse) return null;
  return deliveryPreview.parse({
    version,
    profileRevision,
    delivery: {
      ...common,
      deliveryType: "warehouse",
      warehouseRef: warehouse.Ref,
      warehouseLabel: warehouse.Description
    }
  });
}
