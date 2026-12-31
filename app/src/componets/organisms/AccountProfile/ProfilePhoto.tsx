"use client";

import { Button } from "@/componets/atoms/Button";
import { CustomerAvatar } from "@/componets/molecules/CustomerAvatar";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import type { ReadyCustomer } from "@/hooks/useCustomer";
import { PHOTO_TYPES, compressPhoto } from "@/lib/photo";

export function ProfilePhoto({
  customer: { profile, photoCheck, changePhoto, checkPhoto }
}: {
  customer: Pick<
    ReadyCustomer,
    "profile" | "photoCheck" | "changePhoto" | "checkPhoto"
  >;
}) {
  const t = useTranslations("Account");
  const [busy, setBusy] = useState<"pending" | "checking">();
  const [outcome, setOutcome] = useState<{
    done?: "saved" | "removed";
    error?: string;
    /** The photo that the change stored, or the one that a failed change was meant to replace. */
    version: string | null;
  }>();
  const input = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);

  const { avatarVersion } = profile;
  const unknown = photoCheck === "failed";
  const version = unknown ? null : avatarVersion;
  const working = busy ?? (photoCheck === "pending" ? "checking" : undefined);
  const current = outcome?.version === avatarVersion;

  let status = "";
  let alert = "";
  if (working) status = "photo." + working;
  else if (unknown) alert = "errors.UNCONFIRMED";
  else if (outcome?.done && current) status = "photo." + outcome.done;
  else if (outcome?.done) alert = "errors.STALE_AVATAR";
  else if (outcome?.error && (current || outcome.error !== "UNAVAILABLE"))
    alert = "errors." + outcome.error;

  const update = async (file?: File, remove?: HTMLButtonElement) => {
    if (busy) return;
    const restore = remove && document.activeElement === remove;
    setBusy("pending");
    setOutcome(undefined);
    const result = await changePhoto(file && (() => compressPhoto(file)));
    setBusy(undefined);
    if (!result) return;
    if (!("error" in result)) {
      setOutcome({
        done: file ? "saved" : "removed",
        version: result.avatarVersion
      });
    } else {
      const known = t.has("errors." + result.error);
      setOutcome({
        error: known ? result.error : "UNAVAILABLE",
        version: avatarVersion
      });
      if (result.error !== "STALE_AVATAR") return;
    }
    if (
      restore &&
      (document.activeElement === remove ||
        (!remove.isConnected && document.activeElement === document.body))
    )
      choose.current?.focus();
  };

  const check = async () => {
    setBusy("checking");
    await checkPhoto();
    setBusy(undefined);
  };

  const press = () => {
    if (working) return;
    if (unknown) void check();
    else input.current?.click();
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-4">
        <CustomerAvatar
          profile={{ ...profile, avatarVersion: version }}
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
            aria-disabled={Boolean(working)}
            className="px-6 aria-disabled:opacity-60"
            onClick={press}
          >
            {t(unknown ? "retry" : version ? "photo.change" : "photo.add")}
          </Button>
          {version && (
            <button
              type="button"
              aria-disabled={Boolean(working)}
              className="min-h-11 text-sm font-medium underline underline-offset-4 hover:text-primary-text aria-disabled:opacity-60"
              onClick={(event) =>
                !working && update(undefined, event?.currentTarget)
              }
            >
              {t("photo.remove")}
            </button>
          )}
        </div>
      </div>
      <p className="text-sm">{t("photo.hint")}</p>
      {status && (
        <p role="status" className="text-sm">
          {t(status)}
        </p>
      )}
      {alert && (
        <p role="alert" className="text-sm text-accent-content">
          {t(alert)}
        </p>
      )}
    </div>
  );
}
