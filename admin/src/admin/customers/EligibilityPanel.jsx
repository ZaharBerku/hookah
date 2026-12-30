import { useId, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { Box, Button, Field, Flex, TextInput, Typography } from "@strapi/design-system";
import { message } from "./translations.mjs";

function ProductDecision({ product, busy, save }) {
  const { formatMessage } = useIntl();
  const t = (key, values) => formatMessage(message(key), values);
  const [choice, setChoice] = useState(null);
  const focus = useRef(null);
  const hint = useId();
  const focusOnMount = (target) => (element) => {
    if (element && focus.current === target) {
      focus.current = null;
      element.focus();
    }
  };
  const choose = (action) => {
    focus.current = action ? "question" : choice;
    setChoice(action);
  };
  const { productDocumentId, name, compositeId, category, version, reviewKey, decision, canApprove, eligible } = product;
  const categoryName = ["hookah", "coal", "accessory", "bong", "pod", "tobacco"].includes(category) ? t(category) : category;
  const stale = decision === "approved" && !eligible;
  const actions = [];
  if (canApprove && !eligible) actions.push("approved");
  if (canApprove && decision !== "restricted") actions.push("restricted");
  if (version && decision !== "revoked") actions.push("revoked");
  return (
    <Flex direction="column" alignItems="stretch" gap={3} background="neutral0" padding={4} hasRadius>
      <Typography tag="h3" variant="delta" style={{ overflowWrap: "anywhere" }}>{name}</Typography>
      {product.nameRu && product.nameRu !== name && (
        <Typography lang="ru" style={{ overflowWrap: "anywhere" }}>{product.nameRu}</Typography>
      )}
      <Typography style={{ overflowWrap: "anywhere" }}>{[categoryName, compositeId].filter(Boolean).join(" · ")}</Typography>
      {product.modelDocumentId && (
        <Typography textColor="neutral700" style={{ overflowWrap: "anywhere" }}>
          {t("modelId", { id: product.modelDocumentId })}
        </Typography>
      )}
      <Typography textColor={eligible ? "success700" : "neutral700"}>{t(stale ? "staleProduct" : "decision_" + decision)}</Typography>
      {product.costIssue && <Typography textColor="warning700">{t("cost_" + product.costIssue)}</Typography>}
      {!canApprove && <Typography textColor="warning700">{t("cannotApprove")}</Typography>}
      {choice ? (
        <Flex direction="column" alignItems="flex-start" gap={3}>
          <Typography ref={focusOnMount("question")} tabIndex={-1} tag="h4" fontWeight="bold"
            aria-describedby={choice === "approved" ? hint : undefined} style={{ overflowWrap: "anywhere" }}>
            {t("confirmProduct", { sku: compositeId, decision: t("action_" + choice) })}
          </Typography>
          {choice === "approved" && <Typography id={hint}>{t("verifyProduct")}</Typography>}
          <Flex gap={3} wrap="wrap">
            <Button type="button" disabled={busy} onClick={(event) => save("set-eligibility", {
              productDocumentId, expectedVersion: version, reviewKey, decision: choice,
            }, event.currentTarget)}>{t(choice === "approved" ? "approveProduct" : "saveProduct")}</Button>
            <Button type="button" variant="tertiary" disabled={busy} onClick={() => choose(null)}>{t("cancel")}</Button>
          </Flex>
        </Flex>
      ) : (
        <Flex gap={3} wrap="wrap">
          {actions.map((action) => (
            <Button key={action} ref={focusOnMount(action)} type="button" variant="secondary" disabled={busy} onClick={() => choose(action)}
              aria-label={t("action_" + action) + " " + compositeId}>{t("action_" + action)}</Button>
          ))}
        </Flex>
      )}
    </Flex>
  );
}

export function EligibilityPanel({ result, filter, busy, save, show }) {
  const { formatMessage } = useIntl();
  const t = (key) => formatMessage(message(key));
  const [input, setInput] = useState("");
  const run = (values) => show({ products: true, page: 1, ...values });
  return (
    <Flex direction="column" gap={4} alignItems="stretch">
      <Typography tag="h2" variant="beta">{t("products")}</Typography>
      <Typography>{t("productHint")}</Typography>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (input.trim() && !busy) run({ query: input.trim() });
      }}>
        <Flex gap={3} wrap="wrap" alignItems="flex-end">
          <Box style={{ flex: "1 1 25rem", minWidth: 0 }}>
            <Field.Root name="sku">
              <Field.Label>{t("productSearch")}</Field.Label>
              <TextInput autoComplete="off" value={input} disabled={busy} onChange={(event) => setInput(event.target.value)} />
            </Field.Root>
          </Box>
          <Button type="submit" size="L" disabled={busy || !input.trim()}>{t("findProduct")}</Button>
          <Button type="button" size="L" variant="secondary" disabled={busy}
            onClick={() => { setInput(""); run({ reviewed: true }); }}>{t("reviewed")}</Button>
        </Flex>
      </form>
      {result && (
        <>
          <Typography fontWeight="bold">{t(filter.reviewed ? "reviewed" : "results")}</Typography>
          {!result.products.length && <Typography role="status">{t(filter.reviewed ? "noReviews" : "noProducts")}</Typography>}
          {result.products.map((product) => (
            <ProductDecision key={product.productDocumentId} product={product} save={save} busy={busy} />
          ))}
          <Flex gap={3}>
            {filter.page > 1 && <Button disabled={busy} variant="tertiary" onClick={() => show({ ...filter, page: filter.page - 1 })}>{t("previous")}</Button>}
            {result.more && <Button disabled={busy} variant="tertiary" onClick={() => show({ ...filter, page: filter.page + 1 })}>{t("next")}</Button>}
          </Flex>
        </>
      )}
    </Flex>
  );
}
