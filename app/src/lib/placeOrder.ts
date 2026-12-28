import {
  CREATE_ORDER_MUTATION,
  GET_ORDER_BY_KEY_QUERY,
  GET_ORDER_PRODUCTS_QUERY,
  GET_UNNOTIFIED_ORDERS_QUERY
} from "@/query/order";
import type { DocumentNode } from "graphql";
import { createHash } from "node:crypto";
import { z } from "zod";

import { ADDRESS_LIMITS } from "@/lib/delivery";
import {
  buildOrderPosts,
  type RenderedOrderPost,
  type StoredOrderItem
} from "@/lib/orderMessage";
import { buildOrderReceipt } from "@/lib/orderReceipt";
import { UA_PHONE_REGEX } from "@/lib/phone";
import type { RateLimitResult } from "@/lib/rateLimit";
import type {
  NotificationClaim,
  StrapiGraphqlError,
  StrapiGraphqlResponse
} from "@/lib/strapi";
import type { SentPost } from "@/lib/telegram";
import {
  getAvailableQuantity,
  MAX_ITEM_QUANTITY,
  MAX_ORDER_ITEMS
} from "@/utils/helpers/stock";

export { MAX_ORDER_ITEMS };
const SWEEP_LIMIT = 2;
const SWEEP_CANDIDATES = 10;
// Strapi GraphQL answers with the transliterated enum name, the database keeps the label.
const CANCELLED_STATUSES = new Set(["Скасовано", "Skasovano"]);
const COMPLETED_STATUSES = new Set([
  "Виконано",
  "Vikonano",
  "Відправлено",
  "Vidpravleno"
]);
const CLAIM_UNAVAILABLE_STATUSES = new Set([403, 404, 405]);
const RESERVATION_WINDOW_MS = 2 * 60 * 1000;
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const LOOKUP_FAILED = Symbol("LOOKUP_FAILED");

const text = (max: number) =>
  z
    .string()
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1).max(max));

const optionalText = (max: number) =>
  z
    .string()
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().max(max))
    .nullish()
    .transform((value) => value || null);

const OrderBaseSchema = z.object({
  name: text(100),
  lastName: text(100),
  city: text(200),
  phone: z.string().regex(UA_PHONE_REGEX),
  locale: z.enum(["uk", "ru"]),
  idempotencyKey: z
    .string()
    .min(8)
    .max(100)
    .regex(/^[A-Za-z0-9_-]+$/),
  promocode: z.string().trim().max(100).nullish(),
  items: z
    .array(
      z.object({
        compositeId: z.string().min(1).max(200),
        quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY)
      })
    )
    .min(1)
    .max(MAX_ORDER_ITEMS)
});

const OrderRequestSchema = z.preprocess(
  (input) =>
    input &&
    typeof input === "object" &&
    (input as { deliveryType?: unknown }).deliveryType == null
      ? { ...input, deliveryType: "warehouse" }
      : input,
  z.discriminatedUnion("deliveryType", [
    OrderBaseSchema.extend({
      deliveryType: z.literal("warehouse"),
      warehouses: text(300)
    }),
    OrderBaseSchema.extend({
      deliveryType: z.literal("courier"),
      street: text(ADDRESS_LIMITS.street),
      house: text(ADDRESS_LIMITS.house),
      apartment: optionalText(ADDRESS_LIMITS.apartment)
    })
  ])
);

export type GraphqlOptions = { recovery?: boolean };

export type OrderDeps = {
  graphql: (
    query: DocumentNode,
    variables: Record<string, unknown>,
    options?: GraphqlOptions
  ) => Promise<StrapiGraphqlResponse>;
  notify: (messages: RenderedOrderPost[]) => Promise<SentPost[]>;
  claimNotification: (orderId: string) => Promise<NotificationClaim>;
  markNotified: (orderId: string, posts: SentPost[]) => Promise<void>;
  rateLimit?: () => RateLimitResult;
  attemptLimit?: () => RateLimitResult;
  canSweep?: () => boolean;
  // Keeps the sweep of older unnotified orders running after the answer is sent.
  defer?: (work: Promise<unknown>) => void;
  onOrderAccepted?: (products: AcceptedProduct[], orderId: string) => void;
  now?: () => Date;
};

export type AcceptedProduct = { compositeId: string; odId?: number };

