import { useState } from "react";
import { useIntl } from "react-intl";
import { Button } from "@strapi/design-system";
import { ArrowClockwise } from "@strapi/icons";
import { useFetchClient, useNotification } from "@strapi/strapi/admin";
import { message } from "./translations";

const KNOWN_ERRORS = new Set([
  "NOT_CONFIGURED",
  "STOREFRONT_NOT_CONFIGURED",
  "UNAUTHORIZED",
  "TIMEOUT",
  "UNREACHABLE",
  "BAD_STATUS",
  "NOT_PUBLISHED",
]);

export const RefreshStorefrontButton = ({ fullWidth = false, documentId }) => {
  const { post } = useFetchClient();
  const { toggleNotification } = useNotification();
  const { formatMessage } = useIntl();
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    setBusy(true);
    try {
      const { data } = await post("/storefront/refresh", documentId ? { documentId } : {});
      const result = data?.data;
      if (result?.ok) {
        toggleNotification({ type: "success", message: formatMessage(message(documentId ? "success.product" : "success")) });
        return;
      }
      const code = KNOWN_ERRORS.has(result?.error) ? result.error : "BAD_STATUS";
      toggleNotification({
        type: code === "NOT_PUBLISHED" ? "warning" : "danger",
        message: formatMessage(message(`error.${code}`), { status: result?.status ?? "?" }),
      });
    } catch {
      toggleNotification({ type: "danger", message: formatMessage(message("error.REQUEST_FAILED")) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      onClick={refresh}
      loading={busy}
      disabled={busy}
      startIcon={<ArrowClockwise />}
      fullWidth={fullWidth}
      variant="secondary"
    >
      {formatMessage(message(documentId ? "button.product" : "button"))}
    </Button>
  );
};
