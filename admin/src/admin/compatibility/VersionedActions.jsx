import { useLayoutEffect } from "react";
import { adminApi, useForm, useQueryParams } from "@strapi/strapi/admin";
import { DRAFT_VERSION, getDraftVersionToRestore, discardVersion, bulkVersions } from "../../compatibility/draft-version.mjs";
import { BulkOwnerList } from "./UsagePanel";

const PRODUCT = "api::product.product";
const SET = "api::compatibility-set.compatibility-set";
const versioned = (model) => model === PRODUCT || model === SET;
const forms = new Set();
const previews = new Set();

function mounted(collection, view) {
  collection.add(view);
  return () => collection.delete(view);
}

function PreserveDraftVersion({ model, document, meta }) {
  const restore = useForm("PreserveDraftVersion", getDraftVersionToRestore);
  const opened = useForm("PreserveDraftVersion", (state) => state.initialValues[DRAFT_VERSION]);
  const onChange = useForm("PreserveDraftVersion", (state) => state.onChange);
  useLayoutEffect(() => {
    if (restore) onChange(DRAFT_VERSION, restore);
  }, [restore, onChange]);
  useLayoutEffect(() => {
    if (versioned(model) && document?.documentId && opened) {
      return mounted(forms, { model, document, opened, locales: meta?.availableLocales ?? [], defaultLocale: meta?.defaultLocale });
    }
  }, [model, document, opened, meta]);
  return null;
}
PreserveDraftVersion.position = ["header", "relation-modal"];

function BulkPreview({ model, documents, children }) {
  const [{ query }] = useQueryParams();
  const { currentData } = adminApi.endpoints.getDocumentsForValidation.useQueryState({
    model, documentIds: documents.map(row => row.documentId), locale: query.plugins?.i18n?.locale, sort: query.sort,
  });
  useLayoutEffect(() => {
    if (currentData) return mounted(previews, { model, rows: currentData });
  }, [model, currentData]);
  return model === SET ? <BulkOwnerList>{children}</BulkOwnerList> : children;
}

function wrapBulkAction(action) {
  return Object.assign((props) => {
    const description = action(props);
    if (!versioned(props.model) || description?.actionType !== "publish") return description;
    const dialog = description.dialog;
    return {
      ...description,
      dialog: { ...dialog, content: (options) => <BulkPreview {...props}>{dialog.content(options)}</BulkPreview> },
    };
  }, action);
}

function addVersions(definition, fields) {
  const build = definition.query;
  definition.query = (args) => {
    const request = build(args);
    if (versioned(args.model)) request.data = { ...request.data, ...fields(args) };
    return request;
  };
}

export function installVersionedActions(app) {
  const manager = app.getPlugin("content-manager").apis;
  manager.addDocumentAction([PreserveDraftVersion]);
  manager.addBulkAction(actions => actions.map(wrapBulkAction));
  adminApi.enhanceEndpoints({ endpoints: {
    discardDocument: definition => addVersions(definition, args => discardVersion(args, forms)),
    unpublishDocument: definition => addVersions(definition, args => args.data.discardDraft ? discardVersion(args, forms) : {}),
    publishManyDocuments: definition => addVersions(definition, args => bulkVersions(args, forms, previews)),
  } });
}