export type PlaceOrderResult = {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
};

type UnavailableItem = {
  compositeId: string;
  name: string | null;
  available: number;
  missing?: boolean;
};

const fail = (
  status: number,
  error: string,
  extra: Record<string, unknown> = {}
): PlaceOrderResult => ({ status, body: { error, ...extra } });

const invalidOrder = (fields: string[] = []) =>
  fail(400, "INVALID_ORDER", { fields });

const getErrorDetails = (response: StrapiGraphqlResponse): any =>
  response.errors?.[0]?.extensions?.error?.details;

const isForbidden = (error: StrapiGraphqlError) =>
  error.extensions?.code === "FORBIDDEN";

const accepted = (
  notified: boolean,
  order?: { id: unknown; attributes: { order?: unknown } }
): PlaceOrderResult => {
  let receipt = null;
  if (order) {
    try {
      receipt = buildOrderReceipt(order.id, order.attributes.order);
    } catch (error) {
      console.error(`Order ${order.id}: receipt could not be built`, error);
    }
  }
  return {
    status: 200,
    body: { ok: true, notified, ...(receipt && { receipt }) }
  };
};

const rateLimited = (limit: RateLimitResult): PlaceOrderResult => ({
  ...fail(429, "RATE_LIMITED"),
  headers: { "Retry-After": String(limit.retryAfterSeconds) }
});

const orderLimited = (retryAfter: unknown): PlaceOrderResult => {
  const retryAfterSeconds = Math.max(1, Math.ceil(Number(retryAfter)) || 3600);
  return {
    ...fail(429, "ORDER_LIMIT", { retryAfterSeconds }),
    headers: { "Retry-After": String(retryAfterSeconds) }
  };
};

const acceptedProducts = (order: unknown): AcceptedProduct[] => {
  try {
    const parsed = typeof order === "string" ? JSON.parse(order) : order;
    return (Array.isArray(parsed) ? parsed : []).flatMap((item: any) =>
      typeof item?.compositeId === "string"
        ? [
            {
              compositeId: item.compositeId,
              ...(Number.isInteger(item.odId) && { odId: item.odId })
            }
          ]
        : []
    );
  } catch {
    return [];
  }
};

const parseStoredItems = (order: unknown): StoredOrderItem[] => {
  const parsed = typeof order === "string" ? JSON.parse(order) : order;
  return (Array.isArray(parsed) ? parsed : []).map((item: any) => ({
    id: item.id == null ? null : Number(item.id),
    compositeId: item.compositeId || null,
    odId: item.odId == null ? null : Number(item.odId),
    name: String(item.name),
    price: Number(item.price),
    discount: Number(item.discount) || 0,
    quantity: Number(item.quantity)
  }));
};

export type NotifierDeps = Pick<
  OrderDeps,
  "graphql" | "notify" | "claimNotification" | "markNotified" | "canSweep"
>;

type NotifyOutcome = "sent" | "notified" | "busy" | "failed";

export type SweepSummary = {
  found: number;
  sent: number;
  skipped: number;
  failed: number;
};

const adminOrderUrl = (documentId: unknown) => {
  const base = process.env.STRAPI_URL?.replace(/\/+$/, "");
  return base && typeof documentId === "string" && documentId
    ? `${base}/admin/content-manager/collection-types/api::order.order/${encodeURIComponent(documentId)}`
    : undefined;
};

export const buildStoredOrderPosts = (
  stored: any,
  orderId: unknown,
  createdAt?: string
) =>
  buildOrderPosts({
    orderId: String(orderId),
    firstName: stored.name,
    lastName: stored.lastName ?? "",
    city: stored.address,
    phone: stored.phoneNumber,
    warehouse: stored.department,
    deliveryType: stored.deliveryType,
    street: stored.street,
    house: stored.house,
    apartment: stored.apartment,
    items: parseStoredItems(stored.order),
    promocode: stored.promocode,
    promocodeDiscount: stored.promocodeDiscount,
    adminUrl: adminOrderUrl(stored.documentId),
    createdAt
  });

export const buildStoredOrderMessages = (
  stored: any,
  orderId: unknown,
  createdAt?: string
) => buildStoredOrderPosts(stored, orderId, createdAt).map(({ text }) => text);

