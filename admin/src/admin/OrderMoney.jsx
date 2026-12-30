import { useCallback, useEffect, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { useDispatch } from "react-redux";
import { styled } from "styled-components";
import { Button, Field, Flex, SingleSelect, SingleSelectOption, TextInput, Typography } from "@strapi/design-system";
import { adminApi, useFetchClient, useForm, useRBAC } from "@strapi/strapi/admin";
import { orderAmountKop, paymentIssue, refundBalances } from "./order-form.mjs";
import { OrderPacking } from "./OrderPacking";
import { orderMessage } from "./order-translations";

const permissions = [{ action: "admin::customer-account.payments" }];
const operations = ["payment", "refund", "packingCost", "undoRefund", "undoPayment"];
const endpoint = "/customers/order-money";

const PaymentFields = styled(Flex)`
  width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;

  & :is(div, label, input, button, span) {
    min-width: 0;
  }

  & input, & button, & [role="combobox"] {
    max-width: 100%;
  }

  & button, & [role="combobox"] {
    height: auto;
    min-height: 3.2rem;
  }

  & [role="combobox"] {
    width: 100%;
    gap: 0.8rem;
    padding-inline: 0.8rem;
  }

  & [role="combobox"] > span:last-child {
    flex-shrink: 0;
  }

  & button, & button span, & [role="combobox"] span, & label {
    white-space: normal;
    overflow-wrap: anywhere;
  }
`;

function Settlement({ documentId, revision }) {
  const { formatMessage, formatNumber } = useIntl();
  const t = (key) => formatMessage(orderMessage("money." + key));
  const { post } = useFetchClient();
  const dispatch = useDispatch();
  const modified = useForm("Settlement", (state) => state.modified);
  const [loaded, setLoaded] = useState();
  const view = loaded?.revision === revision ? loaded?.view : undefined;
  const [readStatus, setReadStatus] = useState("loading");
  const [refresh, setRefresh] = useState(0);
  const latestRead = useRef();
  const [verification, setVerification] = useState();
  const [denied, setDenied] = useState(false);
  const [kind, setKind] = useState("payment");
  const [amount, setAmount] = useState("");
  const [packing, setPacking] = useState("");
  const [refundKind, setRefundKind] = useState();
  const [notice, setNotice] = useState();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [review, setReview] = useState(null);
  const print = (kop) => kop == null ? t("unknown") : formatNumber(kop / 100, { style: "currency", currency: "UAH" });

  const read = useCallback((checking = false) => {
    if (denied) return;
    const request = { documentId };
    latestRead.current = request;
    setReadStatus(checking ? "checking" : "loading");
    setEditing(false);
    setReview(null);
    setRefundKind(undefined);
    setPacking("");
    post(endpoint, { documentId }).then(
      ({ data }) => {
        if (request !== latestRead.current) return;
        setLoaded({ revision, view: data.data });
        setReadStatus("ready");
        setNotice((previous) => previous === "saved" ? previous : null);
        if (checking) setVerification(undefined);
      },
      (error) => {
        if (latestRead.current?.documentId !== documentId) return;
        if (paymentIssue(error) === "hidden") {
          setLoaded(undefined);
          setDenied(true);
          setNotice(null);
        } else if (request === latestRead.current) {
          setLoaded(undefined);
          setReadStatus("failed");
        }
      }
    );
  }, [post, documentId, revision, denied]);

  useEffect(() => {
    read();
    return () => { latestRead.current = undefined; };
  }, [read, refresh]);

  if (denied) return null;
  const reload = () => {
    setReadStatus("loading");
    setLoaded(undefined);
    setRefresh((count) => count + 1);
  };
  if (!view || verification) return (
    <Flex direction="column" alignItems="stretch" gap={2}>
      {notice === "saved" && <Typography role="status" textColor="success700">{t("saved")}</Typography>}
      {verification && <Typography role="alert" textColor="danger600">{t(verification)}</Typography>}
      {readStatus === "failed" && <Typography role="alert" textColor="danger600">{t("readFailed")}</Typography>}
      {readStatus === "failed" || (verification && readStatus !== "checking")
        ? <Button variant="secondary" type="button" onClick={() => read(!!verification)}>{t("reload")}</Button>
        : <Typography role="status">{t("loading")}</Typography>}
    </Flex>
  );
  const { money } = view;
  const undo = kind.startsWith("undo");
  const amountKop = orderAmountKop(amount);
  const choosing = kind === "refund" && view.refundChoice;
  const balances = choosing && refundBalances(view, amountKop);
  const packingKop = packing.trim() ? orderAmountKop(packing) : undefined;
  const changeAmount = (value) => {
    if (choosing) {
      setRefundKind(undefined);
      setPacking("");
    }
    setAmount(value);
  };
  const byParcel = view.packing?.personal || view.packing?.parcels.length;
  const held = view.paymentHeld;
  const validAmount = kind === "payment" && held ? false : undo ? kind === "undoRefund" ? money.refundedKop > 0 : money.paidKop > 0 && !money.refundedKop
    : amountKop !== null && (kind === "packingCost" || (amountKop > 0 &&
      (kind === "payment" ? amountKop <= money.collectibleKop : amountKop <= money.netReceivedKop &&
        (packingKop === undefined || (packingKop !== null && packingKop <= amountKop)))));
  const valid = validAmount && (!choosing || (balances && !!refundKind));
  const select = (next) => {
    setRefundKind(undefined);
    setKind(next);
    setAmount("");
    setPacking("");
    setNotice(null);
  };
  const save = async (command) => {
    if (!command || busy || modified) return;
    setBusy(true);
    try {
      const { data } = await post(endpoint, command);
      if (view.packing || !data.data.money) {
        setEditing(false);
        reload();
      } else setLoaded({ revision, view: data.data });
      select("payment");
      setNotice("saved");
    } catch (error) {
      const issue = paymentIssue(error);
      if (issue !== "invalid") {
        select("payment");
        setLoaded(undefined);
        if (issue === "hidden") setDenied(true);
        else setVerification(issue);
      } else setNotice(issue);
      return;
    } finally {
      setReview(null);
      setBusy(false);
    }
    dispatch(adminApi.util.invalidateTags([{ type: "Document", id: "api::order.order_" + documentId }]));
  };
  const numbers = [
    ["agreed", money.collectibleKop === null ? null : money.totalKop],
    ["received", money.paidKop], ["returned", money.refundedKop],
    ...(money.refundedKop ? [["returnedGoods", money.refundedGoodsKop], ["returnedPacking", money.refundedPackingKop],
      ["returnedAdjustment", money.refundedKop - money.refundedGoodsKop - money.refundedPackingKop]] : []),
    ["held", money.netReceivedKop], [money.awaitingPaymentVerification ? "unverified" : "due", money.collectibleKop],
    ["refundDue", money.refundDueKop], ["cost", view.packingCostKop],
  ];
  const field = (key, value, update) => (
    <Field.Root name={"orderMoney-" + key}>
      <Field.Label>{t(key)}</Field.Label>
      <TextInput inputMode="decimal" autoComplete="off" value={value} disabled={busy || !!review}
        onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
        onChange={(event) => { update(event.target.value); setNotice(null); }} />
    </Field.Root>
  );
  return (
    <PaymentFields direction="column" alignItems="stretch" gap={3}>
      <Typography tag="h3" variant="delta">{t("title")}</Typography>
      <Flex tag="dl" direction="column" alignItems="stretch" gap={1}>
        {numbers.map(([label, value]) => (
          <Flex tag="div" key={label} justifyContent="space-between" gap={1} wrap="wrap">
            <Typography tag="dt" textColor="neutral700">{t(label)}</Typography>
            <Typography tag="dd" fontWeight="bold">{label === "agreed" && value == null ? t("notAgreed") : print(value)}</Typography>
          </Flex>
        ))}
      </Flex>
      {money.awaitingPaymentVerification && <Typography role="status">{t("verify")}</Typography>}
      {notice && <Typography role="status" textColor={notice === "saved" ? "success700" : "danger600"}>{t(notice)}</Typography>}
      {view.packing && !editing && !review && <Button type="button" variant="tertiary" disabled={busy} onClick={reload}>{t("reload")}</Button>}
      {view.packing && <OrderPacking key={view.revision} view={view} disabled={modified || busy || !!review}
        editing={editing} setEditing={setEditing} t={t} print={print}
        submit={(kind, parcels) => save({ documentId, kind, expectedRevision: view.revision, actionId: crypto.randomUUID(), parcels })} />}
      {modified && <Typography role="status">{t("unsaved")}</Typography>}
      {!editing && <>
      <Field.Root name="paymentOperation">
        <Field.Label>{t("operation")}</Field.Label>
        <SingleSelect value={kind} onChange={select} disabled={busy || !!review}>
          {operations.filter((value) => !byParcel || value !== "packingCost").map((value) => <SingleSelectOption key={value} value={value}>{t(value)}</SingleSelectOption>)}
        </SingleSelect>
      </Field.Root>
      {!undo && !(kind === "payment" && held) && field(kind === "packingCost" ? "totalCost" : "amount", amount, changeAmount)}
      {choosing && <Typography textColor="neutral700">{t("uncertain")}</Typography>}
      {balances && (
        <Flex direction="column" alignItems="stretch" gap={2}>
          <Flex direction="column" alignItems="stretch" role="status" gap={1}>
            <Typography>{t("goodsDue")}</Typography>
            <Typography fontWeight="bold">{print(balances.goods)}</Typography>
            <Typography>{t("advanceDue")}</Typography>
            <Typography fontWeight="bold">{print(balances.advance)}</Typography>
          </Flex>
          <Field.Root name="refundKind">
            <Field.Label>{t("refundKind")}</Field.Label>
            <SingleSelect placeholder={t("chooseRefund")} value={refundKind ?? ""} disabled={busy || !!review}
              onChange={(value) => { setRefundKind(value); setPacking(""); setNotice(null); }}>
              <SingleSelectOption value="goods">{t("refundGoods")}</SingleSelectOption>
              <SingleSelectOption value="advance">{t("refundAdvance")}</SingleSelectOption>
            </SingleSelect>
          </Field.Root>
        </Flex>
      )}
      {kind === "refund" && (!choosing || refundKind === "goods") && field("packing", packing, setPacking)}
      {kind === "refund" && !choosing && money.collectibleKop > 0 && money.netReceivedKop > 0 && (
        <Typography textColor="neutral700">{t("advance")}</Typography>
      )}
      {kind === "refund" && (choosing || money.refundedKop > 0) && <Typography textColor="neutral700">{t("fixRefund")}</Typography>}
      {undo && <Typography>{t("correction")}</Typography>}
      {!validAmount && !(kind === "payment" && held) && (amount || undo) && <Typography role="alert" textColor="danger600">{t("invalid")}</Typography>}
      {review ? (
        <>
          <Typography role="status">{t(kind)} · {print(undo ? money[kind === "undoRefund" ? "refundedKop" : "paidKop"] : amountKop)}</Typography>
          {balances && review.refundKind && <Typography fontWeight="bold">
            {t(review.refundKind === "advance" ? "advanceDue" : "goodsDue")} {print(balances[review.refundKind])}
          </Typography>}
          <Button type="button" onClick={() => save(review)} loading={busy} disabled={modified || !valid}>{t("confirm")}</Button>
          <Button type="button" variant="tertiary" onClick={() => setReview(null)} disabled={busy}>{t("cancel")}</Button>
        </>
      ) : (
        <Button type="button" variant="secondary" disabled={busy || modified || !valid} onClick={() => setReview({
          documentId, kind, expectedRevision: view.revision, actionId: crypto.randomUUID(),
          ...(!undo && { amountKop }), ...(kind === "refund" && { packingKop }), ...(choosing && { refundKind }),
        })}>{t("review")}</Button>
      )}
      </>}
    </PaymentFields>
  );
}

export function OrderMoney(props) {
  const { allowedActions, isLoading } = useRBAC(permissions);
  return !isLoading && allowedActions.canPayments ? <Settlement {...props} /> : null;
}
