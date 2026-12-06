export const DRAFT_VERSION = "compatibilityDraftVersion";
export const BULK_VERSIONS = "compatibilityDraftVersions";

export function getDraftVersionToRestore({ initialValues, values }) {
  const opened = initialValues[DRAFT_VERSION];
  const filled = values[DRAFT_VERSION];
  if (opened && (opened.updatedAt !== filled?.updatedAt || opened.missing !== filled?.missing ||
      opened.content !== filled?.content || opened.assignmentVersion !== filled?.assignmentVersion)) return opened;
}

export function discardVersion({ model, documentId, params }, forms) {
  const view = [...forms].find(({ model: uid, document, defaultLocale }) =>
    model === uid && document.documentId === documentId &&
    (document.locale == null || document.locale === (params?.locale ?? defaultLocale))
  );
  return { [DRAFT_VERSION]: view?.opened ?? null };
}

export function bulkVersions({ model, documentIds, params }, forms, previews) {
  let rows = [];
  if (Array.isArray(params?.locale)) {
    const view = [...forms].find(view => view.model === model && documentIds.includes(view.document.documentId));
    if (view) {
      const current = { ...view.document, updatedAt: view.opened.updatedAt };
      rows = [current, ...view.locales].filter(row => params.locale.includes(row.locale));
    }
  } else {
    const preview = [...previews].find(view => view.model === model);
    if (preview) rows = preview.rows.filter(row => documentIds.includes(row.documentId));
  }
  return { [BULK_VERSIONS]: rows.map(({ documentId, locale, updatedAt }) => ({ documentId, locale, updatedAt })) };
}
