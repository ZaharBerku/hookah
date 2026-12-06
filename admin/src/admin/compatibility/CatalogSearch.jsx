import { forwardRef, useState } from "react";
import { useInfiniteQuery, useQueries, useQuery } from "react-query";
import { useAuth, useFetchClient } from "@strapi/strapi/admin";
import { Combobox, ComboboxOption, Flex, Typography } from "@strapi/design-system";
import { useMessage } from "./messages";

function useCatalogQuery() {
  const { get } = useFetchClient();
  const user = useAuth("Catalog", (state) => state.user?.id);
  return (path, args, enabled = true) => ({
    queryKey: ["compatibility", user, path, args],
    queryFn: async () => (await get("/compatibility/" + path, { params: args })).data.data,
    enabled,
    retry: false,
    refetchOnWindowFocus: true,
  });
}

export function useCatalog(path, args, enabled) {
  const query = useCatalogQuery();
  return useQuery(query(path, args, enabled));
}

export function CardLabel({ card }) {
  const t = useMessage();
  const fields = [
    card.name,
    card.variant,
    card.sku != null && t("sku") + " " + card.sku,
    card.status && t(card.status),
    card.assigned !== undefined && (card.current || t(card.assigned ? "missing" : "none")),
  ];
  return (
    <Flex gap={2}>
      {card.image && <img alt="" src={card.image} width="36" height="36" style={{ objectFit: "contain" }} />}
      <Flex direction="column" alignItems="start" gap={1}>
        <Typography>{fields.filter(Boolean).join(" · ")}</Typography>
        {card.routeIssues?.map(({ locale, reason }) => (
          <Typography key={locale} textColor="warning700" variant="pi">
            {locale.toUpperCase()} · {t(reason)}
          </Typography>
        ))}
      </Flex>
    </Flex>
  );
}

export const CatalogSearch = forwardRef(function CatalogSearch(
  { path = "search", kind, context, source, locale, name, disabled, value, choose, blocked = [], selected },
  ref
) {
  const t = useMessage();
  const { get } = useFetchClient();
  const user = useAuth("CatalogSearch", (state) => state.user?.id);
  const [open, setOpen] = useState(false);
  const catalogQuery = useCatalogQuery();
  const siblings = useQueries(
    kind === "products" && path === "search"
      ? [...new Set(blocked.filter(Boolean))].map((id) =>
          catalogQuery("selected", { id, kind, context, locale }, open && !disabled)
        )
      : []
  );
  const blockedSkus = new Set(siblings.map((entry) => entry.data?.sku).filter((sku) => sku != null));
  const isBlocked = (row) => blocked.includes(row.documentId) || blockedSkus.has(row.sku);
  const [q, setQ] = useState("");
  const result = useInfiniteQuery(
    ["compatibility-search", user, path, kind, context, locale, source, q],
    async ({ pageParam }) =>
      (await get("/compatibility/" + path, { params: { kind, context, locale, source, q, after: pageParam } })).data
        .data,
    { enabled: open && !disabled, retry: false, getNextPageParam: (page) => page.next ?? undefined }
  );
  const options = result.data?.pages.flatMap((p) => p.results) ?? [];
  const label = t(path === "variants" ? "variant" : kind);
  return (
    <Combobox
      ref={ref}
      name={name}
      aria-label={label}
      placeholder={label}
      disabled={disabled}
      value={value || ""}
      autocomplete="none"
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setQ("");
      }}
      onInputChange={(e) => setQ(e.currentTarget.value)}
      loading={open && result.isLoading}
      hasMoreItems={result.hasNextPage}
      onLoadMore={() => result.hasNextPage && !result.isFetchingNextPage && result.fetchNextPage()}
      noOptionsMessage={() => t(result.isError ? "error" : "empty")}
      onChange={(id) => {
        const row = options.find((r) => r.documentId === id);
        if (row && !isBlocked(row)) choose(row);
      }}
    >
      {selected && !options.some((x) => x.documentId === selected.documentId) && (
        <ComboboxOption value={selected.documentId} textValue={selected.name} hidden>
          {selected.name}
        </ComboboxOption>
      )}
      {options.map((row) => (
        <ComboboxOption
          value={row.documentId}
          key={row.documentId}
          textValue={row.name}
          disabled={isBlocked(row)}
        >
          <CardLabel card={row} />
          {isBlocked(row) && t("selected")}
        </ComboboxOption>
      ))}
    </Combobox>
  );
});
