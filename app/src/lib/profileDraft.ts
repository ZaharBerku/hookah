import type { Profile } from "@/lib/accountClient";
import { normalizeBuyerPhone } from "@/lib/phone";

export type ProfileDraft = { name: string; lastName: string; phone: string };
export type ProfileField = keyof ProfileDraft;

const PROFILE_FIELDS = ["name", "lastName", "phone"] as const;

export const toDraft = ({
  name,
  lastName,
  phoneE164
}: Pick<Profile, "name" | "lastName" | "phoneE164">): ProfileDraft => ({
  name: name ?? "",
  lastName: lastName ?? "",
  phone: (phoneE164 ?? "").replace(
    /^(\+380)(\d\d)(\d{3})(\d\d)(\d\d)$/,
    "$1 $2 $3 $4 $5"
  )
});

const canonicalPhone = (value: string) => normalizeBuyerPhone(value) ?? value;

export const changedFields = (
  base: ProfileDraft,
  draft: ProfileDraft
): Partial<ProfileDraft> =>
  Object.fromEntries(
    PROFILE_FIELDS.filter((field) =>
      field === "phone"
        ? canonicalPhone(draft.phone) !== canonicalPhone(base.phone)
        : draft[field] !== base[field]
    ).map((field) => [field, draft[field]])
  );

/** Moves a draft from the values it started with to newer ones without losing the buyer's own edits. */
export const mergeDraft = (
  draft: ProfileDraft,
  base: ProfileDraft,
  saved: ProfileDraft
): ProfileDraft => ({ ...saved, ...changedFields(base, draft) });
