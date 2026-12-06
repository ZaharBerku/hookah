export const DRAFT_VERSION = "compatibilityDraftVersion";

export function getDraftVersionToRestore({ initialValues, values }) {
  const opened = initialValues[DRAFT_VERSION];
  if (opened?.updatedAt && opened.updatedAt !== values[DRAFT_VERSION]?.updatedAt) return opened;
}
