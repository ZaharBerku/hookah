import { forwardRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useInfiniteQuery } from "react-query";
import { Combobox, ComboboxOption, Field, TextInput } from "@strapi/design-system";
import { useFetchClient } from "@strapi/strapi/admin";
import { useIntl } from "react-intl";
import { decodeCloneChoice, encodeCloneChoice } from "../compatibility/clone-choice.mjs";

const CloneSetInput = forwardRef(function CloneSetInput({ target, name, value, onChange, disabled }, ref) {
  const { get } = useFetchClient();
  const { formatMessage } = useIntl();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery(
    ["clone-sets", target, query],
    async ({ pageParam = 1 }) => {
      const { data } = await get(`/content-manager/collection-types/${target}`, {
        params: new URLSearchParams({
          _q: query,
          page: String(pageParam),
          pageSize: "25",
          sort: "name:asc,documentId:asc",
        }).toString(),
      });
      return data;
    },
    {
      enabled: open && !disabled,
      retry: false,
      getNextPageParam: ({ pagination: { page, pageCount } }) => (page < pageCount ? page + 1 : undefined),
    }
  );
  return (
    <Combobox
      ref={ref}
      name={name}
      disabled={disabled}
      value={decodeCloneChoice(value) ?? ""}
      onOpenChange={setOpen}
      onInputChange={(event) => setQuery(event.currentTarget.value)}
      loading={open && isLoading}
      hasMoreItems={hasNextPage}
      onLoadMore={() => {
        if (hasNextPage && !isFetchingNextPage) fetchNextPage();
      }}
      noOptionsMessage={() =>
        formatMessage(
          isError
            ? { id: "app.components.Notifications.LoadingError", defaultMessage: "Could not load entries." }
            : { id: "app.components.EmptyStateLayout.content-document", defaultMessage: "No entries found." }
        )
      }
      onChange={(id) => onChange(name, encodeCloneChoice(id))}
      onClear={() => onChange(name, null)}
    >
      {data?.pages
        .flatMap((page) => page.results)
        .map((set) => (
          <ComboboxOption key={set.documentId} value={set.documentId} textValue={set.name || set.documentId}>
            {set.name || set.documentId}
          </ComboboxOption>
        ))}
    </Combobox>
  );
});

export default forwardRef(function DocumentPickerInput(
  { label, labelAction, hint, error, required, attribute, ...field },
  ref
) {
  const { origin, slug } = useParams();
  const cloneAssignment = origin && slug === "api::product.product" && field.name === "compatibilitySetRef";
  return (
    <Field.Root name={field.name} hint={hint} error={error} required={required}>
      <Field.Label action={labelAction}>{label}</Field.Label>
      {cloneAssignment ? (
        <CloneSetInput {...field} target={attribute.options.target} ref={ref} />
      ) : (
        <TextInput
          ref={ref}
          name={field.name}
          value={field.value ?? ""}
          disabled={field.disabled}
          onChange={(event) => field.onChange(field.name, event.currentTarget.value)}
        />
      )}
      <Field.Hint />
      <Field.Error />
    </Field.Root>
  );
});
