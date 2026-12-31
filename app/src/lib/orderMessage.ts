import type { DeliveryType } from "@/lib/delivery";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } from "@/utils/helpers/stock";

import orderUk from "../../messages/order-uk.json";

type PromoPricing = Readonly<{
  status: "cost" | "fallback" | "regular";
  packingKop: number;
}>;

export type SalePricing = Readonly<{
  exact: boolean;
  unitKop: number;
  baseKop: number;
}>;

export type StoredOrderItem = {
  id?: number | null;
  compositeId?: string | null;
  odId?: number | null;
  name: string;
  price: number;
  discount: number;
  quantity: number;
  promoPricing?: PromoPricing;
  salePricing?: SalePricing;
};

export type DisplayedLine = Readonly<
  Required<Omit<StoredOrderItem, "promoPricing" | "salePricing">> & {
    salePricing?: SalePricing;
    position: number;
    titleLine: number;
    promoPricing?: PromoPricing;
  }
>;

export type OrderPostSnapshot = Readonly<{
  version: 1 | 2 | 3;
  part: number;
  total: number;
  lines: readonly DisplayedLine[];
  summary: Readonly<{
    startLine: number;
    totalsLine: number;
    packingKop?: number;
  }> | null;
}>;

export type RenderedOrderPost = Readonly<{
  text: string;
  snapshot?: OrderPostSnapshot;
}>;

export type OrderMessageInput = {
  confirmed?: boolean;
  pendingPacking?: boolean;
  orderId?: string;
  firstName: string;
  lastName: string;
  city: string;
  phone: string;
  warehouse?: string | null;
  deliveryType?: DeliveryType | null;
  street?: string | null;
  house?: string | null;
  apartment?: string | null;
  items: StoredOrderItem[];
  promocode?: string | null;
  promocodeDiscount?: number | null;
  adminUrl?: string;
  createdAt?: string;
};

const generateNumberEmoji = (number: number) => {
  const numberMap: any = {
    0: "\u0030\uFE0F\u20E3",
    1: "\u0031\uFE0F\u20E3",
    2: "\u0032\uFE0F\u20E3",
    3: "\u0033\uFE0F\u20E3",
    4: "\u0034\uFE0F\u20E3",
    5: "\u0035\uFE0F\u20E3",
    6: "\u0036\uFE0F\u20E3",
    7: "\u0037\uFE0F\u20E3",
    8: "\u0038\uFE0F\u20E3",
    9: "\u0039\uFE0F\u20E3"
  };

  const digits = String(number).split("");
  return digits.map((digit) => numberMap[digit]).join("");
};

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;"
};

export const escapeMessageText = (value: string | number) =>
  String(value).replace(/[&<>]/g, (char) => HTML_ESCAPES[char]);

const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

const HEADER_RESERVE = 120;
const ADMIN_LINK_LABEL = "Відкрити в адмінці";
const ORDER_DATE_LABEL = "📅 Замовлення від";

