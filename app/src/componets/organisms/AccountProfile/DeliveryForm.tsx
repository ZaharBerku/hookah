import { Button } from "@/componets/atoms/Button";
import { useFormik } from "formik";
import { useLocale, useTranslations } from "next-intl";
import { type Dispatch, useEffect, useId, useRef, useState } from "react";

import { useCheckoutDefaults } from "@/hooks/useCheckoutDefaults";
import type { ReadyCustomer } from "@/hooks/useCustomer";
import { useRequestedFocus } from "@/hooks/useRequestedFocus";
import { initialCheckoutValues } from "@/lib/checkoutForm";
import {
  deliveryErrors,
  sameDelivery,
  toDefaultDelivery
} from "@/lib/customerDelivery";

import {
  DeliveryAddress,
  DeliveryStatus
} from "../AccountCheckout/DeliveryStatus";
import { ContactForm } from "../ContactForm";

const link =
  "min-h-11 font-medium underline underline-offset-4 aria-disabled:opacity-60";

export function DeliveryForm({ customer }: { customer: ReadyCustomer }) {
  const t = useTranslations("Account");
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState("");
  const focus = useRequestedFocus();
  const reset = (message: string) => {
    setNotice(message);
    setVersion((value) => value + 1);
  };
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <h2 className="text-base-lg">{t("delivery.title")}</h2>
      <p className="text-sm">{t("delivery.hint")}</p>
      <Editor
        key={version}
        customer={customer}
        focus={focus}
        reset={reset}
        clearNotice={() => setNotice("")}
      />
      {notice && (
        <p
          role="status"
          tabIndex={-1}
          ref={focus.target("notice")}
          className="text-sm"
        >
          {notice}
        </p>
      )}
    </section>
  );
}

function Editor({
  customer,
  focus,
  reset,
  clearNotice
}: {
  customer: ReadyCustomer;
  focus: ReturnType<typeof useRequestedFocus>;
  reset: Dispatch<string>;
  clearNotice: () => void;
}) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const { profile } = customer;
  const [initial] = useState(profile);
  const [removing, setRemoving] = useState(false);
  const hint = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const contested = !sameDelivery(
    initial.defaultDelivery,
    profile.defaultDelivery
  );

  const save = async (
    delivery: typeof profile.defaultDelivery,
    trigger?: HTMLElement
  ) => {
    if (busy) return;
    const origin = trigger ?? submit.current;
    if (!trigger && form.current?.querySelector("fieldset :focus"))
      origin?.focus({ preventScroll: true });
    clearNotice();
    setBusy(true);
    setError("");
    const answer = await customer.save(profile.profileRevision, {
      defaultDelivery: delivery
    });
    setBusy(false);
    if (!answer) return;
    const stayed = origin && document.activeElement === origin;
    if (
      answer.profile &&
      sameDelivery(delivery, answer.profile.defaultDelivery)
    ) {
      if (stayed) focus.request("notice");
      reset(t(delivery ? "delivery.saved" : "delivery.removed"));
      return;
    }
    if (stayed) focus.request("error");
    setRemoving(false);
    setError(
      t(
        "error" in answer && answer.error !== "STALE_PROFILE"
          ? "errors.UNAVAILABLE"
          : "profile.stale"
      )
    );
  };

  const formik = useFormik({
    initialValues: initialCheckoutValues,
    validate: (values) =>
      deliveryErrors(
        values,
        t("delivery.required"),
        t("delivery.pick"),
        t("delivery.reselect")
      ),
    onSubmit: async (values) => {
      const delivery = toDefaultDelivery(values);
      if (delivery) await save(delivery);
    }
  });
  const defaults = useCheckoutDefaults(initial, locale, formik.setFormikState);
  const { submitCount, isSubmitting, isValid } = formik;
  const handled = useRef(submitCount);
  useEffect(() => {
    if (handled.current === submitCount || isSubmitting) return;
    handled.current = submitCount;
    if (!isValid && !formik.values.mapCheck)
      form.current
        ?.querySelector<HTMLElement>(
          "[aria-invalid=true],button[aria-describedby]"
        )
        ?.focus();
  }, [submitCount, isSubmitting, isValid, formik.values.mapCheck]);
  return (
    <form ref={form} onSubmit={formik.handleSubmit} className="space-y-4">
      <DeliveryStatus defaults={defaults} />
      <fieldset disabled={busy || removing} className="min-w-0">
        <legend className="sr-only">{t("delivery.title")}</legend>
        <ContactForm
          deliveryOnly
          submitButton={submit}
          formik={formik}
          onEdit={(field) => {
            clearNotice();
            defaults.edit(field);
            setError("");
          }}
        />
      </fieldset>
      {contested && (
        <div className="space-y-1 text-sm" role="status">
          <p>
            {t(profile.defaultDelivery ? "delivery.changed" : "delivery.empty")}
          </p>
          <DeliveryAddress delivery={profile.defaultDelivery} />
          <button
            type="button"
            className={link}
            disabled={busy}
            onClick={() => reset("")}
          >
            {t("profile.useSaved")}
          </button>
        </div>
      )}
      {error && (
        <p
          role="alert"
          tabIndex={-1}
          ref={focus.target("error")}
          className="text-sm text-accent-content"
        >
          {error}
        </p>
      )}
      {removing ? (
        <div className="space-y-2">
          <p id={hint}>{t("delivery.confirmRemove")}</p>
          <DeliveryAddress delivery={profile.defaultDelivery} />
          <div className="flex flex-wrap gap-x-6">
            <button
              type="button"
              className={link}
              ref={focus.target("cancel")}
              aria-describedby={hint}
              aria-disabled={busy}
              onClick={() => {
                if (busy) return;
                focus.request("remove");
                setRemoving(false);
              }}
            >
              {t("delivery.cancel")}
            </button>
            <button
              type="button"
              className={link + " text-accent-content"}
              aria-disabled={busy}
              aria-describedby={hint}
              onClick={(event) => save(null, event.currentTarget)}
            >
              {t("delivery.remove")}
            </button>
          </div>
        </div>
      ) : (
        <>
          <Button
            ref={submit}
            type="submit"
            full
            aria-disabled={busy}
            className="!text-base aria-disabled:opacity-60"
          >
            {t(
              busy
                ? "profile.saving"
                : contested
                  ? "delivery.replace"
                  : "delivery.save"
            )}
          </Button>
          <div className="flex flex-wrap gap-x-6 text-sm">
            {profile.defaultDelivery && (
              <button
                type="button"
                className={link + " text-accent-content"}
                disabled={busy}
                ref={focus.target("remove")}
                onClick={() => {
                  focus.request("cancel");
                  setRemoving(true);
                }}
              >
                {t("delivery.remove")}
              </button>
            )}
            <button
              type="button"
              className={link}
              disabled={busy}
              onClick={() => reset("")}
            >
              {t("delivery.reset")}
            </button>
          </div>
        </>
      )}
    </form>
  );
}
