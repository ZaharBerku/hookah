import { forwardRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "react-query";
import { useAuth, useFetchClient } from "@strapi/strapi/admin";
import { Combobox, ComboboxOption, Flex, Typography } from "@strapi/design-system";
import { useMessage } from "./messages";

export function useCatalog(path, args, enabled = true) {
  const { get } = useFetchClient();
  const user = useAuth("Catalog", (state) => state.user?.id);
  return useQuery(
    ["compatibility", user, path, args],
    async () => (await get("/compatibility/" + path, { params: args })).data.data,
    { enabled, retry: false }
  );
}

export function CardLabel({ card }) {
  const t = useMessage();
  return (
    <Flex gap={2}>
      {card.image && <img alt="" src={card.image} width="36" height="36" style={{ objectFit: "contain" }} />}
      <Typography>
        {[card.name, card.variant, card.sku != null && t("sku") + " " + card.sku, t(card.status)]
          .filter(Boolean)
          .join(" · ")}
      </Typography>
    </Flex>
  );
}

export const CatalogSearch = forwardRef(function CatalogSearch(
  { path = "search", kind, source, locale, name, disabled, value, choose, blocked = [], selected },
  ref
) {
  const t = useMessage();
  const { get } = useFetchClient();
  const user = useAuth("CatalogSearch", (state) => state.user?.id);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const result = useInfiniteQuery(
    ["compatibility-search", user, path, kind, locale, source, q],
    async ({ pageParam }) =>
      (await get("/compatibility/" + path, { params: { kind, locale, source, q, after: pageParam } })).data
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
        if (row) choose(row);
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
          disabled={blocked.includes(row.documentId)}
        >
          <CardLabel card={row} />
          {blocked.includes(row.documentId) && t("selected")}
        </ComboboxOption>
      ))}
    </Combobox>
  );
});
