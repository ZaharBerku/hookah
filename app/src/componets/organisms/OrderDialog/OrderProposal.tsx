import { Button } from "@/componets/atoms/Button";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { requestOrder } from "@/lib/orderClient";
import type { OrderView } from "@/lib/orderView";

import { LineTerms } from "../OrderAmount/LineTerms";
import { Money, linkClass } from "../OrderHistory/OrderFacts";

type Result =
  | "offerAccepted"
  | "offerDeclined"
  | "offerChanged"
  | "actionFailed";

export function OrderProposal({
  order,
  sessionVersion,
  reload,
  deny
}: {
  order: OrderView;
  sessionVersion?: string;
  reload: () => void;
  deny: () => void;
}) {
  const t = useTranslations("Orders");
  const { proposal, ref } = order;
  const session = sessionVersion ?? proposal?.sessionVersion;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    id: string;
    revision: number;
    notice: Result;
  }>();
  const focus = useRef(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const closed =
    result &&
    result.id === proposal?.proposalId &&
    result.notice !== "actionFailed";
  const showResult =
    result &&
    order.revision !== null &&
    order.revision <= result.revision + 1 &&
    (!proposal ||
      result.id === proposal.proposalId ||
      result.notice === "offerChanged");
  const focusNotice = (node: HTMLElement | null) => {
    if (node && focus.current) {
      focus.current = false;
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: "nearest" });
    }
  };
  const showOffer = proposal && session && !closed;
  if (!showResult && !showOffer) return null;
  const decide = async (
    decision: "accept" | "decline",
    trigger?: HTMLElement
  ) => {
    if (pending.current || !proposal || !session) return;
    const { proposalId, revision } = proposal;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setResult(undefined);
    const reply = await requestOrder<{ outcome: { accepted: boolean } }>(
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
    if ("error" in reply && reply.error === "denied") return deny();
    const message =
      "error" in reply
        ? reply.error === "changed"
          ? "offerChanged"
          : "actionFailed"
        : reply.data.outcome.accepted
          ? "offerAccepted"
          : "offerDeclined";
    focus.current = Boolean(trigger && trigger === document.activeElement);
    setResult({ id: proposalId, revision, notice: message });
    reload();
  };

  return (
    <section
      className="flex flex-col gap-3 border-t border-secondary pt-5"
      aria-busy={busy}
    >
      {showResult && (
        <p
          role="status"
          tabIndex={-1}
          ref={focusNotice}
          className="scroll-my-6 focus-visible:outline-offset-4"
        >
          {t(result.notice)}
        </p>
      )}
      {showOffer && proposal && (
        <>
          <h3 className="text-base-lg font-bold">{t("proposal")}</h3>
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
              {proposal.minimumLost && (
                <p className="text-accent-content">{t("minimumLost")}</p>
              )}
              <dl className="flex flex-col gap-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt>{t("previousAmount")}</dt>
                  <dd>
                    <Money value={proposal.previousTotalKop} />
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
                {proposal.packingKop !== 0 && (
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt>{t("packing")}</dt>
                    <dd>
                      <Money value={proposal.packingKop} />
                    </dd>
                  </div>
                )}
                <div className="flex flex-wrap justify-between gap-2 font-bold">
                  <dt>{t("newAmount")}</dt>
                  <dd>
                    <Money value={proposal.totalKop} />
                  </dd>
                </div>
              </dl>
            </>
          ) : (
            <p>{t("noGoods")}</p>
          )}
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {!proposal.unavailable && proposal.totalKop !== null && (
              <Button
                type="button"
                className="px-5"
                aria-disabled={busy}
                onClick={(event) => decide("accept", event?.currentTarget)}
              >
                {t(proposal.lines.length ? "acceptChanges" : "cancelPurchase")}
              </Button>
            )}
            <button
              type="button"
              className={linkClass}
              aria-disabled={busy}
              onClick={(event) => decide("decline", event?.currentTarget)}
            >
              {t("declineChanges")}
            </button>
          </div>
          {busy && <p role="status">{t("checking")}</p>}
        </>
      )}
    </section>
  );
}
