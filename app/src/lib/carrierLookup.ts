export const CARRIER_METHODS: readonly string[] = [
  "searchSettlements",
  "getWarehouses"
];
export const LOOKUP_TEXT_LIMIT = 100;

export const LOOKUP_CACHE =
  "public, s-maxage=3600, stale-while-revalidate=86400";
export const TYPES_CACHE =
  "public, s-maxage=86400, stale-while-revalidate=604800";

const DEFAULT_METHOD = "searchSettlements";
const PAGE = /^[1-9]\d?$/;
const LAST_PAGE = 50;

type Language = "uk" | "ru";

type AddressLookup = {
  method: string;
  language: Language;
  cityName: string;
  findByString: string;
  settlementRef: string;
  typeOfWarehouseRef: string;
  warehouseRef: string;
  page: number;
};

type TypesLookup = { method: "getWarehouseTypes"; language: Language };

export type CarrierLookup = AddressLookup | TypesLookup;

const languageOf = (params: URLSearchParams): Language =>
  params.get("location") === "ru" ? "ru" : "uk";

export const parseCarrierLookup = (
  params: URLSearchParams
): { ok: true; request: AddressLookup } | { ok: false } => {
  const method = params.get("method") ?? DEFAULT_METHOD;
  const page = params.get("page") ?? "1";
  const texts = {
    cityName: params.get("cityName") ?? "",
    findByString: params.get("findByString") ?? "",
    settlementRef: params.get("settlementRef") ?? "",
    typeOfWarehouseRef: params.get("typeOfWarehouseRef") ?? "",
    warehouseRef: params.get("warehouseRef") ?? ""
  };
  if (
    !CARRIER_METHODS.includes(method) ||
    !PAGE.test(page) ||
    Number(page) > LAST_PAGE ||
    Object.values(texts).some((text) => text.length > LOOKUP_TEXT_LIMIT)
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    request: {
      method,
      language: languageOf(params),
      ...texts,
      page: Number(page)
    }
  };
};

export const parseWarehouseTypes = (params: URLSearchParams): TypesLookup => ({
  method: "getWarehouseTypes",
  language: languageOf(params)
});

export const carrierBody = (
  request: CarrierLookup,
  apiKey: string | undefined
) => ({
  apiKey,
  modelName: "Address",
  calledMethod: request.method,
  methodProperties:
    "page" in request
      ? {
          FindByString: request.findByString,
          SettlementRef: request.settlementRef,
          TypeOfWarehouseRef: request.typeOfWarehouseRef,
          CityName: request.cityName,
          Limit: "15",
          Page: String(request.page),
          Language: request.language,
          ...(request.warehouseRef && { Ref: request.warehouseRef })
        }
      : { Language: request.language }
});

const decoded = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const locationFromHeaders = (headers: Headers) => {
  const city = headers.get("x-vercel-ip-city");
  if (!city) return null;
  return {
    city: decoded(city),
    region: headers.get("x-vercel-ip-country-region") ?? "",
    country: headers.get("x-vercel-ip-country") ?? ""
  };
};
