"use client";

import { Button } from "@/componets/atoms/Button";
import { CustomerAvatar } from "@/componets/molecules/CustomerAvatar";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import type { ReadyCustomer } from "@/hooks/useCustomer";
import { PHOTO_TYPES, compressPhoto } from "@/lib/photo";

export function ProfilePhoto({
  customer: { profile, changePhoto }
}: {
  customer: Pick<ReadyCustomer, "profile" | "changePhoto">;
}) {
  const t = useTranslations("Account");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);

  const update = async (file?: File) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await changePhoto(file ? await compressPhoto(file) : null);
      if (!result) return;
      if ("error" in result) throw new Error(result.error);
      setNotice(t(file ? "photo.saved" : "photo.removed"));
      if (!file) choose.current?.focus();
    } catch (cause) {
      const code = "errors." + (cause as Error).message;
      setError(t.has(code) ? t(code) : t("errors.UNAVAILABLE"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-4">
        <CustomerAvatar
          profile={profile}
          alt={t("photo.alt")}
          className="h-24 w-24"
        />
        <input
          ref={input}
          hidden
          type="file"
          accept={PHOTO_TYPES.join()}
          onChange={(event) => {
            const [file] = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (file) void update(file);
          }}
        />
        <div className="flex flex-col items-start gap-1">
          <Button
            ref={choose}
            type="button"
            color="second"
            aria-disabled={busy}
            className="px-6 aria-disabled:opacity-60"
            onClick={() => !busy && input.current?.click()}
          >
            {profile.avatarVersion ? t("photo.change") : t("photo.add")}
          </Button>
          {profile.avatarVersion && (
            <button
              type="button"
              aria-disabled={busy}
              className="min-h-11 text-sm font-medium underline underline-offset-4 hover:text-primary-text aria-disabled:opacity-60"
              onClick={() => update()}
            >
              {t("photo.remove")}
            </button>
          )}
        </div>
      </div>
      <p className="text-sm">{t("photo.hint")}</p>
      {(busy || notice) && (
        <p role="status" className="text-sm">
          {busy ? t("photo.pending") : notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-accent-content">
          {error}
        </p>
      )}
    </div>
  );
}
