import { Button } from "@/componets/atoms/Button";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import type { ClearOrder, VerifyTransfer } from "@/hooks/useOrderView";
import { requestOrder } from "@/lib/orderClient";
import type { OrderView } from "@/lib/orderView";
import type { DeliveryPreview } from "@/lib/resolveOrderDelivery";

import { linkClass, OrderTime } from "../OrderHistory/OrderFacts";

type Issue = { code: string; expiresAt: number; transferVersion?: string };
type Cancellation = {
  outcome: { accepted: boolean };
  view?: { ref: string; revision: number };
};
type LocalTransfer = {
  order: OrderView;
  sessionVersion?: string;
  issue?: Issue;
};
type Action = "issueTransferCode" | "cancelTransfer" | "preview" | "save";
type Focus = "preview" | "review" | "notice" | "code";
type Notice =
  | "saved"
  | "cancelledCode"
  | "actionFailed"
  | "invalidDelivery"
  | "changed";

const confirms = (order: OrderView, version?: string) =>
  Boolean(order.transferActive && version && order.transferVersion === version);

export function OrderActions({
  order,
  sessionVersion,
  deny,
  verifyTransfer,
  reload
}: {
  order: OrderView;
  sessionVersion?: string;
  deny: ClearOrder;
  verifyTransfer: VerifyTransfer;
  reload: () => void;
}) {
  const t = useTranslations("Orders");
  const [local, setLocal] = useState<LocalTransfer>();
  const [preview, setPreview] = useState<DeliveryPreview>();
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const write = useRef<AbortController | null>(null);
  useEffect(() => () => write.current?.abort(), []);
  const { ref, allowedActions, revision } = order;
  // A write supersedes earlier reads. Each later read must confirm the same issue.
  const current = local?.order === order;
  const valid =
    local &&
    local.order.ref === ref &&
    local.sessionVersion === sessionVersion &&
    order.guest &&
    !order.archived &&
    allowedActions.includes("issueTransferCode") &&
    (current || confirms(order, local.issue?.transferVersion));
  if (local && !valid) setLocal(undefined);
  const issue = valid ? local.issue : undefined;
  const hasCode = Boolean(issue || (!current && order.transferActive));
  const feedback = hasCode && notice === "cancelledCode" ? undefined : notice;
  if (feedback !== notice) setNotice(feedback);

  useEffect(() => {
    if (!issue) return;
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      const remaining = issue.expiresAt - Date.now();
      if (remaining <= 0) setLocal({ order, sessionVersion });
      else timer = setTimeout(expire, Math.min(remaining, 2_147_483_647));
    };
    expire();
    return () => clearTimeout(timer);
  }, [issue, order, sessionVersion]);

  const focus = useRef<Focus | undefined>(undefined);
  const focusOnMount = (target: Focus) => (node: HTMLElement | null) => {
    if (node && focus.current === target) {
      focus.current = undefined;
      node.focus({ preventScroll: true });
      node.scrollIntoView?.({ block: "center", behavior: "instant" });
    }
  };

  async function submit(kind: Action, trigger?: HTMLElement) {
    if (write.current) return;
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    setNotice(undefined);
    if (kind === "issueTransferCode" && issue) setLocal(undefined);
    const result =
      kind === "preview" || kind === "save"
        ? await requestOrder<DeliveryPreview | { saved: true }>(
            "delivery",
            {
              kind,
              ref,
              sessionVersion,
              ...(kind === "save" && { preview })
            },
            request.signal
          )
        : await requestOrder<Issue | Cancellation>(
            "action",
            {
              command: {
                kind,
                ref,
                ...(kind === "cancelTransfer" && {
                  actionId: crypto.randomUUID(),
                  expectedRevision: revision,
                  payload: {}
                })
              }
            },
            request.signal
          );
    if (!result || request.signal.aborted) return;
    write.current = null;
    setBusy(false);
    if (trigger === document.activeElement)
      focus.current =
        "data" in result && kind === "preview"
          ? "review"
          : "data" in result && kind === "issueTransferCode"
            ? "code"
            : "notice";
    if ("error" in result) {
      if (result.error === "denied") return deny("denied");
      if (result.limited) return deny("failed");
      if (result.error === "changed") {
        setPreview(undefined);
        setNotice(kind === "preview" ? "invalidDelivery" : "changed");
        reload();
      } else setNotice("actionFailed");
      return;
    }
    const { data } = result;
    if ("code" in data) {
      const latest = verifyTransfer(order, {
        kind: "issue",
        version: data.transferVersion
      });
      if (!latest) return;
      const unchanged = hasCode
        ? confirms(
            latest,
            issue ? issue.transferVersion : order.transferVersion
          )
        : !latest.transferActive;
      const conflict =
        latest !== order &&
        !unchanged &&
        !confirms(latest, data.transferVersion);
      if (conflict || data.expiresAt <= Date.now()) {
        if (focus.current === "code") focus.current = "notice";
        setNotice(conflict ? "changed" : "actionFailed");
      } else setLocal({ order: latest, sessionVersion, issue: data });
    }
    if ("outcome" in data) {
      if (data.view && data.view.ref !== ref) return deny("denied");
      const latest = verifyTransfer(order, {
        kind: "cancel",
        revision: data.view?.revision
      });
      if (!latest) return;
      if (
        data.view &&
        latest.transferActive &&
        (latest.revision ?? 0) >= data.view.revision
      ) {
        setLocal(undefined);
        setNotice("changed");
      } else {
        setLocal({ order: latest, sessionVersion });
        setNotice("cancelledCode");
      }
    }
    if ("delivery" in data) setPreview(data);
    if ("saved" in data) {
      setPreview(undefined);
      setNotice("saved");
    }
  }
  const delivery = preview?.delivery;
  const canSave = order.canCopyDelivery && sessionVersion;
  if (!canSave && !allowedActions.length) return null;
  return (
    <section
      className="flex flex-col items-start gap-3 border-t border-secondary pt-5"
      aria-busy={busy}
    >
      {canSave &&
        (delivery ? (
          <>
            <h3
              className="font-bold"
              tabIndex={-1}
              ref={focusOnMount("review")}
            >
              {t("previewTitle")}
            </h3>
            <p className="w-full break-words">
              {delivery.cityLabel},{" "}
              {delivery.deliveryType === "warehouse"
                ? delivery.warehouseLabel
                : [
                    delivery.street,
                    delivery.house,
                    delivery.apartment &&
                      t("apartment", { number: delivery.apartment })
                  ]
                    .filter(Boolean)
                    .join(", ")}
            </p>
            <p>{t("replace")}</p>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <Button
                type="button"
                className="px-5 aria-disabled:opacity-60"
                aria-disabled={busy}
                onClick={(event) => submit("save", event.currentTarget)}
              >
                {t("save")}
              </Button>
              <button
                type="button"
                className={linkClass}
                disabled={busy}
                onClick={() => {
                  focus.current = "preview";
                  setPreview(undefined);
                  setNotice(undefined);
                }}
              >
                {t("cancel")}
              </button>
            </div>
          </>
        ) : (
          notice !== "saved" && (
            <Button
              type="button"
              color="second"
              className="px-5 aria-disabled:opacity-60"
              ref={focusOnMount("preview")}
              aria-disabled={busy}
              onClick={(event) => submit("preview", event.currentTarget)}
            >
              {t("preview")}
            </Button>
          )
        ))}
      {allowedActions.length > 0 && (
        <>
          <h3 className="font-bold">{t("transfer")}</h3>
          <p className="max-w-prose">{t("transferHelp")}</p>
          {issue && (
            <div
              className="w-full rounded-xl bg-custom-accent-base p-4"
              role="status"
              tabIndex={-1}
              ref={focusOnMount("code")}
            >
              <code className="block select-all break-all text-base">
                {issue.code}
              </code>
              <p className="mt-2 text-sm">
                {t("expires")} <OrderTime at={issue.expiresAt} />
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {allowedActions.includes("issueTransferCode") && (
              <Button
                color="second"
                type="button"
                className="px-5 aria-disabled:opacity-60"
                aria-disabled={busy}
                onClick={(event) =>
                  submit("issueTransferCode", event.currentTarget)
                }
              >
                {t(hasCode ? "newCode" : "issueCode")}
              </Button>
            )}
            {hasCode && allowedActions.includes("cancelTransfer") && (
              <button
                type="button"
                aria-disabled={busy}
                className={linkClass + " aria-disabled:opacity-60"}
                onClick={(event) =>
                  submit("cancelTransfer", event.currentTarget)
                }
              >
                {t("cancelCode")}
              </button>
            )}
          </div>
        </>
      )}
      {(feedback || busy) && (
        <p role="status" tabIndex={-1} ref={focusOnMount("notice")}>
          {busy ? t("checking") : t(String(feedback))}
        </p>
      )}
    </section>
  );
}