const createOrderNotifier = (deps: NotifierDeps) => {
  const handledOrders = new Set<string>();
  const state = { delivered: false, markFailed: false };

  const takeNotificationClaim = async (
    orderId: string
  ): Promise<NotificationClaim | null> => {
    try {
      return await deps.claimNotification(orderId);
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (
        typeof status === "number" &&
        CLAIM_UNAVAILABLE_STATUSES.has(status)
      ) {
        console.error(
          `Order ${orderId}: claim-notification answered ${status}, so the Strapi API token lacks the Order "claimNotification" permission or the route is not deployed. Sending without a claim, a duplicate message is possible.`,
          error
        );
        return { claimed: true, notified: false };
      }
      console.error(
        `Order ${orderId} not notified: the notification could not be claimed`,
        error
      );
      return null;
    }
  };

  const notify = async (
    stored: any,
    orderId: unknown
  ): Promise<NotifyOutcome> => {
    handledOrders.add(String(orderId));
    if (stored.notifiedAt) return "notified";
    const claim = await takeNotificationClaim(String(orderId));
    if (!claim) return "failed";
    if (!claim.claimed) return claim.notified ? "notified" : "busy";
    let posts: SentPost[];
    try {
      posts = await deps.notify(buildStoredOrderPosts(stored, orderId));
    } catch (error) {
      console.error(
        `Order ${orderId} not notified: the Telegram message was not delivered`,
        error
      );
      return "failed";
    }
    state.delivered = true;
    try {
      await deps.markNotified(String(orderId), posts);
    } catch (error) {
      state.markFailed = true;
      console.error(
        `Order ${orderId} was sent to Telegram but notifiedAt was not saved, a replay can send it again`,
        error
      );
    }
    return "sent";
  };

  const notifyOrder = async (stored: any, orderId: unknown) => {
    const outcome = await notify(stored, orderId);
    return outcome === "sent" || outcome === "notified";
  };

  const sweep = async (
    limit: number,
    candidates: number
  ): Promise<SweepSummary | null> => {
    let pending: any[];
    try {
      const response = await deps.graphql(
        GET_UNNOTIFIED_ORDERS_QUERY,
        { limit: candidates + handledOrders.size },
        { recovery: true }
      );
      const found = response.data?.orders?.data;
      if (response.errors?.length || !Array.isArray(found)) {
        console.error(
          "Lookup of unnotified orders failed",
          response.errors ?? response
        );
        return null;
      }
      pending = found;
    } catch (error) {
      console.error("Lookup of unnotified orders failed", error);
      return null;
    }
    const lastClaimed = (order: any) =>
      Date.parse(order.attributes?.notifyClaimedAt ?? "") || 0;
    const unhandled = pending
      .filter(({ id }) => !handledOrders.has(String(id)))
      .sort((a, b) => lastClaimed(a) - lastClaimed(b));
    const summary: SweepSummary = {
      found: unhandled.length,
      sent: 0,
      skipped: 0,
      failed: 0
    };
    for (const order of unhandled.slice(0, limit)) {
      if (state.markFailed || !deps.canSweep?.()) break;
      const outcome = await notify(order.attributes, order.id);
      if (outcome === "sent") summary.sent += 1;
      else if (outcome === "failed") summary.failed += 1;
      else summary.skipped += 1;
    }
    return summary;
  };

  return { notifyOrder, sweep, state };
};

export const sweepUnnotifiedOrders = (
  deps: NotifierDeps & { canSweep: () => boolean },
  { limit, candidates }: { limit: number; candidates: number }
) => createOrderNotifier(deps).sweep(limit, candidates);

