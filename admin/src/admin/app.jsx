import { orderTranslations } from "./order-translations";
import { installOrderSave } from "./OrderSave";
import { installVersionedActions } from "./compatibility/VersionedActions";
import { UsagePanel, installOwnerReview } from "./compatibility/UsagePanel";
import { ArrowClockwise, User } from "@strapi/icons";
import { message as customerMessage, translations as customerTranslations } from "./customers/translations.mjs";
import { StorefrontPanel } from "./storefront/StorefrontPanel";
import { OwnStockPanel } from "./supplier-watch/OwnStockPanel";
import { PriceRulePanel } from "./supplier-watch/PriceRulePanel";
import { message, translations as storefrontTranslations } from "./storefront/translations";
import { translations as warmTranslations } from "./storefront/warm-translations";
import { translations as ownStockTranslations } from "./supplier-watch/translations";
import { translations as priceRuleTranslations } from "./supplier-watch/price-rule-translations";

const translations = Object.fromEntries(
  Object.entries(storefrontTranslations).map(([locale, messages]) => [
    locale,
    {
      ...messages,
      ...orderTranslations[locale],
      ...warmTranslations[locale],
      ...ownStockTranslations[locale],
      ...priceRuleTranslations[locale],
      ...customerTranslations[locale],
    },
  ])
);

export default {
  config: {
    locales: ["uk"],
    translations,
  },
  register(app) {
    app.addMenuLink({
      to: "customers",
      icon: User,
      intlLabel: customerMessage("title"),
      permissions: [{ action: "admin::customer-account.read" }],
      Component: () => import("./customers/CustomersPage"),
    });
    app.customFields.register({
      name: "document-picker",
      type: "string",
      intlLabel: { id: "document-picker.label", defaultMessage: "Document" },
      intlDescription: { id: "document-picker.description", defaultMessage: "Choose a catalog document." },
      components: { Input: () => import("./DocumentPickerInput") },
    });
    app.customFields.register({
      name: "companion-kind",
      type: "string",
      intlLabel: { id: "companion-kind.label", defaultMessage: "Product kind" },
      intlDescription: { id: "companion-kind.description", defaultMessage: "Choose the product kind for this list." },
      components: { Input: () => import("./CompanionKindInput") },
    });
    app.widgets.register({
      id: "storefront-refresh",
      icon: ArrowClockwise,
      title: message("widget.title"),
      component: async () => (await import("./storefront/StorefrontWidget")).StorefrontWidget,
    });
  },
  bootstrap(app) {
    installVersionedActions(app);
    installOrderSave(app);
    installOwnerReview(app);
    app.getPlugin("content-manager").apis.addEditViewSidePanel([StorefrontPanel, OwnStockPanel, PriceRulePanel, UsagePanel]);
  },
};
