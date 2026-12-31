import { type NavBlock, navClickTarget } from "@/lib/catalogNav";
import {
  getGoogleTag,
  measurementId,
  type GoogleTag,
  prepareGoogleEvent,
  onGoogleTagReady
} from "@/lib/googleTag";
import type { OrderReceipt, OrderReceiptItem } from "@/lib/orderReceipt";
import { capturePostHog } from "@/lib/posthog";

const banners = {
  home_swipe_sale: {
    promotion_name: "Swipe New Year sale",
    creative_slot: "hero_1"
  },
  home_hookah_gift: {
    promotion_name: "HOOKAH gift",
    creative_slot: "hero_2"
  },
  home_ginger_lemonade: {
    promotion_name: "Swipe Ginger Lemonade",
    creative_slot: "hero_3"
  },
  home_unltd: { promotion_name: "UNLTD bowls", creative_slot: "hero_4" },
  home_hookah: { promotion_name: "Hookahs", creative_slot: "hero_5" }
};

export type BannerId = keyof typeof banners;
export type AddSurface =
  | "catalog_list"
  | "search_results"
  | "product_page"
  | "cart_page"
  | "mini_cart";
export type CheckoutEntry = "mini_cart" | "cart_page" | "direct";
export type AnalyticsItem = OrderReceiptItem & {
  item_brand?: string;
  item_variant?: string;
};
export type AnalyticsBasket = Omit<
  OrderReceipt,
  "transaction_id" | "items" | "packing"
> & {
  items: AnalyticsItem[];
};
type ListedItem = AnalyticsItem & { index?: number };
type CommerceEvent =
  | [
      "add_to_cart",
      Omit<AnalyticsBasket, "items"> & {
        add_surface: AddSurface;
        item_list_id?: string;
        items: ListedItem[];
      }
    ]
  | ["view_item", AnalyticsBasket]
  | ["begin_checkout", AnalyticsBasket & { checkout_entry: CheckoutEntry }]
  | ["purchase", AnalyticsBasket & Pick<OrderReceipt, "transaction_id">];

const latestKey = `hookah.ga4.${measurementId}.lastClick`;
const sessionKey = (token: string) => `${latestKey}.${token}`;
const lookupTimeoutMs = 500;
let localClick:
  | { token: string; session: Promise<string | undefined> }
  | undefined;
let storageBlocked = false;

function withStorage<T>(operation: (storage: Storage) => T): T | undefined {
  if (storageBlocked) return;
  try {
    return operation(window.localStorage);
  } catch {
    storageBlocked = true;
  }
}

