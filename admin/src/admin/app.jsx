import { DraftVersion, guardPublish } from "./compatibility/DraftVersion";
import { UsagePanel } from "./compatibility/UsagePanel";
import { ArrowClockwise } from "@strapi/icons";
import { StorefrontPanel } from "./storefront/StorefrontPanel";
import { message, translations } from "./storefront/translations";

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
    app.widgets.register({
      id: "storefront-refresh",
      icon: ArrowClockwise,
      title: message("widget.title"),
      component: async () => (await import("./storefront/StorefrontWidget")).StorefrontWidget,
    });
  },
  bootstrap(app) {
    app.getPlugin("content-manager").apis.addDocumentAction([DraftVersion]);
    app.getPlugin("content-manager").apis.addDocumentAction(guardPublish);
    app.getPlugin("content-manager").apis.addEditViewSidePanel([StorefrontPanel, UsagePanel]);
  },
};
