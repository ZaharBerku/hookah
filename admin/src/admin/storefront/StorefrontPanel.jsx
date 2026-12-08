import { useIntl } from "react-intl";
import { RefreshStorefrontButton } from "./RefreshStorefrontButton";
import { message } from "./translations";

const PRODUCT_UID = "api::product.product";

export const StorefrontPanel = ({ model, documentId }) => {
  const { formatMessage } = useIntl();
  if (model !== PRODUCT_UID) return null;
  return {
    title: formatMessage(message("panel.title")),
    content: <RefreshStorefrontButton fullWidth documentId={documentId} />,
  };
};
