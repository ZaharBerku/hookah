import { adminApi } from "@strapi/strapi/admin";

const SET = "api::compatibility-set.compatibility-set";
const ownerConflict = (error) => error?.details?.code === "COMPATIBILITY_OWNERS_CHANGED";

const displayed = new Set();
export function trackOwnerList(scope, snapshots) {
  const view = { scope, snapshots };
  displayed.add(view);
  return () => displayed.delete(view);
}

export const REVIEW_EVENT = "compatibility:review-published-products";

function askToReview(snapshots, signal) {
  return new Promise((resolve) => {
    const abort = () => resolve(null);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    const answer = (choice) => {
      signal.removeEventListener("abort", abort);
      resolve(choice);
    };
    const event = new CustomEvent(REVIEW_EVENT, { cancelable: true, detail: { snapshots, answer } });
    if (window.dispatchEvent(event)) answer(null);
  });
}

function reviewPublication(definition) {
  const buildRequest = definition.query;
  const invalidate = definition.invalidatesTags;
  definition.invalidatesTags = (result, error, args) => ownerConflict(error) ? [] : invalidate(result, error, args);
  delete definition.query;
  definition.queryFn = async (args, api, _options, baseQuery) => {
    const request = buildRequest(args);
    if (args.model !== SET || (!args.documentId && !args.documentIds)) return baseQuery(request);
    const scope = args.documentIds ? "bulk" : "edit";
    const ids = new Set(args.documentIds ?? [args.documentId]);
    const versions = {};
    for (const view of displayed) {
      if (view.scope !== scope) continue;
      for (const { documentId, version } of view.snapshots) {
        if (ids.has(documentId)) versions[documentId] = version;
      }
    }
    for (;;) {
      const result = await baseQuery({ ...request, data: { ...request.data, compatibilityOwnerVersions: versions } });
      if (!ownerConflict(result.error)) return result;
      const { snapshots } = result.error.details;
      const choice = await askToReview(snapshots, api.signal);
      if (!choice?.confirmed) {
        return { error: { ...result.error, message: choice?.message ?? result.error.message } };
      }
      for (const { documentId, version } of snapshots) versions[documentId] = version;
    }
  };
}

export function protectOwnerPublications() {
  adminApi.enhanceEndpoints({ endpoints: { publishDocument: reviewPublication, publishManyDocuments: reviewPublication } });
}
