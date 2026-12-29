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

export const pickFields = (
  draft: ProfileDraft,
  fields: Partial<ProfileDraft>
): Partial<ProfileDraft> =>
  Object.fromEntries(
    PROFILE_FIELDS.filter((field) => field in fields).map((field) => [
      field,
      draft[field]
    ])
  );

export const isStored = (stored: ProfileDraft, sent: Partial<ProfileDraft>) =>
  !Object.keys(changedFields(stored, { ...stored, ...sent })).length;

export type ProfileEdit = {
  base: Profile;
  draft: ProfileDraft;
  /** Fields that changed in the store while the buyer was editing. */
  contested: string[];
};

export const startEdit = (base: Profile): ProfileEdit => ({
  base,
  draft: toDraft(base),
  contested: []
});

/** Moves an edit to a newer profile. The buyer's changes and the values in `own` stay in the draft. */
export const rebaseEdit = (
  { base, draft, contested }: ProfileEdit,
  profile: Profile,
  own: Partial<ProfileDraft> = {}
): ProfileEdit => {
  if (profile.profileRevision <= base.profileRevision)
    return { base, draft, contested };
  const before = toDraft(base);
  const now = toDraft(profile);
  return {
    base: profile,
    draft: { ...now, ...own, ...changedFields(before, draft) },
    contested: [...contested, ...Object.keys(changedFields(before, now))]
  };
};

/** Turns the sent values into stored ones and keeps what the buyer typed after sending them. */
export const finishEdit = (
  { base, draft }: ProfileEdit,
  sent: ProfileDraft,
  { written, profile }: { written: Profile; profile: Profile }
): ProfileEdit => {
  const stored = toDraft(written);
  const saved = { ...stored, ...changedFields(sent, draft) };
  return rebaseEdit(
    { base: written, draft: saved, contested: [] },
    profile,
    pickFields(stored, changedFields(toDraft(base), sent))
  );
};
