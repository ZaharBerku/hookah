import { type NextRequest, NextResponse } from "next/server";

import { DELIVERY_TYPES, type DeliveryType } from "@/lib/delivery";
import {
  SENDER_CITY_REF,
  SERVICE_TYPES,
  cacheSeconds,
  carrierEndpoint,
  dispatchDates,
  isCityRef,
  readDeliveryDate,
  toRange
} from "@/lib/deliveryEstimate";
import { env } from "@/utils/config";

const CARRIER_TIMEOUT_MS = 6000;

const isDeliveryType = (value: string | null): value is DeliveryType =>
  DELIVERY_TYPES.includes(value as DeliveryType);

const askCarrier = async (
  cityRef: string,
  type: DeliveryType,
  dispatchDate: string
) => {
  const response = await fetch(carrierEndpoint(env.NOVA_API), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      apiKey: env.NOVA_API_KEY,
      modelName: "InternetDocument",
      calledMethod: "getDocumentDeliveryDate",
      methodProperties: {
        DateTime: dispatchDate,
        ServiceType: SERVICE_TYPES[type],
        CitySender: SENDER_CITY_REF,
        CityRecipient: cityRef
      }
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(CARRIER_TIMEOUT_MS)
  });
  return response.ok ? readDeliveryDate(await response.json()) : null;
};

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const cityRef = searchParams.get("cityRef");
  const type = searchParams.get("type");
  if (!isCityRef(cityRef) || !isDeliveryType(type)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const now = new Date();
  const range = await Promise.all(
    dispatchDates(now).map((date) => askCarrier(cityRef, type, date))
  )
    .then(toRange)
    .catch((error) => {
      console.error("Delivery date request failed:", error);
      return null;
    });
  if (!range) {
    return NextResponse.json(
      { error: "Delivery date is unavailable" },
      { status: 502 }
    );
  }
  return NextResponse.json(range, {
    headers: {
      "Cache-Control": `public, max-age=0, s-maxage=${cacheSeconds(now)}`
    }
  });
}
