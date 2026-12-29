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

/** The value as the store writes it, so that spaces and phone formats are not a change. */
const canonical = (field: ProfileField, value: string) => {
  const text = value.trim().replace(/\s+/g, " ").normalize("NFC");
  return field === "phone" ? normalizeBuyerPhone(text) ?? text : text;
};

export const changedFields = (
  base: ProfileDraft,
  draft: ProfileDraft
): Partial<ProfileDraft> =>
  Object.fromEntries(
    PROFILE_FIELDS.filter(
      (field) =>
        canonical(field, draft[field]) !== canonical(field, base[field])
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
  /** Sent values, until it is known whether the store has them. */
  sent?: Partial<ProfileDraft>;
};

export const startEdit = (base: Profile): ProfileEdit => ({
  base,
  draft: toDraft(base),
  contested: []
});

/** What is left to save. A sent field counts even when it is typed back to `base`, because the store may have changed. */
export const unsavedFields = ({ base, draft, sent = {} }: ProfileEdit) => ({
  ...changedFields(toDraft(base), draft),
  ...pickFields(draft, sent)
});

/** Moves an edit to a newer profile. The buyer's changes and the values in `own` stay in the draft. */
export const rebaseEdit = (
  edit: ProfileEdit,
  profile: Profile,
  own: Partial<ProfileDraft> = {}
): ProfileEdit => {
  const { base, contested } = edit;
  if (profile.profileRevision <= base.profileRevision) return edit;
  const now = toDraft(profile);
  return {
    base: profile,
    draft: { ...now, ...own, ...unsavedFields(edit) },
    contested: [...contested, ...Object.keys(changedFields(toDraft(base), now))]
  };
};

/** Turns the sent values into stored ones and keeps what the buyer typed after sending them. */
export const finishEdit = (
  { base, draft, sent = {} }: ProfileEdit,
  { written, profile }: { written: Profile; profile: Profile }
): ProfileEdit => {
  const stored = toDraft(written);
  const typed = changedFields({ ...toDraft(base), ...sent }, draft);
  return rebaseEdit(
    { base: written, draft: { ...stored, ...typed }, contested: [] },
    profile,
    pickFields(stored, sent)
  );
};
