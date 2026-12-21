import { useIntl } from "react-intl";
import { Flex, Typography } from "@strapi/design-system";
import { RefreshStorefrontButton } from "./RefreshStorefrontButton";
import { WarmCacheButton } from "./WarmCacheButton";
import { message } from "./translations";

export const StorefrontWidget = () => {
  const { formatMessage } = useIntl();
  return (
    <Flex direction="column" alignItems="flex-start" gap={4}>
      <Typography variant="omega" textColor="neutral600">
        {formatMessage(message("widget.description"))}
      </Typography>
      <RefreshStorefrontButton />
      <WarmCacheButton />
    </Flex>
  );
};
