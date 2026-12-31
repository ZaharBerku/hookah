import { useEffect, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { Box, Button, Checkbox, Field, Flex, SingleSelect, SingleSelectOption, TextInput, Typography } from "@strapi/design-system";
import { canChangePrice } from "../../customer-account/price-permissions.mjs";
import { message } from "./translations.mjs";

const same = (a, b) => a.documentId === b.documentId && a.name === b.name;

export function PriceRulePanel({ result, busy, save }) {
  const { rule, categories, customer, canPercent, canAtCost } = result;
  const { formatMessage } = useIntl();
  const t = (key, values) => formatMessage(message(key), values);
  const [maximum, setMaximum] = useState(rule.mode === "at_cost");
  const [value, setValue] = useState(String(rule.percent));
  const [scope, setScope] = useState(rule.scope);
  const [selected, setSelected] = useState(rule.categories);
  const [confirming, setConfirming] = useState(false);
  const [checked, setChecked] = useState(false);
  const confirmation = useRef(null);
  const review = useRef(null);
  useEffect(() => {
    if (confirming) confirmation.current?.focus();
  }, [confirming]);

  const editable = canChangePrice(result, rule.mode, "off") || canChangePrice(result, rule.mode, "at_cost");
  const percentHint = !canPercent ? "percentPermission" : maximum ? "percentCleared" : "percentHint";
  const validPercent = /^(0|[1-9]\d?)$/.test(value);
  const unavailable = selected.filter((item) => !categories.some((category) => same(category, item)));
  const next = {
    mode: maximum ? "at_cost" : Number(value) ? "percent" : "off",
    percent: maximum ? 0 : Number(value), scope, categories: scope === "all" ? [] : selected,
  };
  const changed = rule.mode !== next.mode || rule.percent !== next.percent || rule.scope !== scope ||
    rule.categories.length !== next.categories.length || next.categories.some((item) => !rule.categories.some((c) => same(c, item)));
  const allowed = canChangePrice(result, rule.mode, next.mode);
  const valid = allowed && validPercent && (scope === "all" || (selected.length > 0 && !unavailable.length));
  const describe = (terms) => {
    const rate = terms.mode === "percent" ? terms.percent + "%" : t(terms.mode === "off" ? "off" : "maximum");
    const selection = terms.scope === "all" ? t("all") : terms.categories.map(({ name }) => t(name)).join(", ");
    return rate + " · " + selection;
  };
  const submit = () => save("set-price-rule", {
    customerId: customer.customerId, email: customer.email, expectedVersion: rule.version, ...next,
  });

  return (
    <Flex direction="column" alignItems="stretch" gap={4} background="neutral0" padding={5} hasRadius>
      <Typography tag="h2" variant="beta">{t("terms")}</Typography>
      {!confirming && <Typography>{t("currentTerms", { terms: describe(rule) })}</Typography>}
      <Typography textColor="neutral700">{t("reviewedOnly")}</Typography>
      {rule.mode === "at_cost" && !maximum && <Typography>{t("packing")}</Typography>}
      {!editable && <Typography>{t("readOnly")}</Typography>}
      {editable && (
        <Flex direction="column" alignItems="stretch" gap={4}>
          <Flex gap={5} wrap="wrap" alignItems="flex-start">
            <Box style={{ maxWidth: "23rem", minWidth: 0 }}>
              <Field.Root name="percent" hint={t(percentHint)} error={!validPercent && t("invalidPercent")}>
                <Field.Label>{t("percent")}</Field.Label>
                <TextInput autoComplete="off" inputMode="numeric" value={value} disabled={busy || maximum || !canPercent || confirming}
                  onChange={(event) => setValue(event.target.value)} />
                <Field.Hint />
                <Field.Error />
              </Field.Root>
            </Box>
            <Box style={{ flex: "1 1 25rem", maxWidth: "42rem", minWidth: 0 }}>
              <Field.Root name="scope">
                <Field.Label>{t("scope")}</Field.Label>
                <SingleSelect value={scope} onChange={setScope} disabled={busy || confirming}>
                  <SingleSelectOption value="all">{t("all")}</SingleSelectOption>
                  <SingleSelectOption value="categories">{t("categories")}</SingleSelectOption>
                </SingleSelect>
              </Field.Root>
            </Box>
          </Flex>
          {scope === "categories" && (
            <Flex direction="column" alignItems="flex-start" gap={3} role="group" aria-label={t("categories")}>
              {[...categories, ...unavailable].map((category) => {
                const retired = unavailable.includes(category);
                const chosen = selected.some((item) => same(item, category));
                return (
                  <Checkbox key={category.documentId + category.name} checked={chosen} disabled={busy || confirming}
                    onCheckedChange={(on) => setSelected(on === true
                      ? [...selected, category] : selected.filter((item) => !same(item, category)))}>
                    {t(category.name)}{retired && " · " + t("removed")}
                  </Checkbox>
                );
              })}
              {(!selected.length || !!unavailable.length) && (
                <Typography role="status" textColor="warning700">{t(unavailable.length ? "removeStale" : "selectCategory")}</Typography>
              )}
            </Flex>
          )}
          <Checkbox checked={maximum} disabled={!canAtCost || busy || confirming} onCheckedChange={(on) => {
            setMaximum(on === true);
            setValue("0");
          }}>{t("maximum")}</Checkbox>
          {!allowed && <Typography role="status" textColor="neutral700">{t("enableMaximum")}</Typography>}
        </Flex>
      )}
      {maximum && <Typography>{t("packing")}</Typography>}
      {editable && (
        <Flex direction="column" alignItems="flex-start" gap={3}>
          <Button ref={review} type="button" disabled={busy || !valid || !changed || confirming}
            onClick={() => setConfirming(true)}>{t("reviewTerms")}</Button>
          {confirming && (
            <Flex direction="column" alignItems="flex-start" gap={3}>
              <Typography ref={confirmation} tabIndex={-1} tag="h3" variant="delta">{t("confirmTerms")}</Typography>
              <Typography>{t("currentTerms", { terms: describe(rule) })}</Typography>
              <Typography fontWeight="bold">{t("newTerms", { terms: describe(next) })}</Typography>
              <Checkbox checked={checked} disabled={busy} onCheckedChange={(on) => setChecked(on === true)}>
                <span style={{ overflowWrap: "anywhere" }}>{t("checkLogin", { email: customer.email })}</span>
              </Checkbox>
              <Flex gap={3} wrap="wrap">
                <Button type="button" loading={busy} disabled={busy || !checked || !valid} onClick={submit}>{t("saveTerms")}</Button>
                <Button type="button" variant="tertiary" disabled={busy} onClick={() => {
                  setConfirming(false);
                  setChecked(false);
                  requestAnimationFrame(() => review.current?.focus());
                }}>{t("cancel")}</Button>
              </Flex>
            </Flex>
          )}
        </Flex>
      )}
    </Flex>
  );
}
