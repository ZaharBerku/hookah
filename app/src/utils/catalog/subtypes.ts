export const SUBTYPES: Readonly<Record<string, readonly string[]>> = {
  chasha: ["hlyniani", "elektronni", "sylikonovi"],
  kolbi: ["pid-ushchilnyuvach", "pid-rizbu-ta-klik"],
  mundshtuki: ["z-oholodzhuvachem"],
  shlangi: ["z-oholodzhuvachem"]
};

const PARTIAL_SUBTYPE_TYPES: ReadonlySet<string> = new Set([
  "mundshtuki",
  "shlangi"
]);

export const subtypeSlugs = (type: string): readonly string[] =>
  Object.prototype.hasOwnProperty.call(SUBTYPES, type) ? SUBTYPES[type] : [];

export const isSubtypeOf = (type: string, slug: string) =>
  subtypeSlugs(type).includes(slug);

export const subtypesCoverType = (type: string) =>
  subtypeSlugs(type).length > 0 && !PARTIAL_SUBTYPE_TYPES.has(type);