function getSession(tag: GoogleTag) {
  return new Promise<string | undefined>((resolve) => {
    try {
      tag("get", measurementId, "session_id", (raw) => {
        const id =
          typeof raw === "number" || typeof raw === "string"
            ? String(raw).trim().replace(/^0+/, "")
            : "";
        resolve(/^[1-9]\d*$/.test(id) ? id : undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
}

export interface PartListItem {
  item_id: string;
  item_name: string;
  index: number;
}

export function trackPartList(
  event: "view_item_list" | "select_item",
  items: PartListItem[],
  listName = "compatible_parts",
  { posthog = false }: { posthog?: boolean } = {}
) {
  if (posthog) capturePostHog(event, { item_list_id: listName, items });
  const tag = getGoogleTag();
  if (tag) prepareGoogleEvent(tag, event)({ item_list_id: listName, items });
}

export function trackSearch(searchTerm: string) {
  capturePostHog("search", { search_term: searchTerm });
  const tag = getGoogleTag();
  if (tag) prepareGoogleEvent(tag, "search")({ search_term: searchTerm });
}

export function trackBranchMap(action: "open" | "select") {
  capturePostHog(`branch_map_${action}`, {});
}

export function trackPromotionClick(bannerId: BannerId): void {
  capturePostHog("select_promotion", {
    banner_id: bannerId,
    promotion_id: bannerId,
    ...banners[bannerId]
  });
  const tag = getGoogleTag();
  if (!tag) return;
  const token = `${bannerId}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`;
  withStorage((storage) => {
    const previous = storage.getItem(latestKey);
    storage.setItem(latestKey, token);
    if (previous) storage.removeItem(sessionKey(previous));
  });
  const deliver = prepareGoogleEvent(tag, "select_promotion");
  deliver({
    banner_id: bannerId,
    promotion_id: bannerId,
    ...banners[bannerId]
  });
  const session = getSession(tag);
  localClick = { token, session };
  // Only a click moves the shared pointer. Late confirmations belong to their original click.
  session.then((id) =>
    withStorage((storage) => {
      storage.setItem(sessionKey(token), id ?? "");
      if (storage.getItem(latestKey) !== token)
        storage.removeItem(sessionKey(token));
    })
  );
}

function withPrecedingBanner(tag: GoogleTag, deliver: (id?: BannerId) => void) {
  const stored = withStorage((storage) => storage.getItem(latestKey));
  const token = stored === undefined ? localClick?.token : stored;
  const bannerId = token?.split(":")[0] as BannerId;
  if (!token || !Object.prototype.hasOwnProperty.call(banners, bannerId)) {
    deliver();
    return;
  }

  let onStorage: Window["onstorage"] = null;
  let sent = false;
  let deadline = Infinity;
  let timeout: number | undefined;
  const fallback = () => finish();
  let unsubscribe: (() => void) | undefined;
  function finish(id?: BannerId) {
    if (sent) return;
    sent = true;
    unsubscribe?.();
    window.clearTimeout(timeout);
    window.removeEventListener("pagehide", fallback);
    if (onStorage) window.removeEventListener("storage", onStorage);
    deliver(Date.now() < deadline ? id : undefined);
  }
  window.addEventListener("pagehide", fallback);

  unsubscribe = onGoogleTagReady((ready) => {
    if (!ready) return fallback();
    deadline = Date.now() + lookupTimeoutMs;
    timeout = window.setTimeout(fallback, lookupTimeoutMs);
  });
  if (sent) return;
  const key = sessionKey(token);
  const clickSession = () => {
    if (localClick?.token === token) return localClick.session;
    const storedSession = withStorage((storage) => storage.getItem(key));
    if (storedSession != null) return storedSession;
    return new Promise<string>((resolve) => {
      onStorage = (event) => {
        // Replacing this click can remove its confirmation between the two storage reads.
        if (event.key === key) resolve(event.newValue ?? event.oldValue ?? "");
      };
      window.addEventListener("storage", onStorage);
    });
  };
  Promise.all([clickSession(), getSession(tag)]).then(([click, current]) =>
    finish(click && click === current ? bannerId : undefined)
  );
}

export function trackCommerceEvent(...[event, data]: CommerceEvent): void {
  const items = (data.items as ListedItem[]).map(
    ({
      item_id,
      item_name,
      item_brand,
      item_category,
      item_variant,
      price,
      quantity,
      index
    }) => ({
      item_id,
      item_name,
      ...(item_brand !== undefined && { item_brand }),
      ...(item_category !== undefined && { item_category }),
      ...(item_variant !== undefined && { item_variant }),
      price,
      quantity,
      ...(index !== undefined && { index })
    })
  );
  const params = {
    currency: data.currency,
    value: data.value,
    ...(event === "purchase" && { transaction_id: data.transaction_id }),
    ...(event === "begin_checkout" && { checkout_entry: data.checkout_entry }),
    ...(event === "add_to_cart" && {
      add_surface: data.add_surface,
      ...(data.item_list_id && { item_list_id: data.item_list_id })
    })
  };
  capturePostHog(event, { ...params, items });
  const tag = getGoogleTag();
  if (!tag) return;
  const deliver = prepareGoogleEvent(tag, event);
  withPrecedingBanner(tag, (id) => {
    const promotion = id && { promotion_id: id, ...banners[id] };
    deliver({
      ...params,
      ...(id && { banner_id: id, ...promotion }),
      items:
        promotion && event === "purchase"
          ? items.map((item) => ({ ...item, ...promotion }))
          : items
    });
  });
}

export type CatalogMenuSource =
  | "header_button"
  | "bottom_nav"
  | "home_all_catalog";

const device = () =>
  window.matchMedia("(min-width: 768px)").matches ? "desktop" : "mobile";

export function trackCatalogMenuOpen(source: CatalogMenuSource) {
  capturePostHog("catalog_menu_open", { source, device: device() });
}

export function trackCategoryNavClick(
  block: NavBlock,
  link: string,
  position: number,
  locale: string
) {
  capturePostHog("category_nav_click", {
    block,
    ...navClickTarget(link),
    position,
    locale
  });
}

export function trackCatalogMenuSearch(queryLength: number, results: number) {
  capturePostHog("catalog_menu_search", {
    query_length: queryLength,
    results_count: results
  });
}
