import { useState } from "react";
import { useIntl } from "react-intl";
import { Box, Button, Checkbox, Field, Flex, SingleSelect, SingleSelectOption, TextInput, Typography } from "@strapi/design-system";
import { message } from "./translations.mjs";

const proofs = ["correspondence", "payment", "cod_buyer"];
const rejection = ["insufficient", "conflict"];
const removal = ["wrong_owner", "withdrawn", "dispute"];

function Reason({ name, choices, value, onChange, disabled }) {
  const { formatMessage } = useIntl();
  return (
    <Field.Root name={name}>
      <Field.Label>{formatMessage(message("reason"))}</Field.Label>
      <SingleSelect placeholder={formatMessage(message("choose"))} value={value} onChange={onChange} disabled={disabled}>
        {choices.map((item) => <SingleSelectOption key={item} value={item}>{formatMessage(message(item))}</SingleSelectOption>)}
      </SingleSelect>
    </Field.Root>
  );
}

function Decision({ claim, busy, save, openOwner }) {
  const { formatMessage, formatDate } = useIntl();
  const t = (key) => formatMessage(message(key));
  const [selection, setSelection] = useState([]);
  const [reason, setReason] = useState("");
  const [number, setNumber] = useState("");
  const [missing, setMissing] = useState(false);
  const validNumber = /^[1-9]\d*$/.test(number) && Number.isSafeInteger(Number(number));
  const selected = claim.orders.filter((row) => selection.includes(row.documentId));
  const individual = selected.some((row) => row.individual);
  const approve = proofs.includes(reason);
  const allowProof = selected.length > 0 && !selected.some((row) => row.conflicts.includes("owned"));
  const version = { claimId: claim.claimId, expectedRevision: claim.revision };
  const submit = () => save("decide", {
    ...version, orderIds: selection, decision: approve ? "approve" : "reject", reason,
  });
  const lookup = async (event) => {
    event.preventDefault();
    if (!validNumber || busy) return;
    setMissing(false);
    const issue = await save("lookup", { ...version, number: Number(number) });
    if (issue === "legacyMissing") setMissing(true);
  };
  return (
    <Flex direction="column" alignItems="stretch" gap={4} background="neutral0" padding={5} hasRadius>
      <Typography tag="h2" variant="beta">{t("matches")}</Typography>
      <Typography>{t("accountCheck")}</Typography>
      <Typography>{t("evidence")}</Typography>
      <Typography textColor="neutral700">{t("caution")}</Typography>
      <Typography fontWeight="bold">{t(claim.orders.length ? "select" : "noMatch")}</Typography>
      {claim.orders.map((row) => {
        const checked = selection.includes(row.documentId);
        const disabled = !checked && selection.length > 0 && (individual || row.individual);
        const label = ["№" + row.number, row.createdAt && formatDate(row.createdAt, { timeZone: "Europe/Kyiv" }),
          row.name, row.lastName, row.phone].filter(Boolean).join(" ");
        return (
          <Flex key={row.documentId} direction="column" alignItems="flex-start" gap={2} paddingTop={2} paddingBottom={2}>
            <Checkbox
              checked={checked}
              disabled={busy || disabled}
              onCheckedChange={(on) => {
                setReason("");
                setSelection(on === true ? [...selection, row.documentId] : selection.filter((id) => id !== row.documentId));
              }}
            >
              <span style={{ overflowWrap: "anywhere" }}>{label}</span>
            </Checkbox>
            {row.individual && (
              <Typography textColor="warning700">{[t("individual"), ...row.conflicts.map(t)].join(" · ")}</Typography>
            )}
            {row.ownerId && (
              <Button type="button" variant="secondary" disabled={busy} onClick={() => openOwner(row.ownerId)}>
                {formatMessage(message("openOwner"), { number: row.number })}
              </Button>
            )}
          </Flex>
        );
      })}
      {(selection.length > 0 || !claim.orders.length) && (
        <Flex direction="column" alignItems="stretch" gap={3}>
          {selection.length > 0 && (
            <Typography fontWeight="bold">{t("selected")} {selected.map((row) => "№" + row.number).join(", ")}</Typography>
          )}
          <Reason name="evidence" choices={allowProof ? [...proofs, ...rejection] : rejection}
            value={reason} onChange={setReason} disabled={busy} />
          <Box>
            <Button type="button" disabled={!reason || busy} onClick={submit} variant={approve ? "default" : "secondary"}>
              {t(approve ? "approve" : selection.length ? "reject" : "close")}
            </Button>
          </Box>
        </Flex>
      )}
      <form onSubmit={lookup}>
        <Flex alignItems="flex-end" gap={3} wrap="wrap">
          <Box style={{ flex: "1 1 24rem", minWidth: 0 }}>
            <Field.Root name="legacyNumber" error={missing && t("legacyMissing")}>
              <Field.Label>{t("legacyNumber")}</Field.Label>
              <TextInput value={number} inputMode="numeric" autoComplete="off" disabled={busy}
                onChange={(event) => { setMissing(false); setNumber(event.target.value.trim()); }} />
              <Field.Error role="alert" />
            </Field.Root>
          </Box>
          <Button type="submit" size="L" variant="secondary" disabled={busy || !validNumber}>{t("lookup")}</Button>
        </Flex>
      </form>
    </Flex>
  );
}

function Granted({ orders, busy, save }) {
  const { formatMessage, formatDate } = useIntl();
  const t = (key) => formatMessage(message(key));
  const [selected, setSelected] = useState(null);
  const [reason, setReason] = useState("");
  return (
    <Flex direction="column" alignItems="stretch" gap={4} background="neutral0" padding={5} hasRadius>
      <Typography tag="h2" variant="beta">{t("granted")}</Typography>
      {!orders.length && <Typography>{t("noOrders")}</Typography>}
      {orders.map(({ documentId, number, createdAt, source, revision }) => (
        <Flex key={documentId} wrap="wrap" justifyContent="space-between" gap={3}>
          <Typography>
            {["№" + number, createdAt && formatDate(createdAt, { timeZone: "Europe/Kyiv" }), t(source === "attached" ? "attach" : source)].filter(Boolean).join(" · ")}
          </Typography>
          {selected === documentId ? (
            <Flex alignItems="flex-end" wrap="wrap" gap={3}>
              <Reason name="revoke" choices={removal} value={reason} onChange={setReason} disabled={busy} />
              <Button type="button" variant="danger" disabled={!reason || busy}
                onClick={() => save("revoke", { orderId: documentId, expectedRevision: revision, reason })}>
                {t("confirm")}
              </Button>
              <Button variant="tertiary" disabled={busy} onClick={() => setSelected(null)}>{t("cancel")}</Button>
            </Flex>
          ) : (
            <Button variant="danger-light" disabled={busy} onClick={() => { setReason(""); setSelected(documentId); }}>
              {t("revoke")}
            </Button>
          )}
        </Flex>
      ))}
    </Flex>
  );
}

export function ClaimsPanel({ result, busy, save, openOwner }) {
  const { formatMessage } = useIntl();
  return (
    <>
      {result.claim?.paused ? (
        <Typography role="status">{formatMessage(message("claimsPaused"))}</Typography>
      ) : result.claim ? (
        <Decision claim={result.claim} busy={busy} save={save} openOwner={openOwner} />
      ) : !result.customer.blocked && !result.customer.unconfirmed && <Typography>{formatMessage(message("noClaim"))}</Typography>}
      <Granted orders={result.orders} busy={busy} save={save} />
    </>
  );
}
