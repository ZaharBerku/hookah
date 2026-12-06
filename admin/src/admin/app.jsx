import { useLayoutEffect } from "react";
import { useForm } from "@strapi/strapi/admin";
import { DRAFT_VERSION, getDraftVersionToRestore } from "../compatibility/draft-version.mjs";
import { UsagePanel } from "./compatibility/UsagePanel";
import { ArrowClockwise } from "@strapi/icons";
import { StorefrontPanel } from "./storefront/StorefrontPanel";
import { message, translations } from "./storefront/translations";

function PreserveDraftVersion() {
  const opened = useForm("PreserveDraftVersion", getDraftVersionToRestore);
  const onChange = useForm("PreserveDraftVersion", (state) => state.onChange);
  useLayoutEffect(() => {
    // Fill from another locale replaces the values but keeps the target form's baseline.
    if (opened) onChange(DRAFT_VERSION, opened);
  }, [opened, onChange]);
  return null;
}
PreserveDraftVersion.position = ["header", "relation-modal"];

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
    app.getPlugin("content-manager").apis.addDocumentAction([PreserveDraftVersion]);
    app.getPlugin("content-manager").apis.addEditViewSidePanel([StorefrontPanel, UsagePanel]);
  },
};
