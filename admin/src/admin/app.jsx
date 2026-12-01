import { ArrowClockwise } from "@strapi/icons";
import { StorefrontPanel } from "./storefront/StorefrontPanel";
import { message, translations } from "./storefront/translations";

export default {
  config: {
    locales: ["uk"],
    translations,
  },
  register(app) {
    app.widgets.register({
      id: "storefront-refresh",
      icon: ArrowClockwise,
      title: message("widget.title"),
      component: async () => (await import("./storefront/StorefrontWidget")).StorefrontWidget,
    });
  },
  bootstrap(app) {
    app.getPlugin("content-manager").apis.addEditViewSidePanel([StorefrontPanel]);
  },
};
