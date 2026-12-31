import { readOrderSummary, type SalePricing } from "@/lib/orderMessage";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { parseOdId } from "@/utils/seo/productRoute";

export type OrderReceiptItem = {
  item_id: string;
  item_name: string;
  item_category?: string;
  price: number;
  quantity: number;
};

export type OrderReceipt = {
  transaction_id: string;
  currency: "UAH";
  value: number;
  packing?: number;
  items: OrderReceiptItem[];
};

type ReceiptLine = OrderReceiptItem & {
  discount: number;
  promoPricing?: unknown;
  salePricing?: SalePricing;
};

const nonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const toNumber = (value: unknown) =>
  typeof value === "number"
    ? value
    : typeof value === "string" && value.trim() !== ""
      ? Number(value)
      : NaN;

const itemIdOf = (item: Record<string, unknown>) => {
  if (nonEmptyString(item.compositeId)) return item.compositeId;
  const digits = typeof item.odId === "number" ? String(item.odId) : item.odId;
  if (typeof digits !== "string" || !/^\d+$/.test(digits)) return null;
  const odId = parseOdId(digits);
  return odId === undefined ? null : String(odId);
};

const readLine = (item: unknown): ReceiptLine | null => {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const line = item as Record<string, unknown>;
  const itemId = itemIdOf(line);
  const listPrice = toNumber(line.price);
  const discount =
    line.discount === undefined || line.discount === null
      ? 0
      : toNumber(line.discount);
  const quantity = toNumber(line.quantity);
  if (
    itemId === null ||
    !nonEmptyString(line.name) ||
    !Number.isFinite(listPrice) ||
    listPrice < 0 ||
    !Number.isFinite(discount) ||
    discount < 0 ||
    discount > 100 ||
    !Number.isInteger(quantity) ||
    quantity <= 0
  ) {
    return null;
  }
  return {
    item_id: itemId,
    item_name: line.name,
    ...(nonEmptyString(line.category) && { item_category: line.category }),
    price: listPrice,
    quantity,
    discount,
    salePricing: line.salePricing as SalePricing | undefined,
    promoPricing: line.promoPricing
  };
};

const parseOrder = (order: unknown): unknown => {
  if (typeof order !== "string") return order;
  try {
    return JSON.parse(order);
  } catch {
    return null;
  }
};

export const buildOrderReceipt = (
  orderId: unknown,
  storedOrder: unknown,
  originalItems?: unknown
): OrderReceipt | null => {
  const transactionId =
    typeof orderId === "number" && Number.isFinite(orderId)
      ? String(orderId)
      : nonEmptyString(orderId)
        ? orderId
        : null;
  const original = parseOrder(originalItems);
  const parsed =
    Array.isArray(original) && original.length
      ? original.filter((item) => item?.added !== true)
      : parseOrder(storedOrder);
  if (transactionId === null || !Array.isArray(parsed) || !parsed.length) {
    return null;
  }
  const lines = parsed.map(readLine);
  if (lines.some((line) => line === null)) return null;
  const valid = lines as ReceiptLine[];
  const summary = readOrderSummary(valid);
  if (!summary || !Number.isFinite(summary.amounts.amountWithDiscount))
    return null;
  const { amounts, packingKop } = summary;
  return {
    transaction_id: transactionId,
    currency: "UAH",
    value: amounts.amountWithDiscount,
    ...(packingKop > 0 && { packing: packingKop / 100 }),
    items: valid.map(
      ({
        item_id,
        item_name,
        item_category,
        price,
        discount,
        quantity,
        salePricing
      }) => ({
        item_id,
        item_name,
        ...(item_category !== undefined && { item_category }),
        price: salePricing
          ? salePricing.unitKop / 100
          : calculeteAmountWithDiscount(price, discount),
        quantity
      })
    )
  };
};
