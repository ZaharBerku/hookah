import { Button } from "@/componets/atoms/Button";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import type { ClearOrder } from "@/hooks/useOrderView";
import { requestOrder } from "@/lib/orderClient";
import type { OrderView } from "@/lib/orderView";
import type { DeliveryPreview } from "@/lib/resolveOrderDelivery";

import { linkClass, OrderTime } from "../OrderHistory/OrderFacts";

type Issue = { code: string; expiresAt: number; transferVersion?: string };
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

export function OrderActions({
  order,
  sessionVersion,
  deny,
  reload
}: {
  order: OrderView;
  sessionVersion?: string;
  deny: ClearOrder;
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
  // A write supersedes its original snapshot. Each later read must confirm the same issue.
  const current = local?.order === order;
  const valid =
    local &&
    local.order.ref === ref &&
    local.sessionVersion === sessionVersion &&
    order.guest &&
    !order.archived &&
    allowedActions.includes("issueTransferCode") &&
    (current ||
      (order.transferActive &&
        order.transferVersion &&
        order.transferVersion === local.issue?.transferVersion));
  if (local && !valid) setLocal(undefined);
  const issue = valid ? local.issue : undefined;
  const hasCode = issue || (!current && order.transferActive);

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
    if (kind === "issueTransferCode") setLocal(undefined);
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
        : await requestOrder<Issue | { outcome: { accepted: boolean } }>(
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
      if (data.expiresAt > Date.now())
        setLocal({ order, sessionVersion, issue: data });
      else setNotice("actionFailed");
    }
    if ("outcome" in data) {
      setLocal({ order, sessionVersion });
      setNotice("cancelledCode");
      reload();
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
      {(notice || busy) && (
        <p role="status" tabIndex={-1} ref={focusOnMount("notice")}>
          {busy ? t("checking") : t(String(notice))}
        </p>
      )}
    </section>
  );
}