const kyivDate = (value?: string) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Kyiv",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).formatToParts(date);
  const part = (type: string) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("day")}.${part("month")}.${part("year")}`;
};

const formatAmount = (amount: number) =>
  Number.isInteger(amount) ? String(amount) : amount.toFixed(2);

const costLineKop = (price: number, quantity: number) =>
  Math.round(price * 100) * quantity;

const validPromoPricing = (value: unknown): value is PromoPricing => {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2)
    return false;
  const { status, packingKop } = value as PromoPricing;
  return status === "cost"
    ? Number.isSafeInteger(packingKop) && packingKop >= 0
    : (status === "fallback" || status === "regular") && packingKop === 0;
};

type AmountLine = Pick<StoredOrderItem, "price" | "discount" | "quantity"> & {
  promoPricing?: unknown;
  salePricing?: unknown;
};

const validSalePricing = (value: unknown): value is SalePricing => {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 3)
    return false;
  const { exact, unitKop, baseKop } = value as SalePricing;
  return (
    typeof exact === "boolean" &&
    Number.isSafeInteger(unitKop) &&
    unitKop >= 0 &&
    Number.isSafeInteger(baseKop) &&
    baseKop >= 0
  );
};

const saleLineKop = ({ exact, unitKop }: SalePricing, quantity: number) =>
  exact ? unitKop * quantity : Math.floor((unitKop / 100) * quantity) * 100;

export const readOrderSummary = (items: AmountLine[]) => {
  const priced = items.some((item) => item.salePricing !== undefined);
  const costMode = items.some((item) => item.promoPricing !== undefined);
  let packingKop = 0;
  let gross = 0;
  let net = 0;
  for (const {
    price,
    discount,
    quantity,
    promoPricing,
    salePricing
  } of items) {
    const promo = validPromoPricing(promoPricing) ? promoPricing : undefined;
    if (costMode && !promo) return null;
    if (priced) {
      if (!validSalePricing(salePricing)) return null;
      if (
        promo?.status === "cost" &&
        (!salePricing.exact ||
          salePricing.unitKop / 100 !== price ||
          discount !== 0)
      )
        return null;
      if (quantity > 0 && promo?.packingKop) {
        if (packingKop && packingKop !== promo.packingKop) return null;
        packingKop = promo.packingKop;
      }
      gross += Math.floor((salePricing.baseKop / 100) * quantity) * 100;
      net += saleLineKop(salePricing, quantity);
    } else if (promo?.status === "cost") {
      const unit = Math.round(price * 100);
      if (
        discount !== 0 ||
        !Number.isSafeInteger(unit) ||
        unit <= 0 ||
        unit / 100 !== price
      )
        return null;
      if (quantity > 0 && promo.packingKop) {
        if (packingKop && packingKop !== promo.packingKop) return null;
        packingKop = promo.packingKop;
      }
      const total = costLineKop(price, quantity);
      gross += total;
      net += total;
    } else {
      gross += Math.floor(price * quantity) * 100;
      net +=
        Math.floor(calculeteAmountWithDiscount(price, discount) * quantity) *
        100;
    }
  }
  gross += packingKop;
  net += packingKop;
  if (
    (costMode || priced) &&
    (!Number.isSafeInteger(gross) || !Number.isSafeInteger(net))
  )
    return null;
  return {
    costMode,
    priced,
    packingKop,
    amounts: { amount: gross / 100, amountWithDiscount: net / 100 }
  };
};

export const calculateOrderAmounts = (items: StoredOrderItem[]) => {
  const summary = readOrderSummary(items);
  if (!summary) throw new Error("Invalid order pricing");
  return summary.amounts;
};

export const TELEGRAM_MESSAGE_LIMIT = 4096;

// Telegram counts the text a reader sees, without the markup.
const visibleLength = (html: string) =>
  html.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot);/g, " ").length;

const hasIdentifier = (item: StoredOrderItem) =>
  Boolean(item.compositeId) || item.odId != null || item.id != null;

const MAX_COMPOSITE_ID_LENGTH = 200;

const validIdentifier = (value?: number | null) =>
  value == null ||
  (Number.isInteger(value) && value > 0 && value <= 2147483647);

const validItem = (item: StoredOrderItem) =>
  item.name.trim() !== "" &&
  Number.isSafeInteger(item.quantity) &&
  item.quantity > 0 &&
  item.quantity <= MAX_ITEM_QUANTITY &&
  Number.isFinite(item.price) &&
  item.price >= 0 &&
  item.price <= Number.MAX_SAFE_INTEGER &&
  (item.discount == null || (item.discount >= 0 && item.discount <= 100));

const validDisplayedItem = (item: StoredOrderItem) =>
  hasIdentifier(item) &&
  validIdentifier(item.id) &&
  // The catalogue allows an odId of 0, which identifies nothing without the composite ID.
  (validIdentifier(item.odId) ||
    (item.odId === 0 && Boolean(item.compositeId))) &&
  (item.compositeId == null ||
    (typeof item.compositeId === "string" &&
      item.compositeId.length <= MAX_COMPOSITE_ID_LENGTH &&
      item.compositeId.trim() !== "")) &&
  item.name.length <= TELEGRAM_MESSAGE_LIMIT &&
  Number.isFinite(item.discount);

const deliveryLines = (input: OrderMessageInput) => {
  if (input.deliveryType !== "courier") {
    return `🏢 <b>Відділення:</b> ${escapeMessageText(input.warehouse ?? "")}`;
  }
  const address = [
    input.street,
    `буд. ${input.house ?? ""}`,
    input.apartment && `кв. ${input.apartment}`
  ]
    .filter(Boolean)
    .join(", ");
  return `🚚 <b>Доставка:</b> кур'єр Нової пошти
    🏠 <b>Адреса:</b> ${escapeMessageText(address)}`;
};

export const buildOrderPosts = (
  input: OrderMessageInput
): RenderedOrderPost[] => {
  if (
    input.items.length === 0 ||
    input.items.length > MAX_ORDER_ITEMS ||
    !input.items.every(validItem)
  ) {
    throw new Error("Invalid order items");
  }
  const identified = input.items.some(hasIdentifier);
  const pricing = readOrderSummary(input.items);
  if (!pricing) throw new Error("Invalid order pricing");
  const { priced, costMode, packingKop, amounts } = pricing;
  if ((costMode || priced) && !identified)
    throw new Error("Invalid cost order items");
  if (identified && !input.items.every(validDisplayedItem)) {
    throw new Error("Invalid displayed order items");
  }
  const { amount, amountWithDiscount } = amounts;
  if (
    !costMode &&
    !priced &&
    identified &&
    ![amount, amountWithDiscount].every(Number.isSafeInteger)
  ) {
    throw new Error("Invalid displayed order amounts");
  }
  const blocks = input.items.map((product, index) => {
    const nubmerProduct = generateNumberEmoji(index + 1);
    const detail = product.salePricing
      ? `<b>${orderUk.discount}:</b> ${product.discount}% · <b>${orderUk.lineTotal}:</b> ${formatAmount(saleLineKop(product.salePricing, product.quantity) / 100)} ${orderUk.currency}`
      : product.promoPricing?.status === "cost"
        ? `<b>${orderUk.lineTotal}:</b> ${formatAmount(costLineKop(product.price, product.quantity) / 100)} ${orderUk.currency}`
        : `<b>${orderUk.discount}:</b> ${product.discount || 0}%`;
    const text = `----------------------
            ${nubmerProduct} <b>Назва:</b> ${escapeMessageText(product.name)}
                 <b>Кількість:</b> ${product.quantity}
                 <b>${orderUk.price}:</b>  ${product.salePricing ? formatAmount(product.salePricing.unitKop / 100) + " " : product.price}${orderUk.currency}
                 ${detail}
                ----------------------`;
    return { text, product, position: index + 1 };
  });
  const joinBlocks = (group: typeof blocks) =>
    group.map(({ text }) => text).join(" ");

  const orderNumber = (partMark: string) => {
    const parts = [
      input.orderId ? `№ ${escapeMessageText(input.orderId)}` : "",
      partMark
    ].filter(Boolean);
    return parts.length ? `    ${parts.join(" ")}\n` : "";
  };
  const partMark = (part: number, total: number) =>
    total > 1 ? escapeMessageText(`(${part}/${total})`) : "";

  const createdDate = kyivDate(input.createdAt);
  const dateLine = createdDate
    ? `    ${ORDER_DATE_LABEL} ${createdDate}\n`
    : "";
  const adminLink = input.adminUrl
    ? `<a href="${escapeAttribute(input.adminUrl)}">${ADMIN_LINK_LABEL}</a>`
    : "";

  const status = input.confirmed
    ? `👌 ${orderUk.confirmed} · ${orderUk.noCall}`
    : `🔄 ${orderUk.processing}`;
  const header = input.pendingPacking
    ? `${status} · ${orderUk.packingAction}`
    : status;
  const head = (part: number, total: number) => `${header}
