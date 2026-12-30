"use client";

import { Button } from "@/componets/atoms/Button";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  applyAccountChange,
  subscribeAccountChange
} from "@/lib/accountChanges";
import { requestAccount } from "@/lib/accountClient";
import { observeOrderTab } from "@/lib/orderClient";
import { Link } from "@/utils/navigation";

import { linkClass } from "../OrderHistory/OrderFacts";

type Purchase = { ref: string; number: number; createdAt: string | null };
type History = {
  claimsEnabled: boolean;
  phoneRevision: number;
  eligible: Purchase[];
  orders: Purchase[];
};
type Notice =
  | "requested"
  | "attached"
  | "changed"
  | "limited"
  | "requestFailed";

export function AccountHistory({
  sessionVersion,
  controlsOnly,
  onAttached
}: {
  sessionVersion: string;
  controlsOnly?: boolean;
  onAttached?: () => void;
}) {
  const t = useTranslations("Account.history");
  const locale = useLocale();
  const [history, setHistory] = useState<History>();
  const [notice, setNotice] = useState<Notice>();
  const [readError, setReadError] = useState<"limited" | "error">();
  const [busy, setBusy] = useState(false);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  const attachButton = useRef<HTMLButtonElement>(null);
  const requestButton = useRef<HTMLButtonElement>(null);
  const focusPause = useRef(false);

  const pause = useCallback((latest?: History) => {
    const active = document.activeElement;
    focusPause.current = Boolean(
      active &&
        (active === attachButton.current || active === requestButton.current)
    );
    setHistory((current) => {
      const data = latest ?? current;
      return data && { ...data, claimsEnabled: false, eligible: [] };
    });
  }, []);

  const revealPause = (notice: HTMLParagraphElement | null) => {
    if (!notice || !focusPause.current) return;
    focusPause.current = false;
    if (
      document.activeElement !== document.body ||
      document.visibilityState === "hidden"
    )
      return;
    notice.focus({ preventScroll: true });
    notice.scrollIntoView({ block: "center" });
  };

  const failure = useCallback((error: string, writing = false) => {
    if (error === "SIGNED_OUT" || error === "SESSION_CHANGED") {
      applyAccountChange(error === "SIGNED_OUT" ? "logout" : "refresh");
      return;
    }
    if (!writing)
      return setReadError(error === "RATE_LIMITED" ? "limited" : "error");
    setNotice(
      error === "RATE_LIMITED"
        ? "limited"
        : error === "HISTORY_CHANGED"
          ? "changed"
          : "requestFailed"
    );
  }, []);

  const reload = useCallback(() => {
    if (write.current || document.visibilityState === "hidden") return;
    read.current?.abort();
    const request = new AbortController();
    read.current = request;
    return requestAccount<History>("history/read", {
      method: "POST",
      body: { sessionVersion, ...(controlsOnly && { eligibleOnly: true }) },
      signal: request.signal
    }).then((answer) => {
      if (!answer || request.signal.aborted) return;
      read.current = null;
      if ("error" in answer) {
        setHistory(undefined);
        failure(answer.error);
        return;
      }
      if (answer.claimsEnabled === true) setHistory(answer);
      else pause(answer);
      setReadError(undefined);
    });
  }, [sessionVersion, failure, controlsOnly, pause]);

  useEffect(() => {
    const clear = () => {
      read.current?.abort();
      write.current?.abort();
      write.current = null;
      setBusy(false);
      setHistory(undefined);
      setNotice(undefined);
      setReadError(undefined);
    };
    const unsubscribe = subscribeAccountChange(clear);
    const check = () => {
      setHistory(undefined);
      if (document.visibilityState === "hidden") read.current?.abort();
      else void reload();
    };
    void reload();
    const stopTab = observeOrderTab(() => read.current, check);
    const timer = setInterval(reload, 60_000);
    return () => {
      read.current?.abort();
      write.current?.abort();
      clearInterval(timer);
      stopTab();
      unsubscribe();
    };
  }, [reload]);

  async function submit(action: "request" | "attach") {
    if (write.current || history?.claimsEnabled !== true) return;
    read.current?.abort();
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    setNotice(undefined);
    const choice =
      action === "attach"
        ? {
            refs: history.eligible.map(({ ref }) => ref),
            phoneRevision: history.phoneRevision
          }
        : {};
    const result = await requestAccount<{ accepted: true }>(
      "history/" + action,
      {
        method: "POST",
        body: { sessionVersion, ...choice },
        signal: request.signal
      }
    );
    if (!result || request.signal.aborted) return;
    write.current = null;
    setBusy(false);
    if ("error" in result) {
      if (result.error === "CLAIMS_PAUSED") {
        pause();
        await reload();
        return;
      }
      failure(result.error, true);
      if (result.error === "SIGNED_OUT" || result.error === "SESSION_CHANGED")
        return;
    } else {
      setNotice(action === "attach" ? "attached" : "requested");
      if (action === "attach") onAttached?.();
    }
    if (action === "attach") setHistory(undefined);
    await reload();
  }

  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "Europe/Kyiv"
  });
  const list = (orders: Purchase[]) => (
    <ul className="divide-y divide-secondary tabular-nums">
      {orders.map(({ ref, number, createdAt }) => (
        <li key={ref} className="flex flex-wrap justify-between gap-x-4 py-2">
          <span className="font-medium">№{number}</span>
          {createdAt && (
            <time dateTime={createdAt}>{date.format(new Date(createdAt))}</time>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="flex flex-col items-start gap-4" aria-busy={busy}>
      {history ? (
        <>
          {!controlsOnly && (
            <div className="w-full">
              {history.orders.length ? list(history.orders) : t("noOrders")}
            </div>
          )}
          {history.claimsEnabled === true && history.eligible.length > 0 && (
            <div className="flex w-full flex-col gap-3 border-y border-secondary py-4">
              <h3 className="font-medium">{t("guest")}</h3>
              {list(history.eligible)}
              <p className="max-w-prose">{t("transfer")}</p>
              <Button
                ref={attachButton}
                type="button"
                aria-disabled={busy}
                className="px-5 aria-disabled:opacity-60"
                onClick={() => submit("attach")}
              >
                {t("attach")}
              </Button>
            </div>
          )}
          {history.claimsEnabled === true ? (
            <>
              <p className="max-w-prose">{t("help")}</p>
              <Button
                ref={requestButton}
                type="button"
                color="second"
                className="px-5 aria-disabled:opacity-60"
                aria-disabled={busy}
                onClick={() => submit("request")}
              >
                {t("request")}
              </Button>
            </>
          ) : (
            <div>
              <p
                ref={revealPause}
                role="status"
                tabIndex={-1}
                className="max-w-prose focus-visible:outline-offset-4"
              >
                {t("paused")}
              </p>
              <Link href="/contacts" prefetch={false} className={linkClass}>
                {t("contact")}
              </Link>
            </div>
          )}
        </>
      ) : (
        !notice && !readError && <p role="status">{t("loading")}</p>
      )}
      {notice && (
        <p role="status" className="max-w-prose">
          {t(notice)}
        </p>
      )}
      {readError && (
        <>
          {readError !== notice && <p role="alert">{t(readError)}</p>}
          <Button
            type="button"
            color="second"
            className="px-5"
            onClick={reload}
          >
            {t("retry")}
          </Button>
        </>
      )}
    </div>
  );
}