export const placeOrder = async (
  input: unknown,
  deps: OrderDeps
): Promise<PlaceOrderResult> => {
  const parsed = OrderRequestSchema.safeParse(input);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => String(issue.path[0]));
    return invalidOrder(Array.from(new Set(fields)));
  }
  const request = parsed.data;

  const quantities = new Map<string, number>();
  for (const { compositeId, quantity } of request.items) {
    quantities.set(compositeId, (quantities.get(compositeId) || 0) + quantity);
  }
  if (Array.from(quantities.values()).some((q) => q > MAX_ITEM_QUANTITY)) {
    return invalidOrder(["items"]);
  }

  const delivery =
    request.deliveryType === "courier"
      ? {
          deliveryType: request.deliveryType,
          street: request.street,
          house: request.house,
          apartment: request.apartment
        }
      : { warehouses: request.warehouses };
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify({
        items: Array.from(quantities.entries()).sort(([a], [b]) =>
          a < b ? -1 : 1
        ),
        name: request.name,
        lastName: request.lastName,
        city: request.city,
        phone: request.phone,
        ...delivery,
        promocode: request.promocode || null
      })
    )
    .digest("hex");

  const { notifyOrder, sweep, state } = createOrderNotifier(deps);
  let acceptedItems: AcceptedProduct[] = [];
  let acceptedOrderId = "";
  let createRefused = false;

  const sweepAfterOrder = async () => {
    if (!state.delivered || state.markFailed || !deps.canSweep?.()) return;
    await sweep(SWEEP_LIMIT, SWEEP_CANDIDATES);
  };

  const findExistingOrder = async (options?: GraphqlOptions) => {
    try {
      const response = await deps.graphql(
        GET_ORDER_BY_KEY_QUERY,
        { key: request.idempotencyKey },
        options
      );
      if (response.errors?.length && response.errors.every(isForbidden)) {
        console.error(
          'Order lookup by idempotency key is forbidden: the Strapi API token lacks the Order "find" permission, so a retried checkout can create a second order',
          response.errors
        );
        return null;
      }
      const found = response.data?.orders?.data;
      if (response.errors?.length || !Array.isArray(found)) {
        console.error(
          "Order lookup by idempotency key failed",
          response.errors ?? response
        );
        return LOOKUP_FAILED;
      }
      return found[0] ?? null;
    } catch (error) {
      console.error("Order lookup by idempotency key failed", error);
      return LOOKUP_FAILED;
    }
  };

  const replayExistingOrder = async (
    existing: any
  ): Promise<PlaceOrderResult> => {
    const {
      requestHash: storedHash,
      stockReserved,
      status,
      createdAt
    } = existing.attributes;
    if (CANCELLED_STATUSES.has(status)) return fail(409, "ORDER_CANCELLED");
    if (COMPLETED_STATUSES.has(status)) {
      return fail(409, "ORDER_COMPLETED", { orderId: String(existing.id) });
    }
    const age =
      (deps.now?.() ?? new Date()).getTime() - new Date(createdAt).getTime();
    if (stockReserved !== true) {
      return fail(
        409,
        age > RESERVATION_WINDOW_MS ? "ORDER_FAILED" : "ORDER_IN_PROGRESS"
      );
    }
    const notified = await notifyOrder(existing.attributes, existing.id);
    acceptedItems = acceptedProducts(existing.attributes.order);
    acceptedOrderId = String(existing.id);
    if (storedHash && storedHash !== requestHash) {
      return fail(409, "IDEMPOTENCY_CONFLICT", {
        orderId: String(existing.id)
      });
    }
    if (age > REPLAY_WINDOW_MS) {
      return fail(409, "ORDER_ALREADY_ACCEPTED", {
        orderId: String(existing.id)
      });
    }
    return accepted(notified, storedHash ? existing : undefined);
  };

  const replayCreatedOrder = async (): Promise<PlaceOrderResult> => {
    const created = await findExistingOrder({ recovery: true });
    if (!created || created === LOOKUP_FAILED) {
      return fail(502, "UPSTREAM_ERROR");
    }
    return replayExistingOrder(created);
  };

  const createNewOrder = async (): Promise<PlaceOrderResult> => {
    const fetchProducts = async (locale: string, compositeIds: string[]) => {
      const response = await deps.graphql(GET_ORDER_PRODUCTS_QUERY, {
        locale,
        compositeIds
      });
      if (response.errors?.length || !response.data?.products?.data) {
        throw new Error("Product lookup failed");
      }
      return response.data.products.data as any[];
    };

    let products: any[];
    try {
      const compositeIds = Array.from(quantities.keys());
      products = await fetchProducts(request.locale, compositeIds);
      const found = new Set(products.map((p) => p.attributes.compositeId));
      const absent = compositeIds.filter((id) => !found.has(id));
      if (absent.length) {
        const otherLocale = request.locale === "uk" ? "ru" : "uk";
        products = products.concat(await fetchProducts(otherLocale, absent));
      }
    } catch {
      return fail(502, "UPSTREAM_ERROR");
    }

    const byCompositeId = new Map(
      products.map((product) => [product.attributes.compositeId, product])
    );
    const missing: UnavailableItem[] = Array.from(quantities.keys())
      .filter((compositeId) => !byCompositeId.has(compositeId))
      .map((compositeId) => ({
        compositeId,
        name: null,
        available: 0,
        missing: true
      }));
    if (missing.length) {
      const short: UnavailableItem[] = Array.from(quantities.entries()).flatMap(
        ([compositeId, quantity]) => {
          const product = byCompositeId.get(compositeId);
          if (!product) return [];
          const available = getAvailableQuantity(product.attributes.numberOf);
          return quantity > available
            ? [
                {
                  compositeId,
                  name: product.attributes.name ?? null,
                  available
                }
              ]
            : [];
        }
      );
      return fail(409, "OUT_OF_STOCK", { items: [...short, ...missing] });
    }

    const order = Array.from(quantities.entries()).map(
      ([compositeId, quantity]) => {
        const { attributes } = byCompositeId.get(compositeId);
        return { compositeId, odId: attributes.odId ?? null, quantity };
      }
    );

    let created: any;
    try {
      const response = await deps.graphql(CREATE_ORDER_MUTATION, {
        data: {
          name: request.name,
          lastName: request.lastName,
          phoneNumber: request.phone,
          address: request.city,
          department:
            request.deliveryType === "warehouse" ? request.warehouses : null,
          deliveryType: request.deliveryType,
          ...(request.deliveryType === "courier" && {
            street: request.street,
            house: request.house,
            apartment: request.apartment
          }),
          order,
          promocode: request.promocode || null,
          idempotencyKey: request.idempotencyKey,
          requestHash,
          publishedAt: (deps.now?.() ?? new Date()).toISOString()
        }
      });
      const details = getErrorDetails(response);
      if (details?.code === "OUT_OF_STOCK") {
        const items: UnavailableItem[] = (details.items || []).map(
          (item: any) => ({
            compositeId: item.compositeId,
            name:
              byCompositeId.get(item.compositeId)?.attributes.name ??
              item.name ??
              null,
            available: Number(item.available) || 0,
            ...(item.missing ? { missing: true } : {})
          })
        );
        return fail(409, "OUT_OF_STOCK", { items });
      }
      if (details?.code === "PROMOCODE_INVALID") {
        return fail(422, "PROMOCODE_INVALID");
      }
      if (details?.code === "INVALID_ORDER") {
        return invalidOrder(["items"]);
      }
      if (details?.code === "STOCK_BUSY") {
        return fail(503, "STOCK_BUSY");
      }
      if (details?.code === "ORDER_LIMIT") {
        return orderLimited(details.retryAfterSeconds);
      }
      created = response.data?.createOrder?.data;
      if (response.errors?.length || !created) {
        createRefused = Boolean(response.errors?.length);
        return replayCreatedOrder();
      }
    } catch {
      return replayCreatedOrder();
    }

    const notified = await notifyOrder(created.attributes, created.id);
    acceptedItems = acceptedProducts(order);
    acceptedOrderId = String(created.id);
    return accepted(notified, created);
  };

  const attempt = deps.attemptLimit?.();
  if (attempt && !attempt.allowed) return rateLimited(attempt);
  let slot: RateLimitResult | undefined;
  try {
    const existing = await findExistingOrder();
    if (existing === null) {
      slot = deps.rateLimit?.();
      if (slot && !slot.allowed) return rateLimited(slot);
    }
    const result =
      existing === LOOKUP_FAILED
        ? fail(502, "UPSTREAM_ERROR")
        : existing
          ? await replayExistingOrder(existing)
          : await createNewOrder();
    if (result.status === 200) {
      try {
        deps.onOrderAccepted?.(acceptedItems, acceptedOrderId);
      } catch (error) {
        console.error("Order accepted hook failed", error);
      }
    }
    if (
      createRefused ||
      (result.status !== 200 && result.body.error !== "IDEMPOTENCY_CONFLICT")
    ) {
      slot?.release();
    }
    const sweeping = sweepAfterOrder().catch((error) =>
      console.error("Sweep of unnotified orders failed", error)
    );
    if (deps.defer) deps.defer(sweeping);
    else await sweeping;
    return result;
  } catch (error) {
    slot?.release();
    throw error;
  }
};
