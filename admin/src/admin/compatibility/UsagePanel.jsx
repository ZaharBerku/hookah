import { cloneElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "react-query";
import { Link as RouterLink } from "react-router-dom";
import { Button, Flex, Link, Modal, Typography } from "@strapi/design-system";
import { useAuth, useFetchClient, useTable } from "@strapi/strapi/admin";
import { useMessage } from "./messages";
import { protectOwnerPublications, REVIEW_EVENT, trackOwnerList } from "./owner-publication";

const SET = "api::compatibility-set.compatibility-set";

function Owners({ snapshot, showName }) {
  const t = useMessage();
  return (
    <Flex direction="column" alignItems="start" gap={2}>
      <Typography fontWeight="semiBold">
        {showName && snapshot.name + " · "}{t("used")} · {snapshot.owners.length}
      </Typography>
      {snapshot.owners.map((row) => (
        <Link
          key={row.documentId}
          tag={RouterLink}
          target="_blank"
          rel="noopener noreferrer"
          to={`/content-manager/collection-types/api::product.product/${row.documentId}?plugins[i18n][locale]=${row.locale}`}
        >
          {row.name}
        </Link>
      ))}
    </Flex>
  );
}

function PublishedOwners({ ids, bulk = false }) {
  const t = useMessage();
  const { post } = useFetchClient();
  const user = useAuth("PublishedOwners", (state) => state.user?.id);
  const { data, isLoading, isError } = useQuery(
    ["compatibility-owners", user, ids],
    async () => (await post("/compatibility/usage", { documentIds: ids })).data.data,
    { enabled: ids.length > 0, retry: false, refetchOnWindowFocus: true }
  );
  useLayoutEffect(() => {
    if (data && !isError) return trackOwnerList(bulk ? "bulk" : "edit", data);
  }, [bulk, data, isError]);

  if (!ids.length) return null;
  if (!data || isError) return <Typography role="status">{t(isLoading ? "loading" : "error")}</Typography>;
  return (
    <Flex direction="column" alignItems="stretch" gap={4} padding={bulk ? 4 : 0}
      style={bulk ? { maxHeight: "28vh", overflowY: "auto" } : undefined}>
      {data.map((snapshot) => <Owners key={snapshot.documentId} snapshot={snapshot} showName={bulk} />)}
    </Flex>
  );
}

function SelectedOwners() {
  const documents = useTable("BulkOwnerList", (state) => state.selectedRows);
  return <PublishedOwners ids={documents.map((doc) => doc.documentId)} bulk />;
}

export function BulkOwnerList({ children }) {
  // The native modal owns a separate table selection from the list view.
  return cloneElement(children, undefined, <><SelectedOwners />{children.props.children}</>);
}

export function UsagePanel({ model, document }) {
  const t = useMessage();
  if (model !== SET || !document?.documentId) return null;
  return { title: t("used"), content: <PublishedOwners ids={[document.documentId]} /> };
}

function OwnerReviewDialog() {
  const t = useMessage();
  const user = useAuth("OwnerReview", (state) => state.user?.id);
  const client = useQueryClient();
  const [review, setReview] = useState(null);
  const pending = useRef(null);
  useEffect(() => {
    const open = (event) => {
      if (event.defaultPrevented || pending.current) return;
      event.preventDefault();
      pending.current = event.detail;
      const { snapshots } = event.detail;
      client.setQueriesData(["compatibility-owners", user], (old) =>
        old?.map((entry) => snapshots.find((current) => current.documentId === entry.documentId) ?? entry)
      );
      setReview(event.detail);
    };
    window.addEventListener(REVIEW_EVENT, open);
    return () => {
      window.removeEventListener(REVIEW_EVENT, open);
      pending.current?.answer(null);
      pending.current = null;
    };
  }, [client, user]);
  const finish = (confirmed) => {
    pending.current?.answer({ confirmed, message: t("publishCanceled") });
    pending.current = null;
    setReview(null);
  };
  if (!review) return null;
  return (
    <Modal.Root open onOpenChange={(open) => { if (!open) finish(false); }}>
      <Modal.Content>
        <Modal.Header closeLabel={t("cancel")}><Modal.Title>{t("reviewOwners")}</Modal.Title></Modal.Header>
        <Modal.Body>
          <Flex direction="column" alignItems="stretch" gap={4}>
            <Typography>{t("ownersChanged")}</Typography>
            {review.snapshots.map((snapshot) => <Owners key={snapshot.documentId} snapshot={snapshot} showName />)}
          </Flex>
        </Modal.Body>
        <Modal.Footer>
          <Button type="button" variant="tertiary" onClick={() => finish(false)}>{t("cancel")}</Button>
          <Button type="button" onClick={() => finish(true)}>{t("publish")}</Button>
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
}

export function installOwnerReview(app) {
  protectOwnerPublications();
  const plugin = app.getPlugin("content-manager");
  for (const [page, zone] of [["editView", "right-links"], ["listView", "actions"], ["preview", "actions"]]) {
    plugin.injectComponent(page, zone, { name: "compatibility-owner-review", Component: OwnerReviewDialog });
  }
}
