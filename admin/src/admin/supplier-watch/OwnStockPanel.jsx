import { useEffect, useState } from "react";
import { useIntl } from "react-intl";
import { Checkbox, Flex, Typography } from "@strapi/design-system";
import { useFetchClient, useNotification } from "@strapi/strapi/admin";
import { errorMessage, message } from "./translations";

const PRODUCT_UID = "api::product.product";

function OwnStockToggle({ documentId }) {
  const { formatMessage } = useIntl();
  const { get, put } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [state, setState] = useState({ status: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    get(`/supplier-watch/own-stock/${documentId}`)
      .then(({ data }) => active && setState({ status: "ready", ...data.data }))
      .catch((error) => {
        console.error("Own stock mark", error?.response?.data?.error ?? error);
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [documentId, get]);

  if (state.status === "loading") return <Typography role="status">{formatMessage(message("loading"))}</Typography>;
  if (state.status === "error") return <Typography role="status">{formatMessage(message("error.load"))}</Typography>;

  const change = async (checked) => {
    const ownStock = checked === true;
    setBusy(true);
    try {
      const { data } = await put(`/supplier-watch/own-stock/${documentId}`, { ownStock });
      setState({ status: "ready", ...data.data });
      toggleNotification({ type: "success", message: formatMessage(message(ownStock ? "marked" : "unmarked")) });
    } catch (error) {
      const details = error?.response?.data?.error;
      console.error("Own stock mark", details ?? error);
      toggleNotification({ type: "danger", message: formatMessage(errorMessage(details?.code)) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex direction="column" alignItems="start" gap={2}>
      <Checkbox checked={state.ownStock} disabled={busy || !state.canChange} onCheckedChange={change}>
        {formatMessage(message("label"))}
      </Checkbox>
      <Typography variant="pi" textColor="neutral600">
        {formatMessage(message(state.ownStock ? "on" : "off"))}
      </Typography>
      {state.note && <Typography variant="pi">{state.note}</Typography>}
      {!state.canChange && (
        <Typography variant="pi" textColor="neutral600">
          {formatMessage(message("denied"))}
        </Typography>
      )}
    </Flex>
  );
}

// Keyed on the saved document only: while creating or cloning, the route id is not this product's.
export function OwnStockPanel({ model, document }) {
  const { formatMessage } = useIntl();
  if (model !== PRODUCT_UID || !document?.documentId) return null;
  return { title: formatMessage(message("title")), content: <OwnStockToggle documentId={document.documentId} /> };
}
