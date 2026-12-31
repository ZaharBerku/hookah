import { useState } from "react";
import { Button, Field, Flex, SingleSelect, SingleSelectOption, TextInput, Typography } from "@strapi/design-system";
import { packingDraft, packingInput } from "./order-form.mjs";

export function OrderPacking({ view, disabled, editing, setEditing, submit, print, t }) {
  const { packing, money } = view;
  const { lines, parcels, proposedTotalKop, state } = packing;
  const [draft, setDraft] = useState([]);
  const input = editing && packingInput(lines, draft);
  const update = (id, patch) => setDraft((current) => current.map((parcel) =>
    parcel.parcelId === id ? { ...parcel, ...patch } : parcel));
  const field = (key, label, value, onChange, inputMode) => (
    <Field.Root key={key} name={"parcel-" + key}>
      <Field.Label>{label}</Field.Label>
      <TextInput inputMode={inputMode} value={value} disabled={disabled} autoComplete="off"
        onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
        onChange={(event) => onChange(event.target.value)} />
    </Field.Root>
  );
  const notice = packing.reconcile ? "reconcile" : packing.reminder ? "reminder" :
    state === "change" ? "change" : state === "decline" ? "declined" :
    packing.checked ? "checked" : packing.canCheck ? "verifyContents" : null;
  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Typography tag="h3" variant="delta">{t("parcels")}</Typography>
      <Typography>{t("goods")} · {print(money.goodsKop)}</Typography>
      {packing.personal && money.packingKop != null && <Typography>
        {t(money.packingState === "estimated" ? "estimate" : "charge")} · {print(money.packingKop)}
      </Typography>}
      {proposedTotalKop != null && <Typography role="status" fontWeight="bold">
        {t("proposed")} · {print(proposedTotalKop)}
      </Typography>}
      {notice && <Typography role="status">{t(notice)}</Typography>}
      {!editing && parcels.map(({ parcelId, allocations, paidBy, costKop }, i) => (
        <Flex key={parcelId} direction="column" alignItems="stretch" gap={1}>
          <Typography fontWeight="bold">{t("parcel")} {i + 1} · {t(paidBy)} · {print(costKop)}</Typography>
          {allocations.map(({ lineId, quantity }) => (
            <Typography key={lineId}>{lines.find((line) => line.lineId === lineId)?.name} × {quantity}</Typography>
          ))}
        </Flex>
      ))}
      {editing ? <>
        <Typography textColor="neutral700">{t("allocate")}</Typography>
        {draft.map(({ parcelId, quantities, cost, paidBy }, i) => (
          <Flex key={parcelId} direction="column" alignItems="stretch" gap={2}>
            <Typography tag="h4" fontWeight="bold">{t("parcel")} {i + 1}</Typography>
            {lines.map(({ lineId, name, quantity, chargeable }) =>
              field(parcelId + "-" + lineId, name + " (×" + quantity + ")" + (chargeable ? " · " + t("atCost") : ""),
                quantities[lineId] ?? "", (value) => update(parcelId, { quantities: { ...quantities, [lineId]: value } }), "numeric"))}
            <Field.Root name={"payer-" + parcelId}>
              <Field.Label>{t("payer")}</Field.Label>
              <SingleSelect value={paidBy} disabled={disabled} onChange={(next) => update(parcelId, { paidBy: next })}>
                {["store", "carrier"].map((key) => <SingleSelectOption key={key} value={key}>{t(key)}</SingleSelectOption>)}
              </SingleSelect>
            </Field.Root>
            {field(parcelId + "-cost", t("parcelCost"), cost, (value) => update(parcelId, { cost: value }), "decimal")}
            {draft.length > 1 && <Button type="button" variant="tertiary" disabled={disabled}
              onClick={() => setDraft(draft.filter((item) => item.parcelId !== parcelId))}>{t("removeParcel")}</Button>}
          </Flex>
        ))}
        <Button type="button" variant="secondary" disabled={disabled || draft.length >= 99}
          onClick={() => setDraft([...draft, ...packingDraft({ lines: [], parcels: [] })])}>{t("addParcel")}</Button>
        {!input && <Typography role="status">{t("invalidParcels")}</Typography>}
        <Button type="button" disabled={!input || disabled}
          onClick={() => submit("recordPacking", input)}>{t("recordPacking")}</Button>
        <Button type="button" variant="tertiary" disabled={disabled} onClick={() => setEditing(false)}>{t("cancel")}</Button>
      </> : <>
        {packing.canEdit && <Button type="button" variant="secondary" disabled={disabled}
          onClick={() => { setDraft(packingDraft(packing)); setEditing(true); }}>{t("editPacking")}</Button>}
        {packing.canCheck && <Button type="button" disabled={disabled}
          onClick={() => submit("checkContents")}>{t("checkContents")}</Button>}
        {packing.canWithdraw && <Button type="button" variant="secondary" disabled={disabled}
          onClick={() => submit("withdrawProposal")}>{t("withdrawProposal")}</Button>}
      </>}
    </Flex>
  );
}
