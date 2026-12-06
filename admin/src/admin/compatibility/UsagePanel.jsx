import { Link as RouterLink } from "react-router-dom";
import { Link, Flex, Typography } from "@strapi/design-system";
import { useCatalog } from "./CatalogSearch";
import { useMessage } from "./messages";

function Owners({ id }) {
  const t = useMessage();
  const { data, isLoading, isError } = useCatalog("usage", { id });
  if (!data)
    return <Typography role="status">{t(isLoading ? "loading" : isError ? "error" : "empty")}</Typography>;
  return (
    <Flex direction="column" alignItems="start" gap={2}>
      <Typography>
        {t("used")} · {data.length}
      </Typography>
      {data.map((row) => (
        <Link
          key={row.documentId}
          tag={RouterLink}
          target="_blank"
          rel="noopener noreferrer"
          to={`/content-manager/collection-types/api::product.product/${row.documentId}?plugins[i18n][locale]=${row.locale}`}
        >
          {row.name}
        </Link>
      ))}
    </Flex>
  );
}

export function UsagePanel({ model, document }) {
  const t = useMessage();
  if (model !== "api::compatibility-set.compatibility-set" || !document?.documentId) return null;
  return { title: t("used"), content: <Owners id={document.documentId} /> };
}
