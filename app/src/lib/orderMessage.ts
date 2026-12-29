import type { DeliveryType } from "@/lib/delivery";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } from "@/utils/helpers/stock";

import orderUk from "../../messages/order-uk.json";

export type StoredOrderItem = {
  id?: number | null;
  compositeId?: string | null;
  odId?: number | null;
  name: string;
  price: number;
  discount: number;
  quantity: number;
};

export type DisplayedLine = Readonly<
  Required<StoredOrderItem> & { position: number; titleLine: number }
>;

export type OrderPostSnapshot = Readonly<{
  version: 1;
  part: number;
  total: number;
  lines: readonly DisplayedLine[];
  summary: Readonly<{ startLine: number; totalsLine: number }> | null;
}>;

export type RenderedOrderPost = Readonly<{
  text: string;
  snapshot?: OrderPostSnapshot;
}>;

export type OrderMessageInput = {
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

const STATUS_HEADER = `🔄 ${orderUk.processing}`;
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

export const calculateOrderAmounts = (items: StoredOrderItem[]) =>
  items.reduce(
    (total, { price, discount, quantity }) => ({
      amount: total.amount + Math.floor(price * quantity),
      amountWithDiscount:
        total.amountWithDiscount +
        Math.floor(calculeteAmountWithDiscount(price, discount) * quantity)
    }),
    { amount: 0, amountWithDiscount: 0 }
  );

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
  if (identified && !input.items.every(validDisplayedItem)) {
    throw new Error("Invalid displayed order items");
  }
  const { amount, amountWithDiscount } = calculateOrderAmounts(input.items);
  if (identified && ![amount, amountWithDiscount].every(Number.isSafeInteger)) {
    throw new Error("Invalid displayed order amounts");
  }
  const blocks = input.items.map((product, index) => {
    const nubmerProduct = generateNumberEmoji(index + 1);
    const text = `----------------------
            ${nubmerProduct} <b>Назва:</b> ${escapeMessageText(product.name)}
                 <b>Кількість:</b> ${product.quantity}
                 <b>Ціна:</b>  ${product.price}грн
                 <b>Знижка:</b> ${product.discount || 0}%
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

  const head = (part: number, total: number) => `${STATUS_HEADER}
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
  const summary = `      ----------------------
      <b>Промокод:</b> ${input.promocode ? escapeMessageText(input.promocode) : "Відсутній"}
      <b>Знижка промокода:</b> ${input.promocodeDiscount || 0}%
      💵 <b>Загальна сума:</b> ${amount} грн
      💵 <b>Загальна сума зі знижкою:</b> ${amountWithDiscount} грн${adminLink ? `\n${adminLink}` : "\n    "}`;
  const tail = `\n${summary}`;

  const headerExtra = HEADER_RESERVE - STATUS_HEADER.length;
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
        discount
      });
      titleLine += lineCount(block) - 1;
      return line;
    });
    const snapshot = Object.freeze({
      version: 1 as const,
      part,
      total,
      lines: Object.freeze(lines),
      summary: footer
        ? Object.freeze({
            startLine: lineCount(text) - lineCount(summary) + 1,
            totalsLine: lineCount(text) - 3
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
