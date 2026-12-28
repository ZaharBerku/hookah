import { GET_UNNOTIFIED_ORDERS_QUERY } from "@/query/order";
import type { DocumentNode } from "graphql";

import { deliverOrder, type DeliveryDeps } from "@/lib/orderDelivery";
import { buildOrderPosts, type StoredOrderItem } from "@/lib/orderMessage";
import type { StrapiGraphqlResponse } from "@/lib/strapi";

// Strapi GraphQL answers with the transliterated enum name, the database keeps the label.
const OPEN_STATUSES = new Set(["В обробці", "V_obrobczi"]);

export const isOpenOrder = (status: unknown) =>
  OPEN_STATUSES.has(status as string);

export type GraphqlOptions = { recovery?: boolean };

export type NotifierDeps = {
  graphql: (
    query: DocumentNode,
    variables: Record<string, unknown>,
    options?: GraphqlOptions
  ) => Promise<StrapiGraphqlResponse>;
  delivery: DeliveryDeps;
  canSweep?: () => boolean;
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

export type SweepSummary = {
  found: number;
  sent: number;
  skipped: number;
  failed: number;
};

type NotifyOutcome = "sent" | "notified" | "skipped" | "failed";

export const createOrderNotifier = (deps: NotifierDeps) => {
  const handledOrders = new Set<string>();
  const state = { delivered: false, markFailed: false };

  const notify = async (
    stored: any,
    orderId: string,
    { finishOnly = false } = {}
  ): Promise<NotifyOutcome> => {
    handledOrders.add(orderId);
    if (stored.notifiedAt) return "notified";
    const result = await deliverOrder(
      orderId,
      finishOnly
        ? {}
        : { render: () => buildStoredOrderPosts(stored, orderId) },
      deps.delivery
    );
    if (result.outcome === "sent") state.delivered = true;
    if (result.outcome === "skipped") {
      return result.reason === "NOTIFIED" ? "notified" : "skipped";
    }
    if (result.outcome === "failed" && result.reason === "MARK") {
      state.markFailed = true;
    }
    return result.outcome;
  };

  const notifyOrder = async (stored: any, orderId: unknown) => {
    const outcome = await notify(stored, String(orderId));
    return outcome === "sent" || outcome === "notified";
  };

  const findPending = async (limit: number): Promise<any[] | null> => {
    try {
      const response = await deps.graphql(
        GET_UNNOTIFIED_ORDERS_QUERY,
        { limit },
        { recovery: true }
      );
      const { orders, claimed } = response.data ?? {};
      if (
        !response.errors?.length &&
        Array.isArray(orders?.data) &&
        Array.isArray(claimed?.data)
      ) {
        return [...orders.data, ...claimed.data];
      }
      console.error(
        "Lookup of unnotified orders failed",
        response.errors ?? response
      );
    } catch (error) {
      console.error("Lookup of unnotified orders failed", error);
    }
    return null;
  };

  const sweep = async (
    limit: number,
    candidates: number
  ): Promise<SweepSummary | null> => {
    const pending = await findPending(candidates + handledOrders.size);
    if (!pending) return null;
    const unhandled = pending
      .filter(({ id }) => !handledOrders.has(String(id)))
      .slice(0, candidates);
    const summary: SweepSummary = {
      found: unhandled.length,
      sent: 0,
      skipped: 0,
      failed: 0
    };
    for (const { id, attributes } of unhandled.slice(0, limit)) {
      if (state.markFailed || !deps.canSweep?.()) break;
      const outcome = await notify(attributes, String(id), {
        finishOnly:
          !isOpenOrder(attributes.status) || attributes.stockReserved !== true
      });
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
