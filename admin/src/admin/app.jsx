import { installVersionedActions } from "./compatibility/VersionedActions";
import { UsagePanel, installOwnerReview } from "./compatibility/UsagePanel";
import { ArrowClockwise } from "@strapi/icons";
import { StorefrontPanel } from "./storefront/StorefrontPanel";
import { OwnStockPanel } from "./supplier-watch/OwnStockPanel";
import { message, translations as storefrontTranslations } from "./storefront/translations";
import { translations as ownStockTranslations } from "./supplier-watch/translations";

const translations = Object.fromEntries(
  Object.entries(storefrontTranslations).map(([locale, messages]) => [locale, { ...messages, ...ownStockTranslations[locale] }])
);

export default {
  config: {
    locales: ["uk"],
    translations,
  },
  register(app) {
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
    installOwnerReview(app);
    app.getPlugin("content-manager").apis.addEditViewSidePanel([StorefrontPanel, OwnStockPanel, UsagePanel]);
  },
};
