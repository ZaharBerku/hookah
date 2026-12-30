"use client";

import { useLocale, useTranslations } from "next-intl";
import { type Dispatch, useId, useRef, useState } from "react";

import type { CheckoutDefaults } from "@/hooks/useCheckoutDefaults";
import type { UseCustomer } from "@/hooks/useCustomer";
import { useRequestedFocus } from "@/hooks/useRequestedFocus";
import {
  notifyAccountChange,
  subscribeAccountChange
} from "@/lib/accountChanges";

import { AccountAuth } from "../AccountAuth";
import { submitAuth } from "../AccountAuth/actions";
import { DeliveryStatus } from "./DeliveryStatus";

const link =
  "min-h-11 text-sm font-medium underline underline-offset-4 disabled:opacity-60";

export function AccountCheckout({
  customer,
  defaults,
  signingIn,
  onReplace
}: {
  customer: UseCustomer;
  defaults: CheckoutDefaults;
  signingIn: () => void;
  onReplace: () => void;
}) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const [enter, setEnter] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const focus = useRequestedFocus();
  const hint = useId();
  const toggleConfirm = (open: boolean) => {
    focus.request(open ? "cancel" : "fill");
    setConfirm(open);
  };
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  async function logout() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    const request = new AbortController();
    const stop = subscribeAccountChange(() => request.abort());
    const result = await submitAuth("logout", {}, locale, request.signal);
    stop();
    pending.current = false;
    setBusy(false);
    if (!result) return;
    if (
      "error" in result &&
      result.error !== "LOGOUT_UNCONFIRMED" &&
      result.error !== "SIGNED_OUT"
    ) {
      setFailed(true);
    } else notifyAccountChange("logout");
  }

  if (customer.status === "loading")
    return (
      <p role="status" className="text-sm">
        {t("loading")}
      </p>
    );
  if (customer.status === "error")
    return (
      <div role="alert" className="flex flex-wrap items-center gap-x-4 text-sm">
        {t("loadError")}{" "}
        <button type="button" className={link} onClick={customer.retry}>
          {t("retry")}
        </button>
      </div>
    );
  if (customer.status === "signedOut")
    return (
      <div>
        <div className="flex flex-wrap items-center gap-x-4 text-sm">
          <button
            type="button"
            className={link + " text-primary-text"}
            aria-expanded={enter}
            onClick={() => setEnter(!enter)}
          >
            {t(enter ? "checkout.guest" : "checkout.login")}
          </button>
          {customer.expired && <span role="status">{t("expired")}</span>}
        </div>
        {enter && (
          <AccountAuth
            signingIn={signingIn}
            onSignedIn={() => setEnter(false)}
          />
        )}
      </div>
    );
  if (customer.status !== "ready") return null;
  const { name, lastName, phoneE164, defaultDelivery, email } =
    customer.profile;
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-5">
        <span className="break-all">{email}</span>
        {(name || lastName || phoneE164 || defaultDelivery) && !confirm && (
          <button
            type="button"
            disabled={defaults.checking || busy}
            className={link + " text-primary-text"}
            ref={focus.target("fill")}
            onClick={() => toggleConfirm(true)}
          >
            {t("checkout.fill")}
          </button>
        )}
        <button type="button" disabled={busy} className={link} onClick={logout}>
          {t("checkout.logout")}
        </button>
      </div>
      {failed && <p role="alert">{t("checkout.logoutError")}</p>}
      {confirm && (
        <div>
          <p id={hint}>{t("checkout.replaceHint")}</p>
          <div className="flex gap-6">
            <button
              type="button"
              className={link}
              ref={focus.target("cancel")}
              aria-describedby={hint}
              onClick={() => toggleConfirm(false)}
            >
              {t("delivery.cancel")}
            </button>
            <button
              type="button"
              className={link + " text-primary-text"}
              disabled={defaults.checking || busy}
              aria-describedby={hint}
              onClick={() => {
                toggleConfirm(false);
                onReplace();
              }}
            >
              {t("checkout.replace")}
            </button>
          </div>
        </div>
      )}
      <DeliveryStatus defaults={defaults} />
    </div>
  );
}

export function SaveDefault({
  available,
  unverified,
  checked,
  onChange
}: {
  available: boolean;
  unverified: boolean;
  checked: boolean;
  onChange: Dispatch<boolean>;
}) {
  const t = useTranslations("Account");
  return (
    <label className="flex min-h-11 items-start gap-3 text-sm">
      <input
        type="checkbox"
        disabled={!available}
        checked={available && checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-5 w-5 shrink-0 accent-primary"
      />
      <span>
        <span className="block font-medium">{t("checkout.save")}</span>
        {t(
          available
            ? "checkout.saveHint"
            : unverified
              ? "delivery.reselect"
              : "checkout.needDelivery"
        )}
      </span>
    </label>
  );
}
