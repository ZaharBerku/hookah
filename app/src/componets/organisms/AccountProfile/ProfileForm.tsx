"use client";

import { Button } from "@/componets/atoms/Button";
import { Field } from "@/componets/atoms/Field";
import cx from "clsx";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useRef, useState } from "react";

import type { ReadyCustomer } from "@/hooks/useCustomer";
import { UA_PHONE_FORMAT, normalizeBuyerPhone } from "@/lib/phone";
import {
  type ProfileField,
  changedFields,
  mergeDraft,
  toDraft
} from "@/lib/profileDraft";

const fieldErrors: Record<string, ProfileField> = {
  INVALID_NAME: "name",
  INVALID_LAST_NAME: "lastName",
  INVALID_PHONE: "phone"
};

export function ProfileForm({
  customer
}: {
  customer: Pick<ReadyCustomer, "profile" | "save">;
}) {
  const t = useTranslations("Account");
  const [base, setBase] = useState(customer.profile);
  const saved = toDraft(base);
  const [draft, setDraft] = useState(saved);
  const [contested, setContested] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<"" | "saved" | "unchanged">("");
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const invalid = fieldErrors[error];
  const patch = changedFields(saved, draft);
  const unsaved = Object.keys(patch).length > 0;

  const focusField = (field: ProfileField) =>
    (
      form.current?.elements.namedItem(field) as HTMLInputElement | null
    )?.focus();

  useEffect(() => {
    if (invalid) focusField(invalid);
  }, [invalid]);

  const change = (field: ProfileField, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setNotice("");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    if (!unsaved) {
      setNotice("unchanged");
      return;
    }
    if (patch.phone?.trim() && !normalizeBuyerPhone(patch.phone)) {
      setError("INVALID_PHONE");
      focusField("phone");
      return;
    }
    setBusy(true);
    const result = await customer.save(base.profileRevision, patch);
    setBusy(false);
    if (!result) return;
    const stale = "error" in result;
    if (stale) setError(result.error);
    if (!result.profile) return;
    const next = toDraft(result.profile);
    const start = stale ? saved : draft;
    setBase(result.profile);
    setDraft((current) => mergeDraft(current, start, next));
    setContested((current) =>
      stale ? [...current, ...Object.keys(changedFields(saved, next))] : []
    );
    if (!stale) setNotice("saved");
  };

  const fieldProps = (field: ProfileField) => ({
    full: true,
    name: field,
    className: "min-w-0 bg-transparent text-base",
    label: t("profile." + field),
    value: draft[field],
    helperText: invalid === field ? t("errors." + error) : undefined,
    onChange: (event: { target: { value: string } }) =>
      change(field, event.target.value)
  });

  const comparison = (field: ProfileField) =>
    contested.includes(field) &&
    field in patch && (
      <div
        className={cx(
          "flex flex-wrap items-center gap-x-4 text-sm",
          invalid === field ? "mt-5" : "mt-2"
        )}
      >
        <span className="min-w-0 break-words">
          {saved[field]
            ? t("profile.savedValue", { value: saved[field] })
            : t("profile.savedEmpty")}
        </span>
        <button
          type="button"
          className="min-h-11 font-medium underline underline-offset-4"
          onClick={() => {
            change(field, saved[field]);
            focusField(field);
          }}
        >
          {t("profile.useSaved")}
        </button>
      </div>
    );

  return (
    <form
      ref={form}
      noValidate
      onSubmit={submit}
      aria-busy={busy}
      className="flex max-w-md flex-col gap-6"
    >
      <p className="text-sm">{t("profile.optional")}</p>
      <div>
        <Field
          {...fieldProps("name")}
          autoComplete="given-name"
          maxLength={100}
        />
        {comparison("name")}
      </div>
      <div>
        <Field
          {...fieldProps("lastName")}
          autoComplete="family-name"
          maxLength={100}
        />
        {comparison("lastName")}
      </div>
      <div>
        <Field
          {...fieldProps("phone")}
          type="tel"
          autoComplete="tel"
          placeholder={UA_PHONE_FORMAT.replace(/#/g, "_")}
        />
        {comparison("phone")}
      </div>
      {error && !invalid && (
        <p role="alert" className="text-sm text-accent-content">
          {error === "STALE_PROFILE"
            ? t("profile.stale")
            : t("errors.UNAVAILABLE")}
        </p>
      )}
      <Button
        full
        type="submit"
        className="!text-base aria-disabled:opacity-60"
        aria-disabled={busy}
      >
        {busy ? t("profile.saving") : t("profile.save")}
      </Button>
      {notice && (
        <p role="status" className="text-sm">
          {t(
            "profile." +
              (notice === "saved" && unsaved ? "savedPartly" : notice)
          )}
        </p>
      )}
    </form>
  );
}
