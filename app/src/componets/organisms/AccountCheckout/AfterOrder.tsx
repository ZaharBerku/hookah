"use client";

import { Button } from "@/componets/atoms/Button";
import { useTranslations } from "next-intl";
import { type Dispatch, useEffect, useState } from "react";

import { useCustomer } from "@/hooks/useCustomer";
import { useRequestedFocus } from "@/hooks/useRequestedFocus";
import {
  type OrderCompletion,
  type OrderDefaults,
  saveOrderDefaults
} from "@/lib/customerDelivery";
import { toDraft } from "@/lib/profileDraft";

import { AccountAuth } from "../AccountAuth";
import { DeliveryAddress } from "./DeliveryStatus";

export type CompletionProps = OrderCompletion & { signingIn: () => void };
type TrackSave = Dispatch<ReturnType<typeof saveOrderDefaults>>;

export function AfterOrder({
  details,
  result,
  signingIn,
  onSaving
}: CompletionProps & { onSaving: TrackSave }) {
  const t = useTranslations("Account");
  const [status, setStatus] = useState(result ? "saving" : "offer");
  const [entered, setEntered] = useState(Boolean(details.owner));
  const focus = useRequestedFocus();
  useEffect(() => {
    if (!result) return;
    let current = true;
    result.then((answer) => {
      if (current) setStatus(answer ?? "failed");
    });
    return () => {
      current = false;
    };
  }, [result]);

  if (status === "saving" || status === "saved")
    return <p role="status">{t("checkout." + status)}</p>;
  if (status === "offer")
    return (
      <Button
        color="second"
        type="button"
        full
        className="!text-base"
        onClick={() => {
          focus.request("review");
          setStatus("review");
        }}
      >
        {t("checkout.keep")}
      </Button>
    );

  const { patch } = details;
  return (
    <div className="space-y-4 text-left text-sm">
      {(status === "failed" || status === "stale") && (
        <p role="alert" className="text-accent-content">
          {t("checkout." + status)}
        </p>
      )}
      <div className="space-y-1 break-words">
        <h3
          ref={focus.target("review")}
          tabIndex={-1}
          className="scroll-mb-32 font-bold"
        >
          {t("checkout.review")}
        </h3>
        <p>
          {patch.name} {patch.lastName}, {patch.phone}
        </p>
        <DeliveryAddress delivery={patch.defaultDelivery ?? null} />
        {!patch.defaultDelivery && <p>{t("checkout.contactsOnly")}</p>}
      </div>
      {entered ? (
        <Review
          details={details}
          onSaved={() => setStatus("saved")}
          onSaving={onSaving}
          retry={status === "failed"}
        />
      ) : (
        <AccountAuth
          register
          signingIn={signingIn}
          onSignedIn={() => setEntered(true)}
        />
      )}
    </div>
  );
}

function Review({
  details,
  onSaved,
  onSaving,
  retry
}: {
  details: OrderDefaults;
  onSaved: () => void;
  onSaving: TrackSave;
  retry: boolean;
}) {
  const t = useTranslations("Account");
  const customer = useCustomer(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  if (customer.status === "error")
    return (
      <button
        className="min-h-11 underline"
        type="button"
        onClick={customer.retry}
      >
        {t("loadError")} {t("retry")}
      </button>
    );
  if (customer.status !== "ready")
    return (
      <p role="status">
        {t(customer.status === "signedOut" ? "expired" : "loading")}
      </p>
    );
  const { sessionVersion, profile } = customer;
  if (details.owner && details.owner !== sessionVersion)
    return <p role="alert">{t("expired")}</p>;
  const { name, lastName, phone } = toDraft(profile);
  const replace =
    details.revision !== profile.profileRevision &&
    Boolean(name || lastName || phone || profile.defaultDelivery);
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setFailure("");
    const pending = saveOrderDefaults(
      { ...details, owner: sessionVersion, revision: profile.profileRevision },
      customer
    );
    onSaving(pending);
    const answer = await pending;
    setBusy(false);
    if (answer === "saved") onSaved();
    else if (answer) setFailure(answer);
  };
  return (
    <div className="space-y-3">
      <div className="space-y-1 break-words">
        <p>{t("checkout.target", { email: profile.email })}</p>
        {replace && (
          <>
            <p>{[name, lastName, phone].filter(Boolean).join(" ")}</p>
            <DeliveryAddress delivery={profile.defaultDelivery} />
          </>
        )}
      </div>
      {failure && (
        <p role="alert" className="text-accent-content">
          {t("checkout." + failure)}
        </p>
      )}
      <Button
        type="button"
        color="second"
        full
        className="!text-base"
        disabled={busy}
        onClick={submit}
      >
        {t(
          busy
            ? "profile.saving"
            : replace
              ? "checkout.replaceSaved"
              : retry || failure
                ? "checkout.retry"
                : "checkout.confirm"
        )}
      </Button>
    </div>
  );
}
