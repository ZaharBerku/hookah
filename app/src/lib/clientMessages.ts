import type { AbstractIntlMessages } from "next-intl";

export const ORDER_MESSAGE_PATHS = ["Orders", "A11y"] as const;

export const ACCOUNT_MESSAGE_PATHS = [
  "Account",
  "AccountAuth",
  "ContactForm",
  ...ORDER_MESSAGE_PATHS
] as const;

// Only shared namespaces belong in the locale layout.
export const CLIENT_MESSAGE_PATHS = [
  "A11y",
  "Availability",
  "BottomNav",
  "Breadcrumb.cart",
  "Button",
  "Cart",
  "CheckOut",
  "CompanionProducts",
  "Color",
  "ContactForm",
  "Delivery",
  "ErrorPage",
  "Filter",
  "Home.Header.Search",
  "Home.Main.Hero",
  "Home.Main.ProductRow",
  "Home.Main.Sections",
  "ListView",
  "ModalDeleteProductFromCart",
  "ModalProductAddToCart",
  "Nav.catalog",
  "Nav.menu",
  "Nav.menuAll",
  "OrderAmount",
  "Pagination",
  "Product",
  "Reviews",
  "SearchSheet",
  "Sort",
  "Taste",
  "Toaster",
  "Unbranded",
  "Weight"
] as const;

type Messages = AbstractIntlMessages;

export function pickClientMessages(
  messages: Messages,
  paths: readonly string[] = CLIENT_MESSAGE_PATHS
): Messages {
  const picked: Messages = {};
  for (const path of paths) {
    const keys = path.split(".");
    const value = keys.reduce<Messages | string | undefined>(
      (node, key) => (typeof node === "object" ? node[key] : undefined),
      messages
    );
    if (value === undefined) continue;
    const last = keys.pop() as string;
    let target = picked;
    for (const key of keys) target = (target[key] ??= {}) as Messages;
    target[last] = value;
  }
  return picked;
}
