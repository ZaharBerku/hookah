export const SUBTYPES: Readonly<Record<string, readonly string[]>> = {
  chasha: ["hlyniani", "elektronni", "sylikonovi"]
};

export const subtypeSlugs = (type: string): readonly string[] =>
  Object.prototype.hasOwnProperty.call(SUBTYPES, type) ? SUBTYPES[type] : [];

export const isSubtypeOf = (type: string, slug: string) =>
  subtypeSlugs(type).includes(slug);

export const SUBTYPE_FILTER = "subtype.slug.in";