${orderNumber(partMark(part, total))}${dateLine}    🔔 <b>Нове замовлення</b>

    👤 <b>Ім'я:</b> ${escapeMessageText(input.firstName)} ${escapeMessageText(input.lastName)}
    🏙️ <b>Місто:</b> ${escapeMessageText(input.city)}
    📞 <b>Телефон:</b> ${escapeMessageText(input.phone)}
    ${deliveryLines(input)}
    ----------------------
    🛒 <b>Замовлення:</b>
        `;
  const continuation = (part: number, total: number) => `
${orderNumber(partMark(part, total))}    🛒 <b>Замовлення:</b>
        `;
  const promoDetails = priced
    ? `\n      📦 <b>${input.pendingPacking ? orderUk.pendingPacking : orderUk.packing}:</b> ${formatAmount(packingKop / 100)} ${orderUk.currency}`
    : costMode
      ? ` (${orderUk.costMode})\n      📦 <b>${input.pendingPacking ? orderUk.pendingPacking : orderUk.packing}:</b> ${formatAmount(packingKop / 100)} ${orderUk.currency}`
      : `\n      <b>${orderUk.promoDiscount}:</b> ${input.promocodeDiscount || 0}%`;
  const summary = `      ----------------------
      <b>${orderUk.promo}:</b> ${input.promocode ? escapeMessageText(input.promocode) : orderUk.noPromo}${promoDetails}
      💵 <b>${orderUk.gross}:</b> ${formatAmount(amount)} ${orderUk.currency}
      💵 <b>${input.pendingPacking ? orderUk.reservedGoods : costMode || priced ? orderUk.payable : orderUk.discountedTotal}:</b> ${formatAmount(amountWithDiscount)} ${orderUk.currency}${adminLink ? `\n${adminLink}` : "\n    "}`;
  const tail = `\n${summary}`;

  const headerExtra = HEADER_RESERVE - header.length;
  const lineCount = (value: string) => value.split("\n").length;
  const render = (
    prefix: string,
    group: typeof blocks,
    part: number,
    total: number,
    footer: string
  ) => {
    const text = prefix + joinBlocks(group) + footer;
    if (
      (identified ? text.length : visibleLength(text)) > TELEGRAM_MESSAGE_LIMIT
    ) {
      throw new Error("Invalid order post length");
    }
    if (!identified) return { text };
    let titleLine = lineCount(prefix);
    const lines = group.map(({ text: block, product, position }) => {
      const { id, compositeId, odId, name, quantity, price, discount } =
        product;
      const line = Object.freeze({
        position,
        titleLine,
        id: id ?? null,
        compositeId: compositeId || null,
        odId: odId ?? null,
        name,
        quantity,
        price,
        discount,
        ...(product.salePricing && {
          salePricing: Object.freeze({ ...product.salePricing })
        }),
        ...(product.promoPricing && {
          promoPricing: Object.freeze({ ...product.promoPricing })
        })
      });
      titleLine += lineCount(block) - 1;
      return line;
    });
    const snapshot = Object.freeze({
      version: priced ? (3 as const) : costMode ? (2 as const) : (1 as const),
      part,
      total,
      lines: Object.freeze(lines),
      summary: footer
        ? Object.freeze({
            startLine: lineCount(text) - lineCount(summary) + 1,
            totalsLine: lineCount(text) - 3,
            ...((costMode || priced) && { packingKop })
          })
        : null
    });
    return Object.freeze({ text, snapshot });
  };
  const first = head(1, 1);
  if (
    first.length + joinBlocks(blocks).length + tail.length + headerExtra <=
    TELEGRAM_MESSAGE_LIMIT
  ) {
    return [render(first, blocks, 1, 1, tail)];
  }

  const lead = (index: number, part: number, total: number) =>
    index === 0 ? head(part, total) : continuation(part, total);
  const leadSize = (index: number) =>
    lead(index, 99, 99).length + (index === 0 ? headerExtra : 0);
  const groups: (typeof blocks)[] = [[]];
  for (const block of blocks) {
    const group = groups[groups.length - 1];
    const size =
      leadSize(groups.length - 1) + joinBlocks([...group, block]).length;
    const mayStartPart = group.length > 0 || groups.length === 1;
    if (mayStartPart && size > TELEGRAM_MESSAGE_LIMIT) groups.push([block]);
    else group.push(block);
  }
  const lastIndex = groups.length - 1;
  const summaryAlone =
    leadSize(lastIndex) + joinBlocks(groups[lastIndex]).length + tail.length >
    TELEGRAM_MESSAGE_LIMIT;
  const total = groups.length + (summaryAlone ? 1 : 0);

  const messages = groups.map((group, index) => {
    const isLast = index === lastIndex && !summaryAlone;
    return render(
      lead(index, index + 1, total),
      group,
      index + 1,
      total,
      isLast ? tail : ""
    );
  });
  if (summaryAlone) {
    messages.push(
      render(
        `\n${orderNumber(partMark(total, total))}`,
        [],
        total,
        total,
        summary
      )
    );
  }
  return messages;
};

export const buildOrderMessages = (input: OrderMessageInput) =>
  buildOrderPosts(input).map(({ text }) => text);
