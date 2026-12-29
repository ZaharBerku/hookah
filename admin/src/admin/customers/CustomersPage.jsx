import { useEffect, useState } from "react";
import { useIntl } from "react-intl";
import { Box, Button, Field, Flex, TextInput, Typography } from "@strapi/design-system";
import { Layouts, Page, useFetchClient, useRBAC } from "@strapi/strapi/admin";
import { ClaimsPanel } from "./ClaimsPanel";
import { message, problem } from "./translations.mjs";

const permissions = [{ action: "admin::customer-account.read" }, { action: "admin::customer-account.archive" }];
const heading = { overflowWrap: "anywhere" };

function Customer({ customer }) {
  const { formatMessage } = useIntl();
  return (
    <Flex direction="column" alignItems="flex-start" gap={1} style={{ minWidth: 0 }}>
      <Typography fontWeight="bold" style={heading}>{customer.email}</Typography>
      <Typography textColor="neutral700" style={heading}>
        {[customer.name, customer.lastName, customer.phone].filter(Boolean).join(" ")}
      </Typography>
      {customer.blocked && <Typography textColor="warning700">{formatMessage(message("blocked"))}</Typography>}
    </Flex>
  );
}

function Directory({ canReview }) {
  const { formatMessage, formatDate } = useIntl();
  const t = (key) => formatMessage(message(key));
  const { post } = useFetchClient();
  const [input, setInput] = useState("");
  const [filter, setFilter] = useState(canReview ? { page: 1 } : null);
  const [selected, setSelected] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!filter) return;
    let active = true;
    const op = selected ? "detail" : filter.query ? "search" : "claims";
    const data = selected ? { customerId: selected.customerId } : filter;
    post("/customers/" + op, data).then(
      ({ data }) => { if (active) setResult(data.data); },
      (failure) => { if (active) setError(problem(failure)); }
    );
    return () => { active = false; };
  }, [filter, selected, post, refresh]);

  const show = (nextFilter, customer = null) => {
    setError(null);
    setSaved(false);
    setResult(null);
    setSelected(customer);
    setFilter(nextFilter);
    setRefresh((current) => current + 1);
  };
  const save = async (operation, input) => {
    if (saving) return;
    setSaving(true);
    setSaved(false);
    try {
      await post("/customers/" + operation, input);
      show(filter, selected);
      setSaved(true);
    } catch (failure) {
      setResult(null);
      setError(problem(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flex direction="column" alignItems="stretch" gap={5} paddingBottom={8}>
      {selected ? (
        <Flex wrap="wrap" gap={4} justifyContent="space-between">
          {result && <Customer customer={result.customer} />}
          <Button variant="tertiary" disabled={saving} onClick={() => show(filter, selected.previous)}>
            {t(selected.previous ? "backToRequest" : "back")}
          </Button>
        </Flex>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); if (input.trim()) show({ query: input.trim(), page: 1 }); }}>
          <Flex alignItems="flex-end" gap={3} wrap="wrap">
            <Box style={{ flex: "1 1 28rem", minWidth: 0 }}>
              <Field.Root name="customer">
                <Field.Label>{t("searchLabel")}</Field.Label>
                <TextInput autoComplete="off" value={input} onChange={(event) => setInput(event.target.value)} />
              </Field.Root>
            </Box>
            <Button type="submit" size="L" disabled={!input.trim()}>{t("search")}</Button>
            {canReview && <Button type="button" size="L" variant="secondary" onClick={() => show({ page: 1 })}>{t("requests")}</Button>}
          </Flex>
        </form>
      )}
      {saved && <Typography role="status" textColor="success700">{t("saved")}</Typography>}
      {error ? (
        <Flex gap={3} wrap="wrap">
          <Typography role="alert" textColor="danger600">{t(error)}</Typography>
          <Button variant="secondary" onClick={() => show(filter, selected)}>{t("retry")}</Button>
        </Flex>
      ) : filter && !result && <Typography role="status">{t("load")}</Typography>}
      {result && (selected ? (
        <ClaimsPanel result={result} busy={saving} save={save}
          openOwner={(customerId) => show(filter, { customerId, previous: selected })} />
      ) : (
        <Flex direction="column" alignItems="stretch" gap={3}>
          <Typography tag="h2" variant="beta">{t(filter.query ? "results" : "requests")}</Typography>
          {!result.customers.length && <Typography>{t(filter.query ? "none" : "empty")}</Typography>}
          {result.customers.map((customer) => (
            <Flex key={customer.customerId} wrap="wrap" gap={3} justifyContent="space-between" background="neutral0" padding={4} hasRadius>
              <Customer customer={customer} />
              {customer.requestedAt && <Typography>{formatDate(customer.requestedAt, { timeZone: "Europe/Kyiv" })}</Typography>}
              {canReview && result.canReview && <Button variant="secondary" onClick={() => show(filter, customer)}>{t("open")}</Button>}
            </Flex>
          ))}
          <Flex gap={3}>
            {filter.page > 1 && <Button variant="tertiary" onClick={() => show({ ...filter, page: filter.page - 1 })}>{t("previous")}</Button>}
            {result.more && <Button variant="tertiary" onClick={() => show({ ...filter, page: filter.page + 1 })}>{t("next")}</Button>}
          </Flex>
        </Flex>
      ))}
    </Flex>
  );
}

export default function CustomersPage() {
  const { formatMessage } = useIntl();
  const { allowedActions, isLoading } = useRBAC(permissions);
  if (isLoading) return <Page.Loading />;
  if (!allowedActions.canRead) return <Page.NoPermissions />;
  return (
    <Page.Main>
      <Layouts.Header title={formatMessage(message("title"))} />
      <Layouts.Content>
        <Directory canReview={allowedActions.canArchive} />
      </Layouts.Content>
    </Page.Main>
  );
}
