import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import type { ClearOrder } from "@/hooks/useOrderView";
import { requestOrder } from "@/lib/orderClient";
import type { OrderView } from "@/lib/orderView";

import { Money, linkClass } from "../OrderHistory/OrderFacts";

type Instructions = { details: string; amountKop: number; revision: number };

export function TransferDetails({
  order,
  deny,
  reload
}: {
  order: OrderView;
  deny: ClearOrder;
  reload: () => void;
}) {
  const t = useTranslations("Orders");
  const [details, setDetails] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const { ref, revision, transfer } = order;
  if (!transfer) return null;
  const { sessionVersion, amountKop, reminder } = transfer;
  const request = async (intent: "view" | "copy") => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice(undefined);
    try {
      const reply = await requestOrder<Instructions>(
        "action",
        {
          command: {
            kind: "paymentDetails",
            ref,
            expectedRevision: revision,
            sessionVersion,
            intent
          }
        },
        controller.signal
      );
      if (!reply || controller.signal.aborted) return;
      if (
        "error" in reply ||
        reply.data.revision !== revision ||
        reply.data.amountKop !== amountKop
      ) {
        setDetails(undefined);
        if ("error" in reply && reply.error === "denied") return deny("denied");
        if ("error" in reply && reply.limited) return deny("failed");
        setNotice(
          "error" in reply && reply.error === "failed"
            ? "actionFailed"
            : "offerChanged"
        );
        reload();
        return;
      }
      setDetails(reply.data.details);
      if (intent === "copy") {
        if (reply.data.details !== details) {
          setNotice("offerChanged");
          return;
        }
        try {
          await navigator.clipboard.writeText(reply.data.details);
          setNotice("detailsCopied");
        } catch {
          setNotice("copyFailed");
        }
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <section
      className="ph-no-capture ph-mask rr-block flex flex-col gap-2 border-t border-secondary pt-4"
      aria-busy={busy}
    >
      {reminder && <p role="status">{t("paymentReminder")}</p>}
      {details && (
        <>
          <h3 className="text-base-lg font-bold">{t("transferDetails")}</h3>
          <p className="whitespace-pre-wrap break-words select-text">
            {details}
          </p>
          <p>{t("paymentPurpose", { number: order.number })}</p>
          <strong>
            <Money value={amountKop} />
          </strong>
        </>
      )}
      <div className="flex flex-wrap gap-x-5">
        <button
          type="button"
          className={linkClass}
          disabled={busy}
          onClick={() => request(details ? "copy" : "view")}
        >
          {t(details ? "copyDetails" : "transferDetails")}
        </button>
        {details && (
          <button
            type="button"
            className={linkClass}
            disabled={busy}
            onClick={() => {
              setDetails(undefined);
              setNotice(undefined);
            }}
          >
            {t("hideDetails")}
          </button>
        )}
      </div>
      {(busy || notice) && (
        <p role="status">{t(busy ? "checking" : notice!)}</p>
      )}
    </section>
  );
}
