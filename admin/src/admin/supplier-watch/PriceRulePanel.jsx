import { useEffect, useState } from "react";
import { useIntl } from "react-intl";
import { Button, Field, Flex, NumberInput, SingleSelect, SingleSelectOption, Typography } from "@strapi/design-system";
import { useFetchClient, useNotification } from "@strapi/strapi/admin";
import { errorMessage, message } from "./price-rule-translations";

const PRODUCT_UID = "api::product.product";
const ROUNDINGS = ["whole", "up5", "up10", "none"];

const draftOf = (rule) => ({
  kind: rule?.kind ?? "none",
  markupPercent: rule?.markupPercent ?? undefined,
  markupAmount: rule?.markupAmount ?? undefined,
  fixedPrice: rule?.fixedPrice ?? undefined,
  rounding: rule?.rounding ?? "whole",
});

const payloadOf = (draft) => {
  if (draft.kind === "none") return null;
  if (draft.kind === "fixed") return { kind: "fixed", fixedPrice: draft.fixedPrice ?? null };
  return { kind: "markup", markupPercent: draft.markupPercent ?? null, markupAmount: draft.markupAmount ?? null, rounding: draft.rounding };
};

const signed = (value) => `${value < 0 ? "−" : "+"}${Math.abs(value)}`;

function useDescribe() {
  const { formatMessage } = useIntl();
  return (rule) => {
    if (rule.kind === "fixed") return formatMessage(message("describe.fixed"), { price: rule.fixedPrice });
    const parts = [];
    if (rule.markupPercent !== null) parts.push(`${signed(rule.markupPercent)}%`);
    if (rule.markupAmount !== null) parts.push(`${signed(rule.markupAmount)} грн`);
    const rounding = formatMessage(message(`rounding.${rule.rounding}`)).toLowerCase();
    return `${formatMessage(message("describe.markup"), { parts: parts.join(" ") })}, ${rounding}`;
  };
}

function NumberField({ name, label, value, onChange, disabled }) {
  return (
    <Field.Root name={name}>
      <Field.Label>{label}</Field.Label>
      <NumberInput value={value} onValueChange={onChange} disabled={disabled} step={1} />
    </Field.Root>
  );
}

function PriceRuleForm({ documentId }) {
  const { formatMessage } = useIntl();
  const describe = useDescribe();
  const { get, put } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [state, setState] = useState({ status: "loading" });
  const [draft, setDraft] = useState(draftOf(null));
  const [busy, setBusy] = useState(false);

  const show = (data) => {
    setState({ status: "ready", ...data });
    setDraft(draftOf(data.rule));
  };

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    get(`/supplier-watch/price-rule/${documentId}`)
      .then(({ data }) => active && show(data.data))
      .catch((error) => {
        console.error("Price rule", error?.response?.data?.error ?? error);
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [documentId, get]);

  if (state.status === "loading") return <Typography role="status">{formatMessage(message("loading"))}</Typography>;
  if (state.status === "error") return <Typography role="status">{formatMessage(message("error.load"))}</Typography>;

  const update = (field) => (value) => setDraft((current) => ({ ...current, [field]: value }));
  const disabled = busy || !state.canChange;

  const save = async () => {
    const rule = payloadOf(draft);
    setBusy(true);
    try {
      const { data } = await put(`/supplier-watch/price-rule/${documentId}`, { rule });
      show(data.data);
      toggleNotification({ type: "success", message: formatMessage(message(rule ? "saved" : "cleared")) });
    } catch (error) {
      const details = error?.response?.data?.error;
      console.error("Price rule", details ?? error);
      toggleNotification({ type: "danger", message: formatMessage(errorMessage(details?.code), { message: details?.message ?? "" }) });
    } finally {
      setBusy(false);
    }
  };

  const current = state.rule
    ? formatMessage(message("own"), { rule: describe(state.rule) })
    : state.inherited
      ? formatMessage(message(`inherited.${state.inherited.target}`), { name: state.inherited.targetName ?? state.inherited.targetDocumentId, rule: describe(state.inherited) })
      : formatMessage(message("supplier"));

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Typography variant="pi">{current}</Typography>
      {state.note && <Typography variant="pi">{state.note}</Typography>}
      <Field.Root name="priceRuleKind">
        <Field.Label>{formatMessage(message("kind"))}</Field.Label>
        <SingleSelect value={draft.kind} onChange={update("kind")} disabled={disabled}>
          {["none", "markup", "fixed"].map((kind) => (
            <SingleSelectOption key={kind} value={kind}>
              {formatMessage(message(`kind.${kind}`))}
            </SingleSelectOption>
          ))}
        </SingleSelect>
      </Field.Root>
      {draft.kind === "markup" && (
        <>
          <NumberField name="priceRuleMarkupPercent" label={formatMessage(message("markupPercent"))} value={draft.markupPercent} onChange={update("markupPercent")} disabled={disabled} />
          <NumberField name="priceRuleMarkupAmount" label={formatMessage(message("markupAmount"))} value={draft.markupAmount} onChange={update("markupAmount")} disabled={disabled} />
          <Field.Root name="priceRuleRounding">
            <Field.Label>{formatMessage(message("rounding"))}</Field.Label>
            <SingleSelect value={draft.rounding} onChange={update("rounding")} disabled={disabled}>
              {ROUNDINGS.map((rounding) => (
                <SingleSelectOption key={rounding} value={rounding}>
                  {formatMessage(message(`rounding.${rounding}`))}
                </SingleSelectOption>
              ))}
            </SingleSelect>
          </Field.Root>
        </>
      )}
      {draft.kind === "fixed" && (
        <NumberField name="priceRuleFixedPrice" label={formatMessage(message("fixedPrice"))} value={draft.fixedPrice} onChange={update("fixedPrice")} disabled={disabled} />
      )}
      <Button type="button" variant="secondary" onClick={save} disabled={disabled} loading={busy}>
        {formatMessage(message("save"))}
      </Button>
      <Typography variant="pi" textColor="neutral600">
        {formatMessage(message(state.canChange ? "hint" : "denied"))}
      </Typography>
    </Flex>
  );
}

// Keyed on the saved document only: while creating or cloning, the route id is not this product's.
export function PriceRulePanel({ model, document }) {
  const { formatMessage } = useIntl();
  if (model !== PRODUCT_UID || !document?.documentId) return null;
  return { title: formatMessage(message("title")), content: <PriceRuleForm documentId={document.documentId} /> };
}
