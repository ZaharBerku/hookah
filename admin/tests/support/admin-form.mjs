const META_FIELDS = new Set([
  "id",
  "documentId",
  "createdAt",
  "updatedAt",
  "publishedAt",
  "createdBy",
  "updatedBy",
  "locale",
  "localizations",
]);
const NOT_SCALAR = new Set(["relation", "media", "component", "dynamiczone"]);

/**
 * The scalar part of what the Content Manager edit view sends on save: every schema field
 * loaded with the document, hidden ones included, nulls left out, with `changes` applied.
 */
export const adminForm = (strapi, uid, document, changes = {}) => {
  const { attributes } = strapi.contentType(uid);
  const form = {};
  for (const [name, attribute] of Object.entries(attributes)) {
    if (META_FIELDS.has(name) || NOT_SCALAR.has(attribute.type)) continue;
    if (document[name] === null || document[name] === undefined) continue;
    form[name] = document[name];
  }
  return { ...form, ...changes };
};
