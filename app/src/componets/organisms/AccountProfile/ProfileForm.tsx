"use client";

import { Button } from "@/componets/atoms/Button";
import { Field } from "@/componets/atoms/Field";
import cx from "clsx";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useRef, useState } from "react";

import type { ReadyCustomer } from "@/hooks/useCustomer";
import type { Profile } from "@/lib/accountClient";
import { UA_PHONE_FORMAT, normalizeBuyerPhone } from "@/lib/phone";
import {
  type ProfileDraft,
  type ProfileEdit,
  type ProfileField,
  changedFields,
  finishEdit,
  isStored,
  pickFields,
  rebaseEdit,
  startEdit,
  toDraft,
  unsavedFields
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
  const [edit, setEdit] = useState(() => startEdit(customer.profile));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{
    text: "saved" | "unchanged";
    sent: Partial<ProfileDraft>;
  }>();
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const invalid = fieldErrors[error];
  const follow = (value: ProfileEdit) =>
    busy ? value : rebaseEdit(value, customer.profile);
  const current = follow(edit);
  const { base, draft, contested } = current;
  const saved = toDraft(base);
  const patch = unsavedFields(current);
  const unsaved = Object.keys(patch).length > 0;
  const settled = Boolean(error) && !invalid && !unsaved;

  const focusField = (field: ProfileField) =>
    (
      form.current?.elements.namedItem(field) as HTMLInputElement | null
    )?.focus();

  useEffect(() => {
    if (invalid) focusField(invalid);
  }, [invalid]);

  const change = (field: ProfileField, value: string) => {
    setEdit((typed) => {
      const next = follow(typed);
      return { ...next, draft: { ...next.draft, [field]: value } };
    });
    setNotice(undefined);
  };

  const report = (stored: Profile, sent: Partial<ProfileDraft>) => {
    if (isStored(toDraft(stored), sent)) setNotice({ text: "saved", sent });
    else setError("STALE_PROFILE");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice(undefined);
    if (!unsaved) {
      setNotice({ text: "unchanged", sent: {} });
      return;
    }
    if (patch.phone?.trim() && !normalizeBuyerPhone(patch.phone)) {
      setError("INVALID_PHONE");
      focusField("phone");
      return;
    }
    setEdit((typed) => ({ ...follow(typed), sent: patch }));
    setBusy(true);
    const result = await customer.save(base.profileRevision, patch);
    setBusy(false);
    if (!result) return;
    if (!("error" in result)) {
      setEdit((typed) => finishEdit(typed, result));
      report(result.profile, pickFields(toDraft(result.written), patch));
      return;
    }
    const { error: refusal, profile } = result;
    if (profile) {
      setEdit((typed) => rebaseEdit(typed, profile));
      report(profile, patch);
      return;
    }
    if (refusal in fieldErrors)
      setEdit((typed) => ({ ...typed, sent: current.sent }));
    setError(refusal);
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
    field in changedFields(saved, draft) && (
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
      {error && !invalid && !settled && (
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
      {settled && (
        <p role="status" className="text-sm">
          {t("profile.unchanged")}
        </p>
      )}
      {notice && isStored(saved, notice.sent) && (
        <p role="status" className="text-sm">
          {t(
            "profile." +
              (notice.text === "saved" && unsaved ? "savedPartly" : notice.text)
          )}
        </p>
      )}
    </form>
  );
}
