import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { Box, Button, Field, Flex, TextInput, Typography } from "@strapi/design-system";
import { Layouts, Page, useFetchClient, useRBAC } from "@strapi/strapi/admin";
import { ClaimsPanel } from "./ClaimsPanel";
import { EligibilityPanel } from "./EligibilityPanel";
import { PriceRulePanel } from "./PriceRulePanel";
import { message, problem } from "./translations.mjs";

const permissions = ["read", "archive", "eligibility"].map((name) => ({ action: "admin::customer-account." + name }));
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
      {customer.unconfirmed && <Typography textColor="warning700">{formatMessage(message("unconfirmed"))}</Typography>}
    </Flex>
  );
}

function Directory({ canReview, canReviewProducts }) {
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
  const [notice, setNotice] = useState(null);
  const inactiveHint = useId();
  const focusResult = useRef(false);
  const focusNotice = (element) => {
    if (!element || !focusResult.current) return;
    focusResult.current = false;
    if (document.activeElement === document.body) element.focus();
  };
  const focusSearch = useCallback((input) => {
    if (input && error === "inactive" && document.activeElement === document.body) input.focus();
  }, [error]);

  useEffect(() => {
    if (!filter) return;
    let active = true;
    const op = selected?.pricing ? "price-rule" : selected ? "detail" :
      filter.products ? "eligibility" : filter.query ? "search" : "claims";
    const data = selected ? { customerId: selected.customerId } : filter;
    post("/customers/" + op, data).then(
      ({ data }) => { if (active) setResult(data.data); },
      (failure) => {
        if (!active) return;
        const issue = problem(failure);
        if (op === "price-rule" && issue === "changed") {
          show(null);
          setError("inactive");
        } else setError(issue);
      }
    );
    return () => { active = false; };
  }, [filter, selected, post, refresh]);

  const show = (nextFilter, customer = null) => {
    setError(null);
    setNotice(null);
    setResult(null);
    setSelected(customer);
    setFilter(nextFilter);
    setRefresh((current) => current + 1);
  };
  const save = async (operation, input, trigger) => {
    if (saving) return;
    focusResult.current = operation === "set-eligibility" && trigger === document.activeElement;
    setSaving(true);
    setNotice(null);
    try {
      await post("/customers/" + operation, input);
      const lastGrant = operation === "revoke" && result.customer.unconfirmed && result.orders.length === 1;
      show(filter, lastGrant ? selected.previous : selected);
      setNotice("saved");
    } catch (failure) {
      const issue = problem(failure);
      if (operation === "lookup" && issue === "legacyMissing") return issue;
      if (issue === "changed" && (selected?.pricing || filter.products)) {
        show(filter, selected);
        setNotice("priceChanged");
      } else {
        setResult(null);
        setError(issue);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flex direction="column" alignItems="stretch" gap={5} paddingBottom={8}>
      {filter?.products ? (
        <Flex justifyContent="flex-end">
          <Button variant="tertiary" disabled={saving} onClick={() => show(input.trim() ? { query: input.trim(), page: 1 } : null)}>
            {t("backCustomers")}
          </Button>
        </Flex>
      ) : selected ? (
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
                <TextInput ref={focusSearch} aria-describedby={error === "inactive" ? inactiveHint : undefined}
                  autoComplete="off" value={input} onChange={(event) => setInput(event.target.value)} />
              </Field.Root>
            </Box>
            <Button type="submit" size="L" disabled={!input.trim()}>{t("search")}</Button>
            {canReviewProducts && (
              <Button type="button" size="L" variant="secondary" onClick={() => show({ products: true, reviewed: true, page: 1 })}>
                {t("products")}
              </Button>
            )}
            {canReview && <Button type="button" size="L" variant="secondary" onClick={() => show({ page: 1 })}>{t("requests")}</Button>}
          </Flex>
        </form>
      )}
      {notice === "saved" && <Typography ref={focusNotice} tabIndex={-1} role="status" textColor="success700">{t("saved")}</Typography>}
      {notice === "priceChanged" && result && (
        <Typography ref={focusNotice} tabIndex={-1} role="alert" textColor="warning700">{t("priceChanged")}</Typography>
      )}
      {error === "inactive" ? (
        <Typography id={inactiveHint} role="alert" textColor="warning700">{t("inactive")}</Typography>
      ) : error ? (
        <Flex gap={3} wrap="wrap">
          <Typography ref={focusNotice} tabIndex={-1} role="alert" textColor="danger600">{t(error)}</Typography>
          <Button variant="secondary" onClick={() => show(filter, selected)}>{t("retry")}</Button>
        </Flex>
      ) : filter && !result && <Typography role="status">{t("load")}</Typography>}
      {filter?.products ? (
        <EligibilityPanel result={result} filter={filter} busy={saving} save={save} show={show} />
      ) : result && (selected?.pricing ? (
        <PriceRulePanel result={result} busy={saving} save={save} />
      ) : selected ? (
        <ClaimsPanel result={result} busy={saving} save={save}
          openOwner={(customerId) => show(filter, { customerId, previous: selected })} />
      ) : (
        <Flex direction="column" alignItems="stretch" gap={3}>
          <Typography tag="h2" variant="beta">{t(filter.query ? "results" : "requests")}</Typography>
          {!result.customers.length && <Typography>{t(!filter.query ? "empty" : result.canReview ? "none" : "activeNone")}</Typography>}
          {result.customers.map((customer) => (
            <Flex key={customer.customerId} wrap="wrap" gap={3} justifyContent="space-between" background="neutral0" padding={4} hasRadius>
              <Customer customer={customer} />
              {customer.requestedAt && <Typography>{formatDate(customer.requestedAt, { timeZone: "Europe/Kyiv" })}</Typography>}
              <Flex wrap="wrap" gap={3}>
                {!customer.blocked && (
                  <Button variant="secondary" onClick={() => show(filter, { ...customer, pricing: true })}>
                    {t("terms")}
                  </Button>
                )}
                {canReview && result.canReview && <Button variant="secondary" onClick={() => show(filter, customer)}>{t("open")}</Button>}
              </Flex>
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
        <Directory canReview={allowedActions.canArchive} canReviewProducts={allowedActions.canEligibility} />
      </Layouts.Content>
    </Page.Main>
  );
}
