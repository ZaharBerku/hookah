import { Button } from "@/componets/atoms/Button";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import type { ClearOrder, VerifyDecision } from "@/hooks/useOrderView";
import { requestOrder } from "@/lib/orderClient";
import type { OrderView } from "@/lib/orderView";

import { LineTerms } from "../OrderAmount/LineTerms";
import { Money, linkClass } from "../OrderHistory/OrderFacts";

type Result =
  | "offerAccepted"
  | "offerDeclined"
  | "heldDeclined"
  | "changeRequested"
  | "orderCancelled"
  | "offerChanged"
  | "decisionUnconfirmed";

export function OrderProposal({
  order,
  readOnly,
  sessionVersion,
  reload,
  deny
}: {
  order?: OrderView;
  readOnly?: boolean;
  sessionVersion?: string;
  reload: VerifyDecision;
  deny: ClearOrder;
}) {
  const t = useTranslations("Orders");
  const warningId = useId();
  const { proposal, ref, packing } = order ?? {};
  const held = !proposal && order?.active && packing?.pending;
  const followUp =
    held &&
    packing.decision === "decline" &&
    packing.followUp &&
    order?.revision != null
      ? { ...packing.followUp, revision: order.revision }
      : undefined;
  const action = proposal ?? followUp;
  const session = sessionVersion ?? action?.sessionVersion;
  const actionId = action && action.proposalId + ":" + action.revision;
  const [cancelId, setCancelId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    id: string;
    revision: number;
    notice: Result;
  }>();
  const focus = useRef<"notice" | "keep" | "cancel" | null>(null);
  const revealAfterReload = useRef(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const closed =
    result &&
    result.id === action?.proposalId &&
    result.revision === action.revision &&
    result.notice !== "decisionUnconfirmed";
  const showResult =
    result &&
    (!order ||
      (order.revision !== null &&
        order.revision <=
          result.revision + (result.notice === "decisionUnconfirmed" ? 0 : 1) &&
        (!proposal ||
          result.id === proposal.proposalId ||
          result.notice === "offerChanged")));
  const focusOnMount =
    (target: typeof focus.current) => (node: HTMLElement | null) => {
      if (node && focus.current === target) {
        focus.current = null;
        revealAfterReload.current = !order;
        node.focus({ preventScroll: true });
        node.scrollIntoView({ block: "nearest" });
      } else if (
        node &&
        target === "notice" &&
        order &&
        revealAfterReload.current
      ) {
        revealAfterReload.current = false;
        if (node === document.activeElement)
          node.scrollIntoView({ block: "nearest" });
      }
    };
  const showActions =
    action &&
    session &&
    !readOnly &&
    !closed &&
    order?.revision === action.revision &&
    (!action.sessionVersion || session === action.sessionVersion);
  const notice = showResult
    ? result.notice
    : held && packing.decision === "decline"
      ? "heldDeclined"
      : held && packing.decision === "change"
        ? "changeRequested"
        : null;
  if (!notice && !showActions) return null;
  const acceptLabel =
    proposal &&
    t(
      proposal.kind
        ? "acceptAmount"
        : proposal.lines.length
          ? "acceptChanges"
          : "cancelPurchase"
    );
  const decide = async (
    decision: "accept" | "decline" | "change" | "cancel" | "ordinary",
    trigger?: HTMLElement
  ) => {
    if (pending.current || !action || !showActions || !session || !ref) return;
    const { proposalId, revision } = action;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setResult(undefined);
    const reply = await requestOrder<{
      outcome: { accepted: boolean };
      view: { ref: string; revision: number };
    }>(
      "action",
      {
        command: {
          kind: "decideProposal",
          ref,
          sessionVersion: session,
          proposalId,
          expectedRevision: revision,
          decision
        }
      },
      controller.signal
    );
    if (!reply || controller.signal.aborted) return;
    pending.current = null;
    setBusy(false);
    if ("error" in reply && reply.error === "denied") return deny("denied");
    if ("error" in reply && reply.limited) return deny("failed");
    if ("data" in reply && reply.data.view && reply.data.view.ref !== ref)
      return deny("denied");
    const message =
      "error" in reply
        ? reply.error === "changed"
          ? "offerChanged"
          : "decisionUnconfirmed"
        : decision === "accept" && !proposal?.lines.length
          ? "orderCancelled"
          : reply.data.outcome.accepted
            ? "offerAccepted"
            : decision === "change"
              ? "changeRequested"
              : decision === "cancel"
                ? "orderCancelled"
                : proposal?.kind
                  ? "heldDeclined"
                  : "offerDeclined";
    focus.current =
      trigger && trigger === document.activeElement ? "notice" : null;
    setResult({ id: proposalId, revision, notice: message });
    reload("data" in reply ? reply.data.view?.revision : undefined);
  };

  return (
    <section
      className="flex flex-col gap-3 border-t border-secondary pt-5"
      aria-busy={busy}
    >
      {notice && (
        <p
          role="status"
          tabIndex={-1}
          ref={focusOnMount("notice")}
          className="scroll-my-6 focus-visible:outline-offset-4"
        >
          {t(notice)}
        </p>
      )}
      {showActions && proposal && (
        <>
          <h3 className="text-base-lg font-bold">
            {t(proposal.kind ? "packingOffer" : "proposal")}
          </h3>
          {proposal.kind && <p>{t("awaitingAgreement")}</p>}
          {proposal.unavailable && (
            <p role="status" className="text-accent-content">
              {t("offerUnavailable")}
            </p>
          )}
          {proposal.lines.length ? (
            <>
              <ul className="divide-y divide-secondary">
                {proposal.lines.map((line) => (
                  <li key={line.lineId} className="py-2">
                    <p className="break-words font-medium">{line.name}</p>
                    <p className="flex justify-between gap-2 text-sm tabular-nums">
                      <span>
                        {line.quantity} × <Money value={line.unitKop} />
                      </span>
                      <Money value={line.lineKop} />
                    </p>
                    <LineTerms line={line} />
                  </li>
                ))}
              </ul>
              {proposal.parcels && (
                <ol className="flex flex-col gap-3">
                  {proposal.parcels.map((parcel, index) => (
                    <li key={index} className="text-sm">
                      <div className="flex flex-wrap justify-between gap-2 font-medium">
                        <span>{t("parcelCharge", { number: index + 1 })}</span>
                        <Money value={parcel.packingKop} />
                      </div>
                      {parcel.allocations.map((item) => (
                        <p key={item.lineId} className="break-words">
                          {
                            proposal.lines.find(
                              (line) => line.lineId === item.lineId
                            )?.name
                          }{" "}
                          × {item.quantity}
                        </p>
                      ))}
                      {parcel.carrierPaid && <p>{t("paidCarrier")}</p>}
                    </li>
                  ))}
                </ol>
              )}
              {proposal.minimumLost && (
                <p className="text-accent-content">{t("minimumLost")}</p>
              )}
              <dl className="flex flex-col gap-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt>{t("previousAmount")}</dt>
                  <dd>
                    {proposal.previousTotalKop === null ? (
                      t("notCalculated")
                    ) : (
                      <Money value={proposal.previousTotalKop} />
                    )}
                  </dd>
                </div>
                {proposal.savingsKop > 0 && (
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt>{t("savings")}</dt>
                    <dd>
                      <Money value={proposal.savingsKop} />
                    </dd>
                  </div>
                )}
                <div className="flex flex-wrap justify-between gap-2">
                  <dt>{t("goods")}</dt>
                  <dd>
                    <Money value={proposal.goodsKop} />
                  </dd>
                </div>
                {(proposal.kind || proposal.packingKop !== 0) && (
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt>
                      {t(
                        proposal.packingState === "estimated"
                          ? "packingEstimate"
                          : "packing"
                      )}
                    </dt>
                    <dd>
                      {proposal.packingKop === null ? (
                        t("notCalculated")
                      ) : (
                        <Money value={proposal.packingKop} />
                      )}
                    </dd>
                  </div>
                )}
                <div className="flex flex-wrap justify-between gap-2 font-bold">
                  <dt>
                    {t(
                      proposal.packingState === "estimated"
                        ? "estimatedTotal"
                        : "newAmount"
                    )}
                  </dt>
                  <dd>
                    {proposal.totalKop === null ? (
                      t("notCalculated")
                    ) : (
                      <Money value={proposal.totalKop} />
                    )}
                  </dd>
                </div>
              </dl>
              {proposal.ordinary && proposal.totalKop !== null && (
                <div className="flex flex-col gap-1 rounded-lg bg-secondary p-3">
                  <p className="font-bold">
                    {t("ordinaryTotal")}{" "}
                    <Money value={proposal.ordinary.totalKop} />
                  </p>
                  <p>
                    {t("ordinaryDifference")}{" "}
                    <Money
                      value={proposal.totalKop - proposal.ordinary.totalKop}
                    />
                  </p>
                  <Button
                    type="button"
                    full
                    className="mt-2 min-h-11 flex-wrap gap-x-2 px-3 py-1"
                    aria-disabled={busy}
                    onClick={(event) => decide("ordinary", event.currentTarget)}
                  >
                    {t("ordinaryChoice")}
                    <Money value={proposal.ordinary.totalKop} />
                  </Button>
                </div>
              )}
              {proposal.totalKop !== null && !!order?.money?.netReceivedKop && (
                <p>
                  {t("alreadyReceived")}{" "}
                  <Money value={order.money.netReceivedKop} />.{" "}
                  {t(
                    proposal.totalKop >= order.money.netReceivedKop
                      ? "ifAcceptedDue"
                      : "ifAcceptedReturn"
                  )}{" "}
                  <Money
                    value={Math.abs(
                      proposal.totalKop - order.money.netReceivedKop
                    )}
                  />
                </p>
              )}
            </>
          ) : (
            <p>{t("noGoods")}</p>
          )}
        </>
      )}
      {showActions && (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {proposal && !proposal.unavailable && (
              <Button
                type="button"
                className="flex-wrap gap-x-2 px-5"
                color={proposal.ordinary ? "second" : "default"}
                aria-disabled={busy}
                onClick={(event) => decide("accept", event?.currentTarget)}
              >
                {proposal.ordinary ? (
                  <>
                    {acceptLabel} <Money value={proposal.totalKop} />
                  </>
                ) : (
                  acceptLabel
                )}
              </Button>
            )}
            {(proposal?.kind || followUp) && (
              <button
                type="button"
                className={linkClass}
                aria-disabled={busy}
                onClick={(event) => decide("change", event.currentTarget)}
              >
                {t("changeOrder")}
              </button>
            )}
            {proposal && (
              <button
                type="button"
                className={linkClass}
                aria-disabled={busy}
                onClick={(event) => decide("decline", event?.currentTarget)}
              >
                {t("declineChanges")}
              </button>
            )}
            {(proposal?.kind || followUp) &&
              (cancelId === actionId ? (
                <div className="w-full">
                  <p id={warningId}>{t("cancelWarning")}</p>
                  <div className="flex flex-wrap gap-x-5">
                    <button
                      type="button"
                      className={linkClass}
                      aria-disabled={busy}
                      aria-describedby={warningId}
                      onClick={(event) => decide("cancel", event.currentTarget)}
                    >
                      {t("cancelPurchase")}
                    </button>
                    <button
                      type="button"
                      className={linkClass}
                      aria-disabled={busy}
                      aria-describedby={warningId}
                      ref={focusOnMount("keep")}
                      onClick={() => {
                        if (pending.current) return;
                        focus.current = "cancel";
                        setCancelId(undefined);
                      }}
                    >
                      {t("keepOrder")}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className={linkClass}
                  aria-disabled={busy}
                  ref={focusOnMount("cancel")}
                  onClick={() => {
                    if (pending.current) return;
                    focus.current = "keep";
                    setCancelId(actionId);
                  }}
                >
                  {t("cancelOrder")}
                </button>
              ))}
          </div>
          {busy && <p role="status">{t("checking")}</p>}
        </>
      )}
    </section>
  );
}
